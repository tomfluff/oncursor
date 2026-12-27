/** The legend: the labels the detector found, plus the swatches beside them. */
import type { Raster, Rect } from "../shared/raster";
import { mean, middleOf, unionOf, type Word } from "./group";

export interface LegendOptions {
    /** Least score for a word to count. */
    minScore: number;
    /** Labels closer than this belong to one legend, in label heights. */
    reachX: number;
    reachY: number;
    /** Least score of the best label for the group to be a legend at all. */
    minBest: number;
    /** The same for a "legend" of a single label, which is often a caption. */
    minSingle: number;
    /** Room always kept left of the labels: faint swatches are easy to miss. */
    minSwatch: number;
    /** How far left of a label its swatch may start, in label heights. */
    maxSwatch: number;
    /** Widest blank stretch inside a swatch or between it and its label. */
    maxGap: number;
}

export const DEFAULT_LEGEND: LegendOptions = {
    minScore: 0.3,
    reachX: 12,
    reachY: 2.5,
    minBest: 0.5,
    minSingle: 0.9,
    minSwatch: 2.2,
    maxSwatch: 6,
    maxGap: 1.2,
};

const gapBetween = (a1: number, a2: number, b1: number, b2: number) =>
    Math.max(0, a1 - b2, b1 - a2);

const isNear = (a: Rect, b: Rect, size: number, o: LegendOptions) =>
    gapBetween(a.x1, a.x2, b.x1, b.x2) <= o.reachX * size &&
    gapBetween(a.y1, a.y2, b.y1, b.y2) <= o.reachY * size;

/** The set of labels that lie near each other and together score highest. */
function mainGroup(
    labels: Word[],
    size: number,
    o: LegendOptions
): Word[] {
    const left = new Set(labels);
    let best: Word[] = [];
    let bestScore = 0;
    for (const seed of labels) {
        if (!left.delete(seed)) continue;
        const group = [seed];
        // The group grows while it is walked, so neighbours of neighbours join.
        for (const a of group) {
            for (const b of left) {
                if (isNear(a, b, size, o) && left.delete(b)) group.push(b);
            }
        }
        const score = group.reduce((sum, w) => sum + w.score, 0);
        if (score > bestScore) {
            best = group;
            bestScore = score;
        }
    }
    const strongest = Math.max(0, ...best.map((w) => w.score));
    const needed = best.length > 1 ? o.minBest : o.minSingle;
    return strongest >= needed ? best : [];
}

/**
 * Where the swatch of a legend label starts: walks left from the label over
 * the marker or line sample until a wide blank stretch, another word or the
 * limit. Returns the label's own edge when there is nothing there.
 */
function swatchStart(
    image: Raster,
    label: Rect,
    others: Rect[],
    size: number,
    o: LegendOptions
): number {
    const { data, width, height } = image;
    const y1 = Math.max(0, Math.floor(label.y1));
    const y2 = Math.min(height, Math.ceil(label.y2));
    const from = Math.min(width, Math.floor(label.x1)) - 1;
    let limit = Math.max(0, label.x1 - o.maxSwatch * size);
    for (const r of others) {
        if (r.x2 <= label.x1 + 1 && r.y1 < y2 && r.y2 > y1)
            limit = Math.max(limit, r.x2);
    }
    let start = label.x1;
    let last = label.x1;
    // The background is the colour right above and below the swatch.
    for (let x = from; x >= limit; x--) {
        const top = (Math.max(0, y1 - 1) * width + x) * 4;
        let ink = false;
        for (let y = y1; y < y2 && !ink; y++) {
            const p = (y * width + x) * 4;
            ink =
                Math.abs(data[p] - data[top]) +
                    Math.abs(data[p + 1] - data[top + 1]) +
                    Math.abs(data[p + 2] - data[top + 2]) >
                60;
        }
        if (ink) {
            start = x;
            last = x;
        } else if (last - x > o.maxGap * size) break;
    }
    return start;
}

export interface LegendGroup {
    box: Rect;
    labels: Word[];
    score: number;
}

export function findLegend(
    found: Word[],
    image: Raster,
    options: Partial<LegendOptions> = {}
): LegendGroup | undefined {
    const o = { ...DEFAULT_LEGEND, ...options };
    const words = found.filter((w) => w.score >= o.minScore);
    const candidates = words.filter((w) => w.kind === "legend_label");
    if (!candidates.length) return undefined;
    const size = middleOf(candidates.map((w) => w.y2 - w.y1));
    const labels = mainGroup(candidates, size, o);
    if (!labels.length) return undefined;
    // The legend's own title belongs to it, for example "Species".
    const titles = words.filter(
        (w) =>
            w.kind === "legend_title" &&
            labels.some((label) => isNear(label, w, size, o))
    );
    const box = unionOf([...labels, ...titles]);
    const starts = labels.map((label) =>
        swatchStart(image, label, words.filter((w) => w !== label), size, o)
    );
    box.x1 = Math.max(0, Math.min(box.x1 - o.minSwatch * size, ...starts));
    return { box, labels, score: mean(labels.map((w) => w.score)) };
}
