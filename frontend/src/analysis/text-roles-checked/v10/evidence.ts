import {
    commonColors,
    dominantColor,
    type Raster,
    type Rect,
} from "../../shared/raster";
import { colorDistance, type Label, type RGB } from "./labels";
import { P } from "./params";

/**
 * Long straight edges in the image: axis lines, gridlines, frames, the rim of
 * a tinted plot panel. A colour step between neighbouring pixels counts, so a
 * line, a frame and a panel all register, in light and dark themes alike.
 * Counting runs per pixel row instead of a Hough transform is enough because
 * chart images are not rotated (Kataria et al. 2008 use the same profiles).
 */
export class Edges {
    private readonly image: Raster;
    private readonly minStep: number;

    constructor(image: Raster, minStep = 10) {
        this.image = image;
        this.minStep = minStep;
    }

    private step(p: number, q: number): boolean {
        const d = this.image.data;
        return (
            Math.abs(d[p] - d[q]) > this.minStep ||
            Math.abs(d[p + 1] - d[q + 1]) > this.minStep ||
            Math.abs(d[p + 2] - d[q + 2]) > this.minStep
        );
    }

    /**
     * How much of [x1, x2] at height y lies on a horizontal edge, 0..1. Only
     * runs of `minRun` pixels count, so letters do not.
     */
    horizontal(y: number, x1: number, x2: number, minRun: number): number {
        const { width, height } = this.image;
        const yy = Math.round(y);
        if (yy < 0 || yy >= height - 1) return 0;
        const a = Math.max(0, Math.round(x1));
        const b = Math.min(width, Math.round(x2));
        return this.runs(b - a, minRun, (i) => {
            const p = (yy * width + a + i) * 4;
            return this.step(p, p + width * 4);
        });
    }

    vertical(x: number, y1: number, y2: number, minRun: number): number {
        const { width, height } = this.image;
        const xx = Math.round(x);
        if (xx < 0 || xx >= width - 1) return 0;
        const a = Math.max(0, Math.round(y1));
        const b = Math.min(height, Math.round(y2));
        return this.runs(b - a, minRun, (i) => {
            const p = ((a + i) * width + xx) * 4;
            return this.step(p, p + 4);
        });
    }

    private runs(n: number, minRun: number, on: (i: number) => boolean) {
        if (n <= 0) return 0;
        let total = 0;
        let run = 0;
        for (let i = 0; i <= n; i++) {
            if (i < n && on(i)) run++;
            else {
                if (run >= minRun) total += run;
                run = 0;
            }
        }
        return total / n;
    }
}

/** The page's colours: what most of the outer rim, and of the image, is. */
export function pageColors(image: Raster): RGB[] {
    const { width: w, height: h } = image;
    const t = Math.max(2, Math.round(0.02 * Math.min(w, h)));
    const sides: Rect[] = [
        { x1: 0, y1: 0, x2: w, y2: t },
        { x1: 0, y1: h - t, x2: w, y2: h },
        { x1: 0, y1: 0, x2: t, y2: h },
        { x1: w - t, y1: 0, x2: w, y2: h },
    ];
    const found = sides.map((side) => ({
        ...dominantColor(image, side),
        size: (side.x2 - side.x1) * (side.y2 - side.y1),
    }));
    found.sort((a, b) => b.share * b.size - a.share * a.size);
    const whole = { x1: 0, y1: 0, x2: w, y2: h };
    const rim = found[0].color;
    const panels = commonColors(image, whole, 3, 4).filter(
        ({ color, share }) =>
            // A treemap's largest cell is common too, but not this common.
            share > 0.5 ||
            // A pale tint of the page is a panel that holds the whole chart.
            (share > P.page.share && colorDistance(color, rim) < P.page.tint)
    );
    return [rim, ...panels.map((p) => p.color)];
}

/**
 * Where the first ink lies when looking from each label towards the plot, and
 * how many labels agree on it. Tick labels all face the same thing at the same
 * distance: an axis line, tick marks, the start of the gridlines, the foot of
 * the bars, the rim of the panel. Labels on data points or around a pie do not.
 */
export function contact(
    image: Raster,
    labels: Label[],
    toward: "right" | "left" | "up" | "down",
    unit: number,
    reach: number
): number {
    const { width, height, data } = image;
    const band = Math.max(1, Math.round(0.25 * unit));
    const sideways = toward === "right" || toward === "left";
    const from = (label: Label) =>
        ({
            right: label.x2,
            left: label.x1,
            up: label.y1,
            down: label.y2,
        })[toward];
    const step = toward === "right" || toward === "down" ? 1 : -1;
    const hits = labels.flatMap((label) => {
        const isInk = (x: number, y: number) => {
            const p = (y * width + x) * 4;
            const b = label.background;
            return (
                Math.abs(data[p] - b[0]) > 14 ||
                Math.abs(data[p + 1] - b[1]) > 14 ||
                Math.abs(data[p + 2] - b[2]) > 14
            );
        };
        const start = 0.15 * unit;
        for (let d = Math.ceil(start); d < reach; d++) {
            for (let k = -band; k <= band; k++) {
                const along = from(label) + step * d;
                const across =
                    (sideways ? label.cy : (label.hang?.x ?? label.cx)) + k;
                const x = Math.round(sideways ? along : across);
                const y = Math.round(sideways ? across : along);
                if (x < 0 || y < 0 || x >= width || y >= height) return [];
                if (isInk(x, y)) return [sideways ? x : y];
            }
        }
        return [];
    });
    const agree = hits.map(
        (hit) => hits.filter((h) => Math.abs(h - hit) <= 0.3 * unit).length
    );
    return Math.max(0, ...agree) / labels.length;
}

