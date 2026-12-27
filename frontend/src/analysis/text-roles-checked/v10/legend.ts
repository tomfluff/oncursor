import type { Raster, Rect } from "../../shared/raster";
import type { Edges } from "./evidence";
import {
    colorDistance,
    median,
    unionRect,
    type Label,
    type RGB,
} from "./labels";
import { P } from "./params";

/** The colour sample beside a legend entry's text. */
export interface Swatch {
    box: Rect;
    color: RGB;
    /** Distance to the text. */
    gap: number;
    /** Share of the box that is ink: 1 for a solid patch, low for a line. */
    fill: number;
    /** A flat, unbroken stroke or block: no letters look like this. */
    clean: boolean;
    /** The detector boxed it as text, so it may be a character after all. */
    doubtful: boolean;
}

export interface LegendResult {
    box: Rect;
    entries: Label[];
    score: number;
}

export type Side = "left" | "right";
const SIDES: Side[] = ["left", "right"];
export type Swatches = Record<Side, Map<Label, Swatch>>;

/** The difference from the label's own background that counts as ink. */
const INK = P.label.inkDiff * 0.7;

class SwatchFinder {
    private readonly image: Raster;
    private readonly unit: number;
    private readonly labels: Label[];

    constructor(image: Raster, labels: Label[], unit: number) {
        this.image = image;
        this.labels = labels;
        this.unit = unit;
    }

    private isInk(x: number, y: number, background: RGB): boolean {
        const p = (y * this.image.width + x) * 4;
        const d = this.image.data;
        return (
            Math.abs(d[p] - background[0]) > INK ||
            Math.abs(d[p + 1] - background[1]) > INK ||
            Math.abs(d[p + 2] - background[2]) > INK
        );
    }

    /**
     * FigureSeer's test, made stricter: look beside the text, level with it,
     * for one short piece of ink with clear space around it.
     */
    beside(label: Label, side: Side): Swatch | undefined {
        const L = P.legend;
        const { image } = this;
        // A legend may be set larger or smaller than the rest of the text.
        const h = Math.min(1.6 * this.unit, Math.max(0.6 * this.unit, label.line));
        const step = side === "left" ? -1 : 1;
        const startX =
            side === "left"
                ? Math.floor(label.x1) - 2
                : Math.ceil(label.x2) + 1;
        const mid = Math.round(label.cy);
        const y1 = Math.max(0, Math.round(mid - 0.45 * h));
        const y2 = Math.min(image.height - 1, Math.round(mid + 0.45 * h));
        const level = this.labels.filter(
            (o) => o !== label && !o.marker && o.y1 < y2 && o.y2 > y1
        );
        const texts = level.filter((o) => Math.max(o.w, o.h) > 1.7 * h);
        const small = level.filter((o) => Math.max(o.w, o.h) <= 1.7 * h);
        /** An axis line, a legend frame or a bar's side: ink that runs on. */
        const isWall = (x: number) => {
            const reach = Math.ceil(1.1 * h);
            // One way is enough: a frame's corner sits right by the first and
            // the last entry.
            const at = (y: number) => {
                const p = (y * image.width + x) * 4;
                return image.data.subarray(p, p + 3);
            };
            const own = at(mid);
            return [-1, 1].some((way) => {
                for (let k = 0; k <= reach; k++) {
                    const y = mid + way * k;
                    if (y < 0 || y >= image.height) return false;
                    if (!this.isInk(x, y, label.background)) return false;
                    // Another colour: the next of a stack of touching swatches.
                    if (colorDistance(at(y), own) > 60) return false;
                }
                return true;
            });
        };
        const limit = Math.round(
            (L.swatchGap + L.swatchMax + L.swatchBreak) * h
        );
        let first = -1;
        let last = -1;
        for (let i = 0; i <= limit; i++) {
            const x = startX + step * i;
            if (x < 0 || x >= image.width) break;
            if (texts.some((t) => x >= t.x1 && x <= t.x2)) break;
            let ink = false;
            for (let y = y1; y <= y2 && !ink; y++)
                ink = this.isInk(x, y, label.background);
            if (ink && isWall(x)) {
                // A legend's frame may stand a pixel or two past the sample.
                if (first >= 0 && (i - last > 2 || last - first > h)) break;
                return undefined;
            }
            if (ink) {
                if (first < 0) {
                    if (i > L.swatchGap * h) return undefined;
                    first = i;
                }
                last = i;
            } else if (first >= 0 && i - last > L.swatchBreak * h) break;
        }
        if (first < 0) return undefined;
        const length = last - first + 1;
        if (length < L.swatchMin * h || length > L.swatchMax * h)
            return undefined;
        const xa = startX + step * first;
        const xb = startX + step * last;
        const swatch = this.measure(
            Math.min(xa, xb),
            Math.max(xa, xb) + 1,
            mid,
            label,
            L.swatchTall * h
        );
        if (!swatch) return undefined;
        const { box } = swatch;
        const doubtful = small.some(
            (o) => Math.min(o.x2, box.x2) - Math.max(o.x1, box.x1) > 0
        );
        return { ...swatch, gap: first, doubtful };
    }

