import type { Raster, Rect } from "../../shared/raster";
import { alignedGroups } from "./axes";
import {
    colorDistance,
    median,
    unionRect,
    type Label,
} from "./labels";
import type { LegendResult } from "./legend";
import { P } from "./params";

export interface SpecialLegend extends LegendResult {
    /** A size legend, which often shares its column with a colour legend. */
    stacks?: boolean;
}

/** The two kinds of legend that have no swatch per entry. */
export function findSpecialLegend(
    image: Raster,
    labels: Label[],
    unit: number
): SpecialLegend | undefined {
    const texts = labels.filter((l) => !l.marker && l.kind === "level");
    return findColorBar(image, texts, unit) ?? findSizeLegend(image, texts, unit);
}

/**
 * A colour bar: a band whose colour changes smoothly from end to end, with a
 * row or column of numbers alongside. To the axis rules its numbers look like
 * a second axis, so this has to run before them.
 */
function findColorBar(
    image: Raster,
    labels: Label[],
    unit: number
): LegendResult | undefined {
    const tolerance = P.strip.align * unit;
    const columns = alignedGroups(labels, [(l) => l.x1, (l) => l.x2], tolerance);
    const rows = alignedGroups(labels, [(l) => l.cy], tolerance);
    let best: LegendResult | undefined;
    const consider = (group: Label[], along: "x" | "y") => {
        const members = group.filter((m) => m.line < 1.5 * unit);
        if (members.length < 2 || members.length <= (best?.score ?? 1)) return;
        const bar = gradientBeside(image, unionRect(members), along, unit);
        if (!bar) return;
        // Only the labels that stand along the bar belong to it.
        const [a, b] = along === "x" ? [bar.x1, bar.x2] : [bar.y1, bar.y2];
        const own = members.filter((m) => {
            const at = along === "x" ? m.cx : m.cy;
            return at > a - unit && at < b + unit;
        });
        if (own.length < 2) return;
        best = {
            box: unionRect([bar, ...own]),
            entries: own,
            score: own.length,
        };
    };
    for (const group of columns) consider(group, "y");
    for (const group of rows) consider(group, "x");
    return best;
}

/** Looks on both sides of a strip of labels for a band of changing colour. */
function gradientBeside(
    image: Raster,
    strip: Rect,
    along: "x" | "y",
    unit: number
): Rect | undefined {
    const horizontal = along === "x";
    const length = horizontal ? image.width : image.height;
    const depth = horizontal ? image.height : image.width;
    const at = (i: number, j: number) => {
        const p = (horizontal ? j * image.width + i : i * image.width + j) * 4;
        return image.data.subarray(p, p + 3);
    };
    const [from, to, near, far] = horizontal
        ? [strip.x1, strip.x2, strip.y1, strip.y2]
        : [strip.y1, strip.y2, strip.x1, strip.x2];
    const middle = Math.round((from + to) / 2);
    const gradient = (j: number): [number, number] | undefined => {
        // Grow from the middle for as long as neighbours differ only slightly.
        const smooth = (i: number) => colorDistance(at(i, j), at(i + 1, j)) <= 14;
        let a = middle;
        let b = middle;
        while (a > 0 && smooth(a - 1)) a--;
        while (b < length - 2 && smooth(b)) b++;
        if (b - a < 0.6 * (to - from) || b - a < 4 * unit) return undefined;
        // Flat areas are smooth too; a colour scale keeps changing.
        const steps = 12;
        let changes = 0;
        for (let k = 0; k < steps; k++) {
            const p = Math.round(a + 2 + ((b - a - 4) * k) / steps);
            const q = Math.round(a + 2 + ((b - a - 4) * (k + 1)) / steps);
            if (colorDistance(at(p, j), at(q, j)) > 3) changes++;
        }
        const whole = colorDistance(at(a + 2, j), at(b - 2, j));
        return changes >= 0.7 * steps && whole > 40 ? [a, b + 1] : undefined;
    };
    for (const side of [-1, 1]) {
        const start = side < 0 ? near : far;
        for (let d = 0.2 * unit; d < 3 * unit; d += Math.max(1, 0.2 * unit)) {
            const j = Math.round(start + side * d);
            if (j < 0 || j >= depth) break;
            const span = gradient(j);
            if (!span) continue;
            // Thickness: while the colour stays that of the scanned line.
            const same = (k: number) =>
                [0.25, 0.5, 0.75].every((f) => {
                    const i = Math.round(span[0] + f * (span[1] - span[0]));
                    return colorDistance(at(i, k), at(i, j)) < 14;
                });
            let lo = j;
            let hi = j;
            while (lo > 0 && same(lo - 1)) lo--;
            while (hi < depth - 1 && same(hi + 1)) hi++;
            if (hi - lo < 0.4 * unit || hi - lo > 0.5 * (span[1] - span[0]))
                continue;
            return horizontal
                ? { x1: span[0], x2: span[1], y1: lo, y2: hi + 1 }
                : { y1: span[0], y2: span[1], x1: lo, x2: hi + 1 };
        }
    }
    return undefined;
}

/**
 * A size legend: circles on one centre line that grow from entry to entry.
 * They may be open, overlap each other, or be far larger than the text.
 */