/**
 * Share of the labels that face a bar of their own: looking towards the plot, a
 * block of one flat colour, as thick as a line of text at least, that ends
 * before the next label's place. Where bars do not start on a common line
 * (diverging bars), this is the only thing that ties the labels to the plot.
 */
export function facesBars(
    image: Raster,
    labels: Label[],
    toward: "right" | "left" | "up" | "down",
    unit: number,
    reach: number
): number {
    const { width, height, data } = image;
    const sideways = toward === "right" || toward === "left";
    const step = toward === "right" || toward === "down" ? 1 : -1;
    const [length, breadth] = sideways ? [width, height] : [height, width];
    const pixel = (along: number, across: number) => {
        const [x, y] = sideways ? [along, across] : [across, along];
        const p = (y * width + x) * 4;
        return data.subarray(p, p + 3);
    };
    const middle = (l: Label) => (sideways ? l.cy : (l.hang?.x ?? l.cx));
    const places = labels.map(middle).sort((a, b) => a - b);
    const pitch = Math.min(
        ...places.slice(1).map((v, i) => Math.max(unit, v - places[i]))
    );
    const deep = Math.round(1.2 * unit);
    const facing = (label: Label, across: number) => {
        if (across < 0 || across >= breadth) return false;
        const from = { right: label.x2, left: label.x1, up: label.y1, down: label.y2 };
        const start = Math.round(from[toward] + step * 0.3 * unit);
        let run = 0;
        let last: Uint8ClampedArray | undefined;
        for (let d = 0; d < reach; d++) {
            const at = start + step * d;
            if (at < 0 || at >= length) return false;
            const color = pixel(at, across);
            const ink = colorDistance(color, label.background) > 40;
            run = ink && last && colorDistance(color, last) < 14 ? run + 1 : ink ? 1 : 0;
            last = color;
            if (run < deep) continue;
            // Its thickness, measured halfway into the run.
            const inside = at - step * (deep >> 1);
            const own = pixel(inside, across);
            const extent = (way: number) => {
                let n = 0;
                while (n <= pitch) {
                    const v = across + way * (n + 1);
                    if (v < 0 || v >= breadth) return pitch;
                    if (colorDistance(pixel(inside, v), own) > 30) break;
                    n++;
                }
                return n;
            };
            const thick = extent(-1) + extent(1) + 1;
            return thick > 0.7 * unit && thick < pitch;
        }
        return false;
    };
    const hits = labels.filter((label) =>
        // A group of bars may meet, or leave a gap, right at the label.
        [0, -0.8 * unit, 0.8 * unit].some((shift) =>
            facing(label, Math.round(middle(label) + shift))
        )
    );
    return hits.length / labels.length;
}

/**
 * Whether labels stand around a circle, as in pie, radar and rose charts: such
 * a chart has no axes, though its labels can line up by chance.
 */
export function isPolar(labels: Label[], unit: number): boolean {
    let points = labels
        .filter((l) => !l.marker)
        .map((l) => ({ x: l.cx, y: l.cy, w: l.w / 2, h: l.h / 2 }));
    if (points.length < 6) return false;
    for (let round = 0; round < 12; round++) {
        // Least-squares circle (Kasa): x² + y² = a x + b y + c.
        const n = points.length;
        const mx = points.reduce((s, p) => s + p.x, 0) / n;
        const my = points.reduce((s, p) => s + p.y, 0) / n;
        let [uu, uv, vv, uz, vz] = [0, 0, 0, 0, 0];
        for (const p of points) {
            const u = p.x - mx;
            const v = p.y - my;
            const z = u * u + v * v;
            uu += u * u;
            uv += u * v;
            vv += v * v;
            uz += u * z;
            vz += v * z;
        }
        const det = uu * vv - uv * uv;
        if (Math.abs(det) < 1e-6) return false;
        const cu = (uz * vv - vz * uv) / (2 * det);
        const cv = (vz * uu - uz * uv) / (2 * det);
        const r = Math.sqrt(cu * cu + cv * cv + (uu + vv) / n);
        // Text stands beside the circle, so its own size is allowed for.
        const off = points.map((p) => {
            const dx = Math.abs(p.x - mx - cu);
            const dy = Math.abs(p.y - my - cv);
            const near = Math.hypot(
                Math.max(0, dx - p.w),
                Math.max(0, dy - p.h)
            );
            const far = Math.hypot(dx + p.w, dy + p.h);
            return Math.max(0, near - r, r - far) / r;
        });
        const worst = Math.max(...off);
        if (worst < 0.04) {
            // Four on a straight line are ticks, whatever circle fits them.
            const straight = points.some(
                (p) =>
                    points.filter((q) => Math.abs(p.y - q.y) < 0.4 * unit)
                        .length > 3 ||
                    points.filter(
                        (q) => Math.abs(p.x + p.w - q.x - q.w) < 0.4 * unit
                    ).length > 3
            );
            if (straight) return false;
            const angles = points
                .map((p) => Math.atan2(p.y - my - cv, p.x - mx - cu))
                .sort((a, b) => a - b);
            const gaps = angles.map((a, i) =>
                i ? a - angles[i - 1] : a - angles[n - 1] + 2 * Math.PI
            );
            return Math.max(...gaps) < Math.PI / 2;
        }
        const drop = Math.max(0.5 * worst, 0.04);
        points = points.filter((_, i) => off[i] < drop);
        if (points.length < 6) return false;
    }
    return false;
}