    /** Follows the ink of columns x1..x2 up and down and describes it. */
    private measure(
        x1: number,
        x2: number,
        mid: number,
        label: Label,
        maxTall: number
    ): Omit<Swatch, "gap" | "doubtful"> | undefined {
        const { image } = this;
        const center = (x1 + x2) >> 1;
        const at = (y: number) => {
            const p = (y * image.width + center) * 4;
            return image.data.subarray(p, p + 3);
        };
        const own = at(mid);
        const solid = this.isInk(center, mid, label.background);
        const rowHasInk = (y: number) => {
            // Touching swatches (ggplot, Excel) end where the colour changes.
            if (
                solid &&
                Math.abs(y - mid) > 0.3 * label.line &&
                colorDistance(at(y), own) > 60
            )
                return false;
            for (let x = x1; x < x2; x++)
                if (this.isInk(x, y, label.background)) return true;
            return false;
        };
        let top = mid;
        let bottom = mid;
        while (top > 0 && mid - top <= maxTall && rowHasInk(top - 1)) top--;
        while (
            bottom < image.height - 1 &&
            bottom - mid <= maxTall &&
            rowHasInk(bottom + 1)
        )
            bottom++;
        if (bottom - top > maxTall) return undefined;
        const sum = [0, 0, 0];
        let count = 0;
        for (let y = top; y <= bottom; y++) {
            for (let x = x1; x < x2; x++) {
                if (!this.isInk(x, y, label.background)) continue;
                const p = (y * image.width + x) * 4;
                for (let k = 0; k < 3; k++) sum[k] += image.data[p + k];
                count++;
            }
        }
        if (!count) return undefined;
        let along = 0;
        const axis = (top + bottom) >> 1;
        for (let x = x1; x < x2; x++)
            if (this.isInk(x, axis, label.background)) along++;
        return {
            box: { x1, y1: top, x2, y2: bottom + 1 },
            color: sum.map((v) => v / count) as RGB,
            fill: count / ((x2 - x1) * (bottom + 1 - top)),
            clean: along > 0.9 * (x2 - x1),
        };
    }
}

export function findSwatches(
    image: Raster,
    labels: Label[],
    unit: number
): Swatches {
    const finder = new SwatchFinder(image, labels, unit);
    const found: Swatches = { left: new Map(), right: new Map() };
    for (const label of labels) {
        if (label.marker || label.kind !== "level" || label.w < 0.4 * unit) continue;
        for (const side of SIDES) {
            const swatch = finder.beside(label, side);
            if (swatch) found[side].set(label, swatch);
        }
    }
    // The detector sometimes boxes a hatched sample as text, which hides it.
    // Such a box stands exactly under (or over) the sample of another entry.
    for (const [label, known] of [...found.left]) {
        const { x1, x2 } = known.box;
        const slack = 0.35 * unit;
        if (known.doubtful || x2 - x1 < 1.2 * unit) continue;
        for (const box of labels) {
            if (Math.abs(box.x1 - x1) > slack || Math.abs(box.x2 - x2) > slack)
                continue;
            const text = labels.find(
                (l) =>
                    !found.left.has(l) &&
                    !l.marker &&
                    l.kind === "level" &&
                    Math.abs(l.x1 - label.x1) < slack &&
                    Math.abs(l.cy - box.cy) < 0.4 * unit
            );
            if (!text) continue;
            found.left.set(text, {
                box,
                color: box.ink,
                gap: text.x1 - box.x2,
                fill: 0.5,
                clean: false,
                doubtful: false,
            });
        }
    }
    return found;
}

