/** Runs the region detector (a small YOLO) on one image. */
import { resizeRaster, type Raster } from "../shared/raster";
import type { ModelRunner } from "../shared/textDetector";
import { REGIONS, type Detection } from "./decode";

/** Long side of the network's input, the size it was trained at. */
export const INPUT_SIDE = 640;
/** Its strides need sides that are multiples of this. */
const STRIDE = 32;
/** The grey border used in training. */
const GREY = 114 / 255;
/** Fainter detections are not worth keeping. */
const FAINTEST = 0.05;

export interface NetworkInput {
    data: Float32Array;
    width: number;
    height: number;
    /** Input pixels per image pixel, and where the image starts. */
    scale: number;
    left: number;
    top: number;
}

/** Scales the image to the input size and centres it on grey, as in training. */
export function prepare(image: Raster, side = INPUT_SIDE): NetworkInput {
    const scale = side / Math.max(image.width, image.height);
    const w = Math.max(1, Math.round(image.width * scale));
    const h = Math.max(1, Math.round(image.height * scale));
    const width = Math.ceil(w / STRIDE) * STRIDE;
    const height = Math.ceil(h / STRIDE) * STRIDE;
    const left = Math.floor((width - w) / 2);
    const top = Math.floor((height - h) / 2);
    const { data: pixels } = resizeRaster(image, w, h);
    const n = width * height;
    const data = new Float32Array(3 * n).fill(GREY);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const from = (y * w + x) * 4;
            const to = (y + top) * width + x + left;
            data[to] = pixels[from] / 255;
            data[n + to] = pixels[from + 1] / 255;
            data[2 * n + to] = pixels[from + 2] / 255;
        }
    }
    return { data, width, height, scale, left, top };
}

/** Finds the chart's regions, in image pixels, strongest first. */
export async function detectRegions(
    model: ModelRunner,
    image: Raster,
    side = INPUT_SIDE
): Promise<Detection[]> {
    const input = prepare(image, side);
    const { ort, session } = model;
    const tensor = new ort.Tensor("float32", input.data, [
        1,
        3,
        input.height,
        input.width,
    ]);
    const out = await model.run({ [session.inputNames[0]]: tensor });
    // The NMS-free head gives rows of x1, y1, x2, y2, score, class.
    const rows = (await out[session.outputNames[0]].getData()) as Float32Array;
    const found: Detection[] = [];
    for (let i = 0; i + 5 < rows.length; i += 6) {
        const score = rows[i + 4];
        const region = REGIONS[Math.round(rows[i + 5])];
        if (score < FAINTEST || !region) continue;
        const x = (v: number) =>
            Math.min(image.width, Math.max(0, (v - input.left) / input.scale));
        const y = (v: number) =>
            Math.min(image.height, Math.max(0, (v - input.top) / input.scale));
        found.push({
            region,
            score,
            x1: x(rows[i]),
            y1: y(rows[i + 1]),
            x2: x(rows[i + 2]),
            y2: y(rows[i + 3]),
        });
    }
    return found.sort((a, b) => b.score - a.score);
}
