/** Runs the detector on one image and decodes its output (a YOLOX head). */
import { resizeRaster, type Raster } from "../shared/raster";
import type { ModelRunner } from "../shared/textDetector";
import { CLASSES, type Word } from "./group";

/**
 * Long side of the network's input. The network was published with 1024; at
 * 640 it is about 2.5 times faster and reads slightly fewer charts right, which
 * is the better deal on the CPU, where 1024 takes far too long.
 */
export const INPUT_SIDE = { webgpu: 1024, wasm: 640 };
const STRIDES = [8, 16, 32];
const LARGEST_STRIDE = 32;
/** The grey border used in training. Pixel values stay 0..255. */
const GREY = 114;
/** Fainter detections are not worth keeping. */
const FAINTEST = 0.05;
/** Two boxes overlapping more than this are one word, whatever their class. */
const SAME_WORD = 0.25;
/** Per cell: x, y, w, h, objectness, then one score per class. */
const FIELDS = 5 + CLASSES.length;

export interface NetworkInput {
    data: Float32Array;
    width: number;
    height: number;
    /** Input pixels per image pixel. */
    scale: number;
}

/** Scales the image to the input size, top left, with grey below and right. */
export function prepare(image: Raster, side: number): NetworkInput {
    const scale = side / Math.max(image.width, image.height);
    const w = Math.max(1, Math.floor(image.width * scale));
    const h = Math.max(1, Math.floor(image.height * scale));
    // Only as much border as the strides need: a square input would cost more.
    const width = Math.ceil(w / LARGEST_STRIDE) * LARGEST_STRIDE;
    const height = Math.ceil(h / LARGEST_STRIDE) * LARGEST_STRIDE;
    const { data: pixels } = resizeRaster(image, w, h);
    const n = width * height;
    const data = new Float32Array(3 * n).fill(GREY);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const from = (y * w + x) * 4;
            const to = y * width + x;
            data[to] = pixels[from];
            data[n + to] = pixels[from + 1];
            data[2 * n + to] = pixels[from + 2];
        }
    }
    return { data, width, height, scale };
}

const area = (w: Word) => (w.x2 - w.x1) * (w.y2 - w.y1);
function overlap(a: Word, b: Word): number {
    const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
    const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1);
    if (w <= 0 || h <= 0) return 0;
    return (w * h) / (area(a) + area(b) - w * h);
}

/** Turns the raw output into words in image pixels, strongest first. */
export function decode(
    raw: Float32Array,
    input: Omit<NetworkInput, "data">,
    image: { width: number; height: number }
): Word[] {
    const found: Word[] = [];
    let i = 0;
    for (const stride of STRIDES) {
        for (let gy = 0; gy < input.height / stride; gy++) {
            for (let gx = 0; gx < input.width / stride; gx++, i += FIELDS) {
                if (raw[i + 4] < FAINTEST) continue;
                let best = 0;
                for (let c = 1; c < CLASSES.length; c++)
                    if (raw[i + 5 + c] > raw[i + 5 + best]) best = c;
                const score = raw[i + 4] * raw[i + 5 + best];
                if (score < FAINTEST) continue;
                const unit = stride / input.scale;
                const x = (raw[i] + gx) * unit;
                const y = (raw[i + 1] + gy) * unit;
                const w = (Math.exp(raw[i + 2]) * unit) / 2;
                const h = (Math.exp(raw[i + 3]) * unit) / 2;
                found.push({
                    kind: CLASSES[best],
                    score,
                    x1: x - w,
                    y1: y - h,
                    x2: x + w,
                    y2: y + h,
                });
            }
        }
    }
    found.sort((a, b) => b.score - a.score);
    const kept: Word[] = [];
    for (const word of found) {
        if (kept.every((other) => overlap(word, other) <= SAME_WORD))
            kept.push(word);
    }
    const clamp = (v: number, most: number) => Math.min(most, Math.max(0, v));
    return kept.map((word) => ({
        ...word,
        x1: clamp(word.x1, image.width),
        y1: clamp(word.y1, image.height),
        x2: clamp(word.x2, image.width),
        y2: clamp(word.y2, image.height),
    }));
}

export async function detectWords(
    model: ModelRunner,
    image: Raster,
    side: number
): Promise<Word[]> {
    const input = prepare(image, side);
    const { ort, session } = model;
    const dims = [1, 3, input.height, input.width];
    const tensor = new ort.Tensor("float32", input.data, dims);
    const out = await model.run({ [session.inputNames[0]]: tensor });
    const result = out[session.outputNames[0]];
    const raw = (await result.getData()) as Float32Array;
    const words = decode(raw, input, image);
    result.dispose();
    return words;
}
