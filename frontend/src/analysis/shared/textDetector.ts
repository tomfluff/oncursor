/**
 * Finds, and on request reads, the text in an image, fully in the browser.
 *
 * Detection: PaddleOCR's PP-OCR models (a DBNet that marks text pixels), then
 * the post-processing in dbPostprocess.ts. Recognition: PP-OCR CTC models.
 * Both run through ONNX Runtime Web; the sessions are passed in, so this file
 * does not care about the backend or about being in a worker.
 */
import { dbPostprocess } from "./dbPostprocess";
import type { OnnxSession } from "./onnxSession";
import {
    dominantColor,
    padRaster,
    resizeRaster,
    sampleQuad,
    type Point,
    type Raster,
    type Rect,
} from "./raster";

export interface TextBox extends Rect {
    /** Rotated rectangle in image pixels, from the text's top-left corner. */
    quad: [Point, Point, Point, Point];
    /** Reading direction in degrees; -90 reads bottom to top. */
    angle: number;
    score: number;
    text?: string;
    textScore?: number;
}

export interface DetectOptions {
    /** The image is scaled so its long side is about this many pixels. */
    longSide: number;
    /** Largest enlargement for small images. */
    maxUpscale: number;
    /** Border of background colour added around the image, in input pixels. */
    pad: number;
    /** Probability above which a pixel counts as text. */
    threshold: number;
    /** Mean probability a region needs to be kept. */
    boxThreshold: number;
    /** How far a region grows back: DBNet marks a shrunken core of the text. */
    unclipRatio: number;
}

export const DEFAULT_DETECT: DetectOptions = {
    longSide: 960,
    maxUpscale: 3,
    pad: 16,
    threshold: 0.2,
    boxThreshold: 0.4,
    unclipRatio: 1.4,
};

/** The parts of a session used here, so a test can pass a stand-in. */
export type ModelRunner = Pick<OnnxSession, "ort" | "session" | "run">;

const REC_HEIGHT = 48;
const distance = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const angleOf = (a: Point, b: Point) =>
    (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;

export function quadBounds(quad: TextBox["quad"]): Rect {
    const xs = quad.map((p) => p[0]);
    const ys = quad.map((p) => p[1]);
    return {
        x1: Math.min(...xs),
        y1: Math.min(...ys),
        x2: Math.max(...xs),
        y2: Math.max(...ys),
    };
}

/**
 * Finds text lines. Boxes come back in the raster's own pixels. The detector
 * may read neighbouring labels, such as a dense row of ticks, as one line.
 */
export async function detectText(
    det: ModelRunner,
    image: Raster,
    options: Partial<DetectOptions> = {}
): Promise<TextBox[]> {
    const o = { ...DEFAULT_DETECT, ...options };
    const scale = Math.min(
        o.longSide / Math.max(image.width, image.height),
        o.maxUpscale
    );
    // Sizes the network accepts are multiples of 32, border included. The
    // smallest one must leave room for the image inside the border, or a very
    // flat or very thin image would shrink to nothing.
    const least = Math.ceil((2 * o.pad + 1) / 32) * 32;
    const snap = (n: number) =>
        Math.max(least, Math.round((n * scale + 2 * o.pad) / 32) * 32);
    const w = snap(image.width);
    const h = snap(image.height);
    const inner = resizeRaster(image, w - 2 * o.pad, h - 2 * o.pad);
    const { color } = dominantColor(inner, { x1: 0, y1: 0, x2: w, y2: h }, 3);
    const { data } = o.pad ? padRaster(inner, o.pad, color) : inner;
    // The network has seen mostly dark text on light pages, so a dark page is
    // turned into its negative.
    const dark = 0.3 * color[0] + 0.59 * color[1] + 0.11 * color[2] < 90;
    if (dark) for (let i = 0; i < data.length; i++) data[i] = 255 - data[i];
    const n = w * h;
    const input = new Float32Array(3 * n);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
        // PaddleOCR feeds BGR but keeps the RGB-ordered ImageNet statistics.
        input[i] = (data[p + 2] / 255 - 0.485) / 0.229;
        input[n + i] = (data[p + 1] / 255 - 0.456) / 0.224;
        input[2 * n + i] = (data[p] / 255 - 0.406) / 0.225;
    }
    const { session, ort } = det;
    const tensor = new ort.Tensor("float32", input, [1, 3, h, w]);
    const out = await det.run({ [session.inputNames[0]]: tensor });
    const prob = (await out[session.outputNames[0]].getData()) as Float32Array;
    const sx = image.width / (w - 2 * o.pad);
    const sy = image.height / (h - 2 * o.pad);
    return dbPostprocess(prob, w, h, o).map(({ quad, score }): TextBox => {
        const q = quad.map(([x, y]) => [
            (x - o.pad) * sx,
            (y - o.pad) * sy,
        ]) as TextBox["quad"];
        const tilt = angleOf(q[0], q[1]);
        const tall = distance(q[0], q[3]) > 1.5 * distance(q[0], q[1]);
        return {
            ...quadBounds(q),
            quad: q,
            score,
            angle: tall ? tilt - 90 : tilt,
        };
    });
}