/**
 * Entries whose sample is inside their text box, because the detector read
 * "o Females" as one word. Such a box starts where the other samples start.
 */
function findGlued(
    members: { label: Label; swatch: Swatch }[],
    rest: Label[],
    unit: number
): Label[] {
    const known = new Set(members.map((m) => m.label));
    // In a row, the space between one entry's text and the next one's sample.
    const spaces = members.flatMap(({ label }) =>
        members.flatMap(({ label: next, swatch }) => {
            const space = swatch.box.x1 - label.x2;
            const level = Math.abs(next.cy - label.cy) < 0.4 * unit;
            return level && space > 0 && space < 5 * unit ? [space] : [];
        })
    );
    return rest.filter((l) => {
        if (known.has(l) || l.marker || l.kind !== "level") return false;
        if (l.w < 1.8 * unit) return false;
        return members.some(({ label, swatch }) => {
            // The first word of a heading is no sample.
            if (swatch.doubtful) return false;
            if (Math.abs(l.line - label.line) > 0.3 * label.line) return false;
            const gap =
                Math.max(l.y1, label.y1) - Math.min(l.y2, label.y2);
            const follows =
                Math.abs(l.cy - label.cy) < 0.4 * unit &&
                spaces.some((s) => Math.abs(l.x1 - label.x2 - s) < 0.4 * unit);
            if (follows) return true;
            return (
                Math.abs(l.x1 - swatch.box.x1) < 0.25 * unit &&
                Math.abs(l.x1 - label.x1) > 0.5 * unit &&
                gap > -0.2 * unit &&
                gap < P.legend.lineGap * unit
            );
        });
    });
}

const sameSize = (a: Rect, b: Rect, most = 1.8) => {
    const ratio = (p: number, q: number) => Math.max(p, q) / Math.min(p, q);
    return (
        ratio(a.x2 - a.x1, b.x2 - b.x1) < most &&
        ratio(a.y2 - a.y1, b.y2 - b.y1) < most
    );
};

