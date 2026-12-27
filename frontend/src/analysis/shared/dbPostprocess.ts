/**
 * DBNet post-processing in plain TypeScript (no OpenCV): threshold the probability map, take
 * connected components, fit a minimum-area rectangle to each, score it, and grow ("unclip") it.
 * Follows Liao et al., "Real-time Scene Text Detection with Differentiable Binarization" (AAAI
 * 2020) and PaddleOCR's DBPostProcess (Apache-2.0); for a rectangle the polygon offset is exact.
 */
export type Point = [number, number];
export interface RotatedBox {
    /** Corners in reading order for the detected angle: top-left, top-right, bottom-right, bottom-left. */
    quad: [Point, Point, Point, Point];
    score: number;
}
export interface DbOptions {
    threshold: number;
    boxThreshold: number;
    unclipRatio: number;
    minSize?: number;
}

function convexHull(points: Point[]): Point[] {
    points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = (pts: Point[]) => {
        const out: Point[] = [];
        for (const p of pts) {
            while (out.length > 1 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop();
            out.push(p);
        }
        out.pop();
        return out;
    };
    return points.length < 3 ? points : [...half(points), ...half([...points].reverse())];
}

export function dbPostprocess(prob: Float32Array, width: number, height: number, o: DbOptions): RotatedBox[] {
    const n = width * height;
    const seen = new Uint8Array(n);
    const stack = new Int32Array(n);
    const boxes: RotatedBox[] = [];
    for (let start = 0; start < n; start++) {
        if (seen[start] || prob[start] <= o.threshold) continue;
        let top = 0, area = 0, sum = 0;
        stack[top++] = start;
        seen[start] = 1;
        // Leftmost and rightmost pixel of each row are enough to build the hull.
        const rows = new Map<number, [number, number]>();
        while (top) {
            const i = stack[--top];
            const y = (i / width) | 0, x = i - y * width;
            area++;
            sum += prob[i];
            const r = rows.get(y);
            if (!r) rows.set(y, [x, x]);
            else if (x < r[0]) r[0] = x;
            else if (x > r[1]) r[1] = x;
            for (let dy = -1; dy <= 1; dy++) {
                const ny = y + dy;
                if (ny < 0 || ny >= height) continue;
                for (let dx = -1; dx <= 1; dx++) {
                    const nx = x + dx;
                    if (nx < 0 || nx >= width) continue;
                    const j = ny * width + nx;
                    if (!seen[j] && prob[j] > o.threshold) {
                        seen[j] = 1;
                        stack[top++] = j;
                    }
                }
            }
        }
        const score = sum / area;
        if (area < 4 || score < o.boxThreshold) continue;
        const pts: Point[] = [];
        for (const [y, [a, b]] of rows) pts.push([a, y], [b + 1, y], [a, y + 1], [b + 1, y + 1]);
        const hull = convexHull(pts);
        let best: { area: number; ux: number; uy: number; a0: number; a1: number; b0: number; b1: number } | null = null;
        for (let k = 0; k < hull.length; k++) {
            const p = hull[k], q = hull[(k + 1) % hull.length];
            const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
            if (!len) continue;
            const ux = (q[0] - p[0]) / len, uy = (q[1] - p[1]) / len;
            let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
            for (const [x, y] of hull) {
                const a = x * ux + y * uy, b = -x * uy + y * ux;
                if (a < a0) a0 = a;
                if (a > a1) a1 = a;
                if (b < b0) b0 = b;
                if (b > b1) b1 = b;
            }
            const rectArea = (a1 - a0) * (b1 - b0);
            if (!best || rectArea < best.area - 1e-6) best = { area: rectArea, ux, uy, a0, a1, b0, b1 };
        }
        if (!best) continue;
        let w = best.a1 - best.a0, h = best.b1 - best.b0;
        if (Math.min(w, h) < (o.minSize ?? 3)) continue;
        const grow = (w * h * o.unclipRatio) / (2 * (w + h));
        const ca = (best.a0 + best.a1) / 2, cb = (best.b0 + best.b1) / 2;
        const cx = ca * best.ux - cb * best.uy, cy = ca * best.uy + cb * best.ux;
        w += 2 * grow;
        h += 2 * grow;
        // Bring the width direction to within 45 degrees of horizontal, so quads start top-left.
        let ux = best.ux, uy = best.uy;
        if (Math.abs(uy) > Math.abs(ux) + 1e-9) {
            [ux, uy] = [uy, -ux];
            [w, h] = [h, w];
        }
        if (ux < 0) [ux, uy] = [-ux, -uy];
        // Slanted text: a long side near 45 degrees can end up as the height; make it the width.
        if (h > w && Math.abs(Math.atan2(uy, ux)) > Math.PI / 12) {
            [ux, uy] = uy > 0 ? [uy, -ux] : [-uy, ux];
            [w, h] = [h, w];
        }
        const at = (a: number, b: number): Point => [cx + a * ux - b * uy, cy + a * uy + b * ux];
        boxes.push({ quad: [at(-w / 2, -h / 2), at(w / 2, -h / 2), at(w / 2, h / 2), at(-w / 2, h / 2)], score });
    }
    return boxes;
}