interface Crop {
    box: TextBox;
    corners: [Point, Point, Point];
    angle: number;
    width: number;
}

/** Reads the given boxes in place. Tall ones are tried in both directions. */
export async function recogniseText(
    rec: ModelRunner,
    /** The recogniser's characters; class 0 is the CTC blank. */
    chars: string[],
    image: Raster,
    boxes: TextBox[]
): Promise<void> {
    const crops: Crop[] = [];
    for (const box of boxes) {
        const [a, b, c, d] = box.quad;
        const w = distance(a, b);
        const h = distance(a, d);
        const tilt = angleOf(a, b);
        const add = (
            corners: Crop["corners"],
            cw: number,
            ch: number,
            angle: number
        ) => {
            const width = Math.round((REC_HEIGHT * cw) / ch);
            crops.push({
                box,
                corners,
                angle,
                width: Math.min(1600, Math.max(16, width)),
            });
        };
        if (h < 2.5 * w) add([a, b, d], w, h, tilt); // also a single tall "1"
        if (h > 1.5 * w) {
            add([d, a, c], h, w, tilt - 90); // bottom to top
            add([b, c, a], h, w, tilt + 90); // top to bottom
        }
        box.text = "";
        box.textScore = -1;
    }
    crops.sort((p, q) => p.width - q.width);
    for (let i = 0; i < crops.length; ) {
        // Batch crops of similar width, so little time goes into padding.
        const limit = Math.max(64, crops[i].width * 1.35);
        let j = i;
        while (j < crops.length && j - i < 16 && crops[j].width <= limit) j++;
        await recogniseBatch(rec, chars, image, crops.slice(i, j));
        i = j;
    }
}

async function recogniseBatch(
    rec: ModelRunner,
    chars: string[],
    image: Raster,
    batch: Crop[]
): Promise<void> {
    const widest = Math.max(48, batch[batch.length - 1].width);
    const W = Math.ceil(widest / 16) * 16;
    const plane = W * REC_HEIGHT;
    const input = new Float32Array(batch.length * 3 * plane); // zeros pad right
    batch.forEach((crop, k) => {
        const [p, q, s] = crop.corners;
        const { data } = sampleQuad(image, p, q, s, crop.width, REC_HEIGHT);
        for (let y = 0; y < REC_HEIGHT; y++) {
            for (let x = 0; x < crop.width; x++) {
                const from = (y * crop.width + x) * 4;
                const to = k * 3 * plane + y * W + x;
                input[to] = data[from + 2] / 127.5 - 1;
                input[to + plane] = data[from + 1] / 127.5 - 1;
                input[to + 2 * plane] = data[from] / 127.5 - 1;
            }
        }
    });
    const dims = [batch.length, 3, REC_HEIGHT, W];
    const feed = new rec.ort.Tensor("float32", input, dims);
    const result = await rec.run({ [rec.session.inputNames[0]]: feed });
    const out = result[rec.session.outputNames[0]];
    const probs = (await out.getData()) as Float32Array;
    const [, steps, classes] = out.dims;
    batch.forEach((crop, k) => {
        // Greedy CTC: best class per step, repeats and blanks dropped.
        let text = "";
        let total = 0;
        let count = 0;
        let last = 0;
        for (let t = 0; t < steps; t++) {
            const base = (k * steps + t) * classes;
            let best = 0;
            for (let v = 1; v < classes; v++) {
                if (probs[base + v] > probs[base + best]) best = v;
            }
            if (best && best !== last) {
                text += chars[best] ?? "";
                total += probs[base + best];
                count++;
            }
            last = best;
        }
        const score = count ? total / count : 0;
        if (score > (crop.box.textScore ?? -1)) {
            crop.box.text = text.trim();
            crop.box.textScore = score;
            crop.box.angle = crop.angle;
        }
    });
}