/** Finds the legend among the labels that no axis uses. */
export function findLegend(
    rest: Label[],
    swatches: Swatches,
    unit: number,
    edges: Edges,
    page: RGB[],
    imageWidth: number,
    /** Before the axes are known: only a left-hand, many-coloured legend. */
    strict = false,
    /** Receives every group that could be a legend; see features.ts. */
    collect?: (candidate: LegendResult) => void
): LegendResult | undefined {
    const L = P.legend;
    let best: LegendResult | undefined;
    // One side for the whole legend, left preferred (FigureSeer).
    for (const side of strict ? (["left"] as Side[]) : SIDES) {
        const valid: LegendResult[] = [];
        const entries = rest.flatMap((label) => {
            const swatch = swatches[side].get(label);
            // Headings are larger than any legend.
            if (label.line > L.maxLine * unit) return [];
            return swatch ? [{ label, swatch }] : [];
        });
        const group = entries.map((_, i) => i);
        const root = (i: number): number =>
            group[i] === i ? i : (group[i] = root(group[i]));
        entries.forEach((a, i) => {
            for (let j = 0; j < i; j++) {
                const b = entries[j];
                const vGap =
                    Math.max(a.label.y1, b.label.y1) -
                    Math.min(a.label.y2, b.label.y2);
                const hGap =
                    Math.max(a.label.x1, b.label.x1) -
                    Math.min(a.label.x2, b.label.x2);
                const edge = side === "left" ? "x1" : "x2";
                const stacked =
                    Math.abs(a.label[edge] - b.label[edge]) < 0.6 * unit &&
                    vGap <
                        (Math.abs(a.swatch.box.x1 - b.swatch.box.x1) < 0.4 * unit
                            ? L.lineGapAligned
                            : L.lineGap) *
                            unit;
                const beside =
                    Math.abs(a.label.cy - b.label.cy) < 0.6 * unit &&
                    (hGap < 3 * unit ||
                        (hGap < L.rowGap * unit &&
                            sameSize(a.swatch.box, b.swatch.box)) ||
                        (hGap < L.rowGapAlike * unit &&
                            sameSize(a.swatch.box, b.swatch.box, 1.2)));
                if (stacked || beside) group[root(i)] = root(j);
            }
        });
        const byRoot = new Map<number, typeof entries>();
        entries.forEach((entry, i) => {
            const members = byRoot.get(root(i));
            if (members) members.push(entry);
            else byRoot.set(root(i), [entry]);
        });
        for (const members of byRoot.values()) {
            const glued = side === "left" ? findGlued(members, rest, unit) : [];
            const colors: RGB[] = [];
            for (const { swatch } of members) {
                if (colors.every((c) => colorDistance(c, swatch.color) > 25))
                    colors.push(swatch.color);
            }
            const sure = members.filter((m) => !m.swatch.doubtful);
            // Samples the detector took for text still count when they stand
            // exactly below each other.
            const lined =
                members.length > 1 &&
                members.every(
                    ({ swatch: { box } }) =>
                        box.x2 - box.x1 < 1.4 * unit &&
                        Math.abs(
                            box.x1 + box.x2 -
                                members[0].swatch.box.x1 -
                                members[0].swatch.box.x2
                        ) <
                        0.3 * unit
                );
            if (!sure.length && !lined) continue;
            // Samples exist to tell series apart. A set that all looks the same
            // is bars beside their values, or a curve beside its numbers.
            const plain =
                !glued.length &&
                members.length > 1 &&
                colors.length < 2 &&
                members.every(
                    ({ swatch }) =>
                        Math.abs(swatch.fill - members[0].swatch.fill) < 0.15
                );
            if (plain) continue;
            if (strict && sure.length + glued.length < 2) continue;
            if (strict && colors.length + glued.length < 2) continue;
            /** One entry alone is a legend only if its sample is a clear line. */
            const singlePenalty = ({ box, clean }: Swatch) =>
                clean &&
                box.x2 - box.x1 > 1.2 * unit &&
                box.y2 - box.y1 < 0.6 * unit
                    ? -0.3
                    : 0.6;
            // Words on a coloured cell are values, unless the page has that colour.
            // White is safe too: legends on tinted pages often have a white box.
            const onPage = members.filter(({ label }) =>
                [...page, [255, 255, 255]].some(
                    (c) => colorDistance(c, label.background) < 30
                )
            );
            const count = members.length + glued.length;
            // Lines this long are a heading or a note, cut after a first word.
            const widths = members.map((m) => m.label.w);
            // Not so when every line has a sample of its own colour, and none is
            // just the line's first letters.
            const certain =
                sure.length === members.length &&
                colors.length === members.length &&
                members.every(
                    ({ label, swatch }) =>
                        colorDistance(label.ink, swatch.color) > 60
                );
            const widest = count > 1 && certain ? L.maxWidthSure : L.maxWidth;
            if (median(widths) > widest * imageWidth) continue;
            const score =
                count +
                (onPage.length < members.length / 2 ? -1.5 : 0) +
                (side === "left" ? 0.3 : 0) -
                (count < 2 ? singlePenalty(members[0].swatch) : 0);
            if (score < L.accept) continue;
            valid.push({
                box: unionRect([
                    ...members.flatMap((m) => [m.label, m.swatch.box]),
                    ...glued,
                ]),
                entries: [...members.map((m) => m.label), ...glued],
                score,
            });
        }
        for (const legend of joinColumns(valid, unit)) {
            collect?.(complete(legend, rest, unit, edges));
            if (!best || legend.score > best.score) best = legend;
        }
    }
    return best && complete(best, rest, unit, edges);
}

/** Columns of entries side by side, level at the top, are one legend. */
function joinColumns(found: LegendResult[], unit: number): LegendResult[] {
    const joined: LegendResult[] = [];
    for (const next of [...found].sort((a, b) => a.box.x1 - b.box.x1)) {
        const left = joined.find(
            ({ box, entries }) =>
                entries.length > 1 &&
                next.entries.length > 1 &&
                Math.abs(box.y1 - next.box.y1) < 0.6 * unit &&
                Math.abs(box.y2 - next.box.y2) < P.legend.lineGap * unit &&
                next.box.x1 > box.x2 &&
                next.box.x1 - box.x2 < P.legend.rowGap * unit
        );
        if (!left) {
            joined.push({ ...next });
            continue;
        }
        left.box = unionRect([left.box, next.box]);
        left.entries = [...left.entries, ...next.entries];
        left.score += next.score;
    }
    return joined;
}