function findSizeLegend(
    image: Raster,
    labels: Label[],
    unit: number
): SpecialLegend | undefined {
    const reach = Math.round(9 * unit);
    /** The runs of ink left of a label, on its middle line. */
    const inkRuns = (label: Label) => {
        const y = Math.round(label.cy);
        const runs: { x1: number; x2: number }[] = [];
        for (let x = Math.round(label.x1 - 0.2 * unit); x >= 0; x--) {
            if (label.x1 - x > reach) break;
            const p = (y * image.width + x) * 4;
            const pixel = image.data.subarray(p, p + 3);
            if (colorDistance(pixel, label.background) < 30) continue;
            const last = runs[runs.length - 1];
            if (last && last.x1 - x <= 2) last.x1 = x;
            else runs.push({ x1: x, x2: x + 1 });
        }
        return runs;
    };
    const groups = alignedGroups(
        labels,
        [(l) => l.x1, (l) => l.cx],
        0.5 * unit
    );
    for (const group of groups) {
        // Neighbouring entries only: an even, close column.
        const sorted = [...group].sort((a, b) => a.cy - b.cy);
        for (let i = 0; i + 2 < sorted.length; i++) {
            const members = [sorted[i], sorted[i + 1]];
            const pitch = members[1].cy - members[0].cy;
            for (let j = i + 2; j < sorted.length; j++) {
                const gap = sorted[j].cy - sorted[j - 1].cy;
                if (Math.abs(gap - pitch) > 0.35 * pitch) break;
                members.push(sorted[j]);
            }
            if (members.length < 3 || pitch > 6 * unit) continue;
            const circles = sizesOnOneLine(members.map(inkRuns), unit);
            if (!circles) continue;
            const round = members.map((m, k) =>
                roundness(image, circles[k], m.cy)
            );
            if (round.reduce((a, b) => a + b, 0) < 0.75 * round.length) continue;
            const widest = Math.max(...circles.map((c) => c.x2 - c.x1));
            const box = unionRect([
                ...members,
                ...circles.map((c, k) => ({
                    ...c,
                    y1: members[k].cy - (c.x2 - c.x1) / 2,
                    y2: members[k].cy + (c.x2 - c.x1) / 2,
                })),
            ]);
            if (widest < 0.8 * unit) continue;
            return {
                box,
                entries: members,
                score: members.length,
                stacks: true,
            };
        }
    }
    return undefined;
}

/**
 * Seaborn sets its colour, size and marker legends in one column of text, each
 * under a heading. From the size legend, takes in the lines above and below
 * that start where its own text starts, and the headings over them.
 */
export function growStack(
    legend: SpecialLegend,
    labels: Label[],
    unit: number
): SpecialLegend {
    const entries = [...legend.entries];
    let box = legend.box;
    const start = median(entries.map((e) => e.x1));
    const line = median(entries.map((e) => e.line));
    for (let grown = true; grown; ) {
        grown = false;
        for (const label of labels) {
            if (label.marker || label.kind !== "level") continue;
            if (entries.includes(label)) continue;
            const gap = Math.max(label.y1, box.y1) - Math.min(label.y2, box.y2);
            if (gap < -0.3 * unit || gap > 1.3 * unit) continue;
            if (Math.abs(label.line - line) > 0.35 * line) continue;
            const entry = Math.abs(label.x1 - start) < 0.5 * unit;
            const heading =
                label.cx > box.x1 &&
                label.cx < box.x2 + unit &&
                label.x1 > box.x1 - 3 * unit;
            if (!entry && !heading) continue;
            entries.push(label);
            box = unionRect([box, label]);
            grown = true;
        }
    }
    return { ...legend, entries, box, score: entries.length };
}

/** Share of eight directions in which the circle's rim is where it should be. */
function roundness(
    image: Raster,
    { x1, x2 }: { x1: number; x2: number },
    cy: number
): number {
    const cx = (x1 + x2) / 2;
    const r = (x2 - x1) / 2;
    const slack = Math.max(1.5, 0.08 * r);
    let hits = 0;
    for (let k = 0; k < 8; k++) {
        const angle = (k * Math.PI) / 4;
        let last: Uint8ClampedArray | undefined;
        for (let d = r - slack; d <= r + slack; d += 0.5) {
            const x = Math.round(cx - 0.5 + d * Math.cos(angle));
            const y = Math.round(cy - 0.5 + d * Math.sin(angle));
            if (x < 0 || y < 0 || x >= image.width || y >= image.height) break;
            const p = (y * image.width + x) * 4;
            const pixel = image.data.subarray(p, p + 3);
            if (last && colorDistance(last, pixel) > 25) {
                hits++;
                break;
            }
            last = pixel;
        }
    }
    return hits / 8;
}

/** Picks one interval per entry so that all share a centre and widths grow. */
function sizesOnOneLine(
    entries: { x1: number; x2: number }[][],
    unit: number
): { x1: number; x2: number }[] | undefined {
    const options = entries.map((runs) =>
        runs.flatMap((near, i) =>
            // An open circle is two runs: its near rim and its far rim.
            runs.slice(i, i + 3).map((far) => ({ x1: far.x1, x2: near.x2 }))
        )
    );
    const center = (c: { x1: number; x2: number }) => (c.x1 + c.x2) / 2;
    for (const seed of options[0]) {
        const picked = options.map((list) =>
            list
                .filter((c) => Math.abs(center(c) - center(seed)) < 0.2 * unit)
                .sort((a, b) => b.x2 - b.x1 - (a.x2 - a.x1))
                .at(0)
        );
        if (!picked.every((c) => c !== undefined)) continue;
        const widths = picked.map((c) => c.x2 - c.x1);
        const steps = widths.slice(1).map((w, i) => w - widths[i]);
        const typical = median(steps.map(Math.abs));
        const growing =
            steps.every((s) => s > 0) || steps.every((s) => s < 0);
        if (growing && typical >= 1) return picked;
    }
    return undefined;
}
