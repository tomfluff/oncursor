/**
 * Plain RGBA pixel arrays and the few operations the analysis methods need on
 * them. No canvas and no DOM here, so the same code runs in a worker, on the
 * page and in a Node test harness, with identical results.
 */
export type Point = [number, number];

export interface Raster {
    /** RGBA, row by row. Alpha is ignored: flatten before building one. */
    data: Uint8ClampedArray;
    width: number;
    height: number;
}

/** Axis-aligned rectangle in pixels; x2 and y2 are exclusive edges. */
export interface Rect {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
}

interface Weights {
    start: Int32Array;
    /** `taps` weights per output pixel. */
    weight: Float32Array;
    taps: number;
}

/** Triangle filter widened by the scale: bilinear up, area-averaging down. */
function resampleWeights(from: number, to: number): Weights {
    const scale = from / to;
    const support = Math.max(1, scale);
    const taps = Math.ceil(support * 2) + 1;
    const start = new Int32Array(to);
    const weight = new Float32Array(to * taps);
    for (let i = 0; i < to; i++) {
        const center = (i + 0.5) * scale;
        const first = Math.floor(center - support);
        start[i] = first;
        let total = 0;
        for (let k = 0; k < taps; k++) {
            const w = Math.max(
                0,
                1 - Math.abs(first + k + 0.5 - center) / support
            );
            weight[i * taps + k] = w;
            total += w;
        }
        for (let k = 0; k < taps; k++) weight[i * taps + k] /= total;
    }
    return { start, weight, taps };
}

export function resizeRaster(src: Raster, width: number, height: number): Raster {
    if (width === src.width && height === src.height) return src;
    const h = resampleWeights(src.width, width);
    const v = resampleWeights(src.height, height);
    const mid = new Float32Array(width * src.height * 3);
    for (let y = 0; y < src.height; y++) {
        const row = y * src.width;
        for (let x = 0; x < width; x++) {
            let r = 0;
            let g = 0;
            let b = 0;
            for (let k = 0; k < h.taps; k++) {
                const w = h.weight[x * h.taps + k];
                if (!w) continue;
                const sx = Math.min(src.width - 1, Math.max(0, h.start[x] + k));
                const p = (row + sx) * 4;
                r += w * src.data[p];
                g += w * src.data[p + 1];
                b += w * src.data[p + 2];
            }
            const q = (y * width + x) * 3;
            mid[q] = r;
            mid[q + 1] = g;
            mid[q + 2] = b;
        }
    }
    const data = new Uint8ClampedArray(width * height * 4);
    const line = new Float32Array(width * 3);
    for (let y = 0; y < height; y++) {
        line.fill(0);
        for (let k = 0; k < v.taps; k++) {
            const w = v.weight[y * v.taps + k];
            if (!w) continue;
            const sy = Math.min(src.height - 1, Math.max(0, v.start[y] + k));
            const from = sy * width * 3;
            for (let i = 0; i < line.length; i++) line[i] += w * mid[from + i];
        }
        for (let x = 0, p = y * width * 4; x < width; x++, p += 4) {
            data[p] = line[x * 3];
            data[p + 1] = line[x * 3 + 1];
            data[p + 2] = line[x * 3 + 2];
            data[p + 3] = 255;
        }
    }
    return { data, width, height };
}

/**
 * Reads the parallelogram with origin `p`, width edge p→q and height edge p→s
 * into an upright w x h image (bilinear). Outside the image is white.
 */
export function sampleQuad(
    src: Raster,
    p: Point,
    q: Point,
    s: Point,
    w: number,
    h: number
): Raster {
    const out = new Uint8ClampedArray(w * h * 4).fill(255);
    const { data, width, height } = src;
    for (let y = 0; y < h; y++) {
        const v = (y + 0.5) / h;
        for (let x = 0; x < w; x++) {
            const u = (x + 0.5) / w;
            const fx = p[0] + u * (q[0] - p[0]) + v * (s[0] - p[0]) - 0.5;
            const fy = p[1] + u * (q[1] - p[1]) + v * (s[1] - p[1]) - 0.5;
            if (fx < -1 || fy < -1 || fx > width || fy > height) continue;
            const x0 = Math.min(width - 1, Math.max(0, Math.floor(fx)));
            const y0 = Math.min(height - 1, Math.max(0, Math.floor(fy)));
            const x1 = Math.min(width - 1, x0 + 1);
            const y1 = Math.min(height - 1, y0 + 1);
            const ax = Math.min(1, Math.max(0, fx - x0));
            const ay = Math.min(1, Math.max(0, fy - y0));
            const a = (y0 * width + x0) * 4;
            const b = (y0 * width + x1) * 4;
            const c = (y1 * width + x0) * 4;
            const d = (y1 * width + x1) * 4;
            const o = (y * w + x) * 4;
            for (let k = 0; k < 3; k++) {
                out[o + k] =
                    (data[a + k] * (1 - ax) + data[b + k] * ax) * (1 - ay) +
                    (data[c + k] * (1 - ax) + data[d + k] * ax) * ay;
            }
        }
    }
    return { data: out, width: w, height: h };
}

/** Adds a border of a flat colour; text cut close to the edge is found better. */
export function padRaster(src: Raster, pad: number, color: number[]): Raster {
    const width = src.width + 2 * pad;
    const height = src.height + 2 * pad;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = color[0];
        data[i + 1] = color[1];
        data[i + 2] = color[2];
        data[i + 3] = 255;
    }
    for (let y = 0; y < src.height; y++) {
        data.set(
            src.data.subarray(y * src.width * 4, (y + 1) * src.width * 4),
            ((y + pad) * width + pad) * 4
        );
    }
    return { data, width, height };
}

/** The most common colours of a rectangle, most common first. */
export function commonColors(
    src: Raster,
    rect: Rect,
    step = 1,
    most = 1
): { color: [number, number, number]; share: number }[] {
    const count = new Uint32Array(4096);
    const sum = new Float64Array(4096 * 3);
    let total = 0;
    const x1 = Math.max(0, Math.floor(rect.x1));
    const y1 = Math.max(0, Math.floor(rect.y1));
    const x2 = Math.min(src.width, Math.ceil(rect.x2));
    const y2 = Math.min(src.height, Math.ceil(rect.y2));
    for (let y = y1; y < y2; y += step) {
        for (let x = x1; x < x2; x += step) {
            const p = (y * src.width + x) * 4;
            // Shifted by half a bin, so 255 and 250 or 0 and 7 share one.
            const r = Math.min(15, (src.data[p] + 8) >> 4);
            const g = Math.min(15, (src.data[p + 1] + 8) >> 4);
            const b = Math.min(15, (src.data[p + 2] + 8) >> 4);
            const k = (r << 8) | (g << 4) | b;
            count[k]++;
            sum[k * 3] += src.data[p];
            sum[k * 3 + 1] += src.data[p + 1];
            sum[k * 3 + 2] += src.data[p + 2];
            total++;
        }
    }
    const found: { color: [number, number, number]; share: number }[] = [];
    while (found.length < most) {
        let best = 0;
        for (let k = 1; k < 4096; k++) if (count[k] > count[best]) best = k;
        const n = count[best];
        if (!n && found.length) break;
        const mean = (k: number) => sum[best * 3 + k] / (n || 1);
        found.push({
            color: [mean(0), mean(1), mean(2)],
            share: total ? n / total : 0,
        });
        count[best] = 0;
    }
    return found;
}

/** The most common colour inside a rectangle (16 levels per channel, averaged). */
export const dominantColor = (src: Raster, rect: Rect, step = 1) =>
    commonColors(src, rect, step)[0];
