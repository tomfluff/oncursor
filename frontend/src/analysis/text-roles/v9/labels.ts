import { dominantColor, type Raster, type Rect } from "../../shared/raster";
import type { TextBox } from "../../shared/textDetector";
import { P } from "./params";

export type RGB = [number, number, number];

/** A text box prepared for geometry: tight, with its look and direction. */
export interface Label extends Rect {
    index: number;
    cx: number;
    cy: number;
    w: number;
    h: number;
    /** Height of the text line itself, whatever its direction. */
    line: number;
    kind: "level" | "upright" | "slanted";
    /** For slanted text: the end nearest the axis when hanging below it. */
    hang?: { x: number; y: number };
    background: RGB;
    ink: RGB;
    /**
     * Not text but a mark the detector took for it: a solid dot or square, or
     * a stack of differently coloured swatches.
     */
    marker: boolean;
    source: TextBox;
}

export const colorDistance = (a: ArrayLike<number>, b: ArrayLike<number>) =>
    Math.max(
        Math.abs(a[0] - b[0]),
        Math.abs(a[1] - b[1]),
        Math.abs(a[2] - b[2])
    );

export const median = (values: number[]): number => {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    return sorted.length % 2
        ? sorted[mid]
        : (sorted[mid - 1] + sorted[mid]) / 2;
};

export const unionRect = (rects: Rect[]): Rect => ({
    x1: Math.min(...rects.map((r) => r.x1)),
    y1: Math.min(...rects.map((r) => r.y1)),
    x2: Math.max(...rects.map((r) => r.x2)),
    y2: Math.max(...rects.map((r) => r.y2)),
});

export const overlapArea = (a: Rect, b: Rect) =>
    Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) *
    Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));

/**
 * Shrinks a rectangle to the ink of its text. Ink that runs on past the border
 * (an axis line, a tick mark, a gridline, a neighbour) is not the text's own.
 */
function tightenToInk(image: Raster, rect: Rect) {
    const x1 = Math.max(0, Math.floor(rect.x1));
    const y1 = Math.max(0, Math.floor(rect.y1));
    const x2 = Math.min(image.width, Math.ceil(rect.x2));
    const y2 = Math.min(image.height, Math.ceil(rect.y2));
    const w = x2 - x1;
    const h = y2 - y1;
    const { color: background } = dominantColor(image, rect);
    const fallback = { rect, background, ink: background, fill: 0, spread: 0 };
    if (w < 3 || h < 3) return fallback;

    const diff = new Uint8Array(w * h);
    let strongest = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const p = ((y1 + y) * image.width + x1 + x) * 4;
            const d = Math.max(
                Math.abs(image.data[p] - background[0]),
                Math.abs(image.data[p + 1] - background[1]),
                Math.abs(image.data[p + 2] - background[2])
            );
            diff[y * w + x] = d;
            if (d > strongest) strongest = d;
        }
    }
    const cut = Math.max(P.label.inkDiff, 0.3 * strongest);
    // Flood fill each piece of ink; drop the ones that touch the border.
    const seen = new Uint8Array(w * h);
    const stack: number[] = [];
    let kept = 0;
    let dropped = 0;
    const sum = [0, 0, 0];
    const pieces: { area: number; color: number[] }[] = [];
    let inkCount = 0;
    const box = { x1: w, y1: h, x2: 0, y2: 0 };
    for (let start = 0; start < w * h; start++) {
        if (seen[start] || diff[start] <= cut) continue;
        let bx1 = w;
        let by1 = h;
        let bx2 = 0;
        let by2 = 0;
        let area = 0;
        const from = [0, 0, 0];
        stack.push(start);
        seen[start] = 1;
        while (stack.length) {
            const i = stack.pop() as number;
            const y = (i / w) | 0;
            const x = i - y * w;
            area++;
            const p = ((y1 + y) * image.width + x1 + x) * 4;
            for (let k = 0; k < 3; k++) from[k] += image.data[p + k];
            bx1 = Math.min(bx1, x);
            by1 = Math.min(by1, y);
            bx2 = Math.max(bx2, x + 1);
            by2 = Math.max(by2, y + 1);
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const nx = x + dx;
                    const ny = y + dy;
                    if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
                    const j = ny * w + nx;
                    if (!seen[j] && diff[j] > cut) {
                        seen[j] = 1;
                        stack.push(j);
                    }
                }
            }
        }
        const touches =
            (bx1 === 0 && x1 > 0) ||
            (by1 === 0 && y1 > 0) ||
            (bx2 === w && x2 < image.width) ||
            (by2 === h && y2 < image.height);
        if (touches) {
            dropped += area;
            continue;
        }
        kept += area;
        for (let k = 0; k < 3; k++) sum[k] += from[k];
        pieces.push({ area, color: from.map((v) => v / area) });
        inkCount += area;
        box.x1 = Math.min(box.x1, bx1);
        box.y1 = Math.min(box.y1, by1);
        box.x2 = Math.max(box.x2, bx2);
        box.y2 = Math.max(box.y2, by2);
    }
    if (!inkCount || kept < 0.3 * (kept + dropped)) return fallback;
    const ink = sum.map((v) => v / inkCount) as RGB;
    return {
        rect: {
            x1: x1 + box.x1,
            y1: y1 + box.y1,
            x2: x1 + box.x2,
            y2: y1 + box.y2,
        },
        background,
        ink,
        fill: inkCount / ((box.x2 - box.x1) * (box.y2 - box.y1)),
        spread:
            pieces.reduce(
                (total, p) => total + p.area * colorDistance(p.color, ink),
                0
            ) / inkCount,
    };
}