/**
 * Adds what the swatch test left out: entries whose sample is too faint, too
 * large (size legends) or touching its neighbour, wrapped lines, the title.
 */
function complete(
    legend: LegendResult,
    rest: Label[],
    unit: number,
    edges: Edges
): LegendResult {
    const L = P.legend;
    const entries = [...legend.entries];
    let box = legend.box;
    const add = (label: Label) => {
        entries.push(label);
        box = unionRect([box, label]);
    };
    const found = findFrame(box, unit, edges);
    // A frame hugs its entries. Space at the top or bottom is fine only when a
    // label of the legend (its title, a faint entry) fills it; otherwise the
    // "frame" is made of axis and panel lines.
    const holds = (y1: number, y2: number) =>
        y2 - y1 < P.legend.frameSlack * unit ||
        rest.some(
            (l) =>
                !l.marker &&
                l.cy > y1 &&
                l.cy < y2 &&
                l.cx > box.x1 - unit &&
                l.cx < box.x2 + unit
        );
    const frame =
        found &&
        box.x1 - found.x1 < P.legend.frameSlack * unit &&
        holds(found.y1, box.y1) &&
        holds(box.y2, found.y2)
            ? found
            : undefined;
    const line = median(entries.map((e) => e.line));
    /** Whether a label has neighbours on its line that are not in the legend. */
    const inOtherRow = (label: Label) =>
        rest.some(
            (o) =>
                o !== label &&
                !o.marker &&
                !entries.includes(o) &&
                Math.abs(o.cy - label.cy) < 0.4 * unit &&
                Math.max(o.x1, label.x1) - Math.min(o.x2, label.x2) < 12 * unit
        );
    for (let grown = true; grown; ) {
        grown = false;
        for (const label of rest) {
            if (entries.includes(label) || label.marker) continue;
            // A single letter is taller than wide without being upright text.
            const letter = label.kind === "upright" && label.h < 1.7 * unit;
            if (label.kind !== "level" && !letter) continue;
            const vGap =
                Math.max(label.y1, box.y1) - Math.min(label.y2, box.y2);
            const framed =
                frame &&
                label.cx > frame.x1 &&
                label.cx < frame.x2 &&
                label.cy > frame.y1 &&
                label.cy < frame.y2;
            const alike =
                Math.abs(label.line - line) < 0.3 * line &&
                vGap < L.lineGap * 0.7 * unit &&
                entries.some((e) => Math.abs(e.x1 - label.x1) < 0.35 * unit);
            if (!framed && (!alike || inOtherRow(label))) continue;
            add(label);
            grown = true;
        }
    }
    // The title: one line right above, over the entries, not a whole heading.
    const title = rest.find(
        (l) =>
            !entries.includes(l) &&
            l.kind === "level" &&
            !inOtherRow(l) &&
            l.y2 <= box.y1 + 0.3 * unit &&
            box.y1 - l.y2 < 1.2 * unit &&
            l.line < 1.5 * line &&
            l.x1 > box.x1 - unit &&
            l.x2 < box.x2 + 3 * unit &&
            box.y2 - box.y1 > 2 * unit
    );
    if (title) add(title);
    return { ...legend, entries, box: frame ? unionRect([box, frame]) : box };
}

/** A thin rectangle or tinted panel closely around the entries. */
function findFrame(box: Rect, unit: number, edges: Edges): Rect | undefined {
    const reach = P.legend.frameReach * unit;
    const seek = (from: number, step: number, on: (v: number) => number) => {
        for (let d = 1; d <= reach; d++)
            if (on(from + step * d) > 0.85) return from + step * d;
        return undefined;
    };
    const run = 1.5 * unit;
    const x1 = seek(box.x1, -1, (x) => edges.vertical(x, box.y1, box.y2, run));
    const x2 = seek(box.x2, 1, (x) => edges.vertical(x, box.y1, box.y2, run));
    if (x1 === undefined || x2 === undefined) return undefined;
    const y1 = seek(box.y1, -1, (y) => edges.horizontal(y, x1 + 3, x2 - 3, run));
    const y2 = seek(box.y2, 1, (y) => edges.horizontal(y, x1 + 3, x2 - 3, run));
    if (y1 === undefined || y2 === undefined) return undefined;
    return { x1, y1, x2, y2 };
}
