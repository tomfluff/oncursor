import type { Raster, Rect } from "../../shared/raster";
import { colorDistance, median, unionRect, type Label } from "./labels";
import type { LegendResult } from "./legend";
import { P } from "./params";

/*
 * Legends without samples: the words themselves carry the series' colours.
 * Common in news charts (Pew) and on line charts (Our World in Data).
 */

/**
 * News charts often colour the words instead of drawing swatches: two or more
 * texts on a line, each in the colour of the bar right below it.
 */
export function findColoredText(
    image: Raster,
    rest: Label[],
    unit: number
): LegendResult | undefined {
    const matching = rest.filter((label) => {
        if (label.kind !== "level" || label.marker) return false;
        const [lo, hi] = [Math.min(...label.ink), Math.max(...label.ink)];
        if (hi - lo < 30) return false;
        if (label.w < 1.5 * unit) return false;
        const x = Math.round(label.cx);
        const at = (y: number) => {
            const p = (y * image.width + x) * 4;
            return image.data.subarray(p, p + 3);
        };
        for (let d = 2; d < 5 * unit; d++) {
            const y = Math.round(label.y2) + d;
            const end = Math.round(y + 0.8 * unit);
            if (end >= image.height) return false;
            const color = at(y + 1);
            if (colorDistance(color, label.background) < 40) continue;
            // The bar itself: one flat colour for a while, of the text's hue.
            // Letters are blended with the page, so only the hue can match.
            for (let v = y + 1; v < end; v++)
                if (colorDistance(at(v), color) > 25) return false;
            return hueDistance(color, label.ink) < 0.1;
        }
        return false;
    });
    let best: LegendResult | undefined;
    for (const seed of matching) {
        const entries = matching.filter(
            (l) => Math.abs(l.y2 - seed.y2) < 0.7 * unit
        );
        const distinct = entries.some(
            (l) => colorDistance(l.ink, seed.ink) > 30
        );
        if (entries.length < 2 || !distinct) continue;
        // Values on top of their bars match the bars' colours just as well.
        const T = P.textLegend;
        if (entries.every((l) => l.w < T.name * l.line)) continue;
        // Wrapped names: more lines of the same colour right above.
        for (let grown = true; grown; ) {
            const more = rest.filter(
                (l) =>
                    !entries.includes(l) &&
                    entries.some(
                        (e) =>
                            colorDistance(e.ink, l.ink) < 40 &&
                            Math.abs(e.cx - l.cx) < 2 * unit &&
                            e.y1 - l.y2 < unit &&
                            l.cy < e.cy
                    )
            );
            entries.push(...more);
            grown = more.length > 0;
        }
        const box = unionRect(entries);
        const score = entries.length;
        // The topmost line names the colours; repeats below are the same.
        if (!best || box.y1 < best.box.y1 - unit)
            best = { box, entries, score };
    }
    return best;
}

/** 0 for the same hue and saturation direction, towards 1 for opposite. */
function hueDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
    const tint = (c: ArrayLike<number>) => {
        const mean = (c[0] + c[1] + c[2]) / 3;
        const v = [c[0] - mean, c[1] - mean, c[2] - mean];
        const size = Math.hypot(...v) || 1;
        return v.map((x) => x / size);
    };
    const [p, q] = [tint(a), tint(b)];
    return (1 - (p[0] * q[0] + p[1] * q[1] + p[2] * q[2])) / 2;
}

/** How far a colour is from grey, 0..255. */
const tint = (c: ArrayLike<number>) =>
    Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);

/** Labels with at least two different text colours among them. */
const varied = (labels: Label[]) =>
    labels.some((l) => colorDistance(l.ink, labels[0].ink) > 35);

/**
 * Series names at the right-hand ends of the lines: a column of words that
 * starts where the plot ends, in the colours of the lines.
 */
export function findLineEnds(
    image: Raster,
    rest: Label[],
    /** The horizontal and vertical tick labels: they bound the plot. */
    row: Rect | undefined,
    column: Rect | undefined,
    unit: number
): LegendResult | undefined {
    if (!row || !column) return undefined;
    const names = rest.filter(
        (l) =>
            l.kind === "level" &&
            !l.marker &&
            l.y1 > column.y1 - 2 * unit &&
            l.cy < row.y1 &&
            l.x1 > row.x2 - 3 * unit &&
            l.w > unit &&
            l.line < P.legend.maxLine * unit &&
            tint(l.ink) > P.textLegend.tint
    );
    let best: Label[] = [];
    for (const seed of names) {
        const column = names.filter(
            (l) => Math.abs(l.x1 - seed.x1) < 0.5 * unit
        );
        if (column.length > best.length) best = column;
    }
    const enough =
        best.length > 1 ? varied(best) : best.some((l) => meetsLine(image, l, unit));
    if (!enough) return undefined;
    return { box: unionRect(best), entries: best, score: best.length + 0.5 };
}

/** Whether a line of the text's own colour ends right before the text. */
function meetsLine(image: Raster, label: Label, unit: number): boolean {
    const from = Math.round(label.x1) - 2;
    let hits = 0;
    for (let x = from; x > Math.max(0, from - 2 * unit); x--) {
        for (let y = Math.round(label.y1); y < label.y2; y++) {
            const p = (y * image.width + x) * 4;
            const pixel = image.data.subarray(p, p + 3);
            if (colorDistance(pixel, label.background) < 60) continue;
            if (hueDistance(pixel, label.ink) > 0.1) continue;
            hits++;
            break;
        }
    }
    return hits > 0.6 * unit;
}

/**
 * Series names inside the plot, each in its line's or bar's colour. Values
 * are coloured the same way, so only texts longer than a number count.
 */
export function findColoredNames(
    rest: Label[],
    row: Rect | undefined,
    unit: number
): LegendResult | undefined {
    if (!row) return undefined;
    const T = P.textLegend;
    const names = rest.filter(
        (l) =>
            l.cy < row.y1 &&
            l.kind === "level" &&
            !l.marker &&
            tint(l.ink) > T.tint &&
            l.w > T.name * l.line &&
            l.line < P.legend.maxLine * unit
    );
    if (names.length < 2 || names.length > T.most || !varied(names))
        return undefined;
    // Names are set in one size; a coloured heading is larger.
    const line = median(names.map((l) => l.line));
    if (names.some((l) => Math.abs(l.line - line) > 0.35 * line))
        return undefined;
    return { box: unionRect(names), entries: names, score: 2 };
}