/** Whether a box is a patch of colour: its fill is not what surrounds it. */
function isFilled(image: Raster, rect: Rect, inside: RGB): boolean {
    const by = 0.4 * Math.min(rect.x2 - rect.x1, rect.y2 - rect.y1);
    const sides = [
        { ...rect, y1: rect.y1 - by, y2: rect.y1 - 1 },
        { ...rect, y1: rect.y2 + 1, y2: rect.y2 + by },
        { ...rect, x1: rect.x1 - by, x2: rect.x1 - 1 },
        { ...rect, x1: rect.x2 + 1, x2: rect.x2 + by },
    ];
    return sides.every(
        (side) => colorDistance(dominantColor(image, side).color, inside) > 24
    );
}

export function prepareLabels(image: Raster, boxes: TextBox[]): Label[] {
    return boxes.map((source, index) => {
        const [a, b, c, d] = source.quad;
        const sideA = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const sideB = Math.hypot(d[0] - a[0], d[1] - a[1]);
        const tilt = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
        const long = Math.max(sideA, sideB);
        const short = Math.min(sideA, sideB);
        // Short boxes have no reliable direction: a lone digit is never slanted.
        const slanted =
            long > 1.6 * short &&
            Math.abs(tilt) > P.label.slantFrom &&
            Math.abs(tilt) < P.label.slantTo;
        const tight = tightenToInk(image, source);
        // The rotated rectangle's bounds are the best box for slanted text.
        const rect = slanted ? source : tight.rect;
        const label: Label = {
            index,
            x1: rect.x1,
            y1: rect.y1,
            x2: rect.x2,
            y2: rect.y2,
            cx: (rect.x1 + rect.x2) / 2,
            cy: (rect.y1 + rect.y2) / 2,
            w: rect.x2 - rect.x1,
            h: rect.y2 - rect.y1,
            line: 0.8 * short,
            kind: slanted
                ? "slanted"
                : sideB > 1.5 * sideA
                  ? "upright"
                  : "level",
            background: tight.background,
            ink: tight.ink,
            marker:
                // A solid bar lying on its side; an upright one may be an "l".
                (sideA > sideB && tight.fill > 0.92) ||
                (long < 1.7 * short &&
                    (tight.fill > 0.76 ||
                        isFilled(image, source, tight.background))) ||
                (sideB > 1.5 * sideA && tight.spread > 30),
            source,
        };
        if (slanted) {
            // Rising text (tilt < 0) hangs from its right end, falling text
            // from its left end.
            const [p, q] = tilt < 0 ? [b, c] : [a, d];
            label.hang = { x: (p[0] + q[0]) / 2, y: (p[1] + q[1]) / 2 };
        }
        return label;
    });
}
