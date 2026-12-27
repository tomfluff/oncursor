/**
 * From the network's detections to the three boxes the app needs. Pure
 * geometry, so the same code runs in the worker and in the offline tests.
 */
import type { ChartBoxKind } from "../../data/uploaded-chart";
import type { Rect } from "../shared/raster";

/** The network's classes, in training order. */
export const REGIONS = [
    "x_tick_labels",
    "y_tick_labels",
    "legend",
    "plot_area",
    "x_title",
    "y_title",
    "chart_title",
    "top_tick_labels",
    "right_tick_labels",
    "colorbar",
] as const;
export type Region = (typeof REGIONS)[number];

const AXIS_REGIONS: readonly Region[] = [
    "x_tick_labels",
    "y_tick_labels",
    "top_tick_labels",
    "right_tick_labels",
];

/** One region found by the network, in image pixels. */
export interface Detection extends Rect {
    region: Region;
    score: number;
}

export interface DecodeOptions {
    /** Least score for a region to count; below it the chart has "none". */
    minScore: Record<ChartBoxKind, number>;
    /** Boxes of one region that overlap more than this are one box. */
    sameBox: number;
    /** Border added around each box, as a share of the image side. */
    pad: number;
}

export const DEFAULT_DECODE: DecodeOptions = {
    // Chosen on the development charts. Axes score low on real charts but are
    // almost never found where there are none, so they need little.
    minScore: { horizontalAxis: 0.1, verticalAxis: 0.1, legend: 0.35 },
    sameBox: 0.5,
    pad: 0.005,
};

type Axis = "x" | "y";
const length = (r: Rect, d: Axis) =>
    d === "x" ? r.x2 - r.x1 : r.y2 - r.y1;
const middle = (r: Rect, d: Axis) =>
    d === "x" ? (r.x1 + r.x2) / 2 : (r.y1 + r.y2) / 2;
const overlap = (a: Rect, b: Rect, d: Axis) =>
    d === "x"
        ? Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1))
        : Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
const area = (r: Rect) => length(r, "x") * length(r, "y");

export function iou(a: Rect, b: Rect): number {
    const shared = overlap(a, b, "x") * overlap(a, b, "y");
    return shared / (area(a) + area(b) - shared || 1);
}

const union = (a: Rect, b: Rect): Rect => ({
    x1: Math.min(a.x1, b.x1),
    y1: Math.min(a.y1, b.y1),
    x2: Math.max(a.x2, b.x2),
    y2: Math.max(a.y2, b.y2),
});

/** Keeps the best of each group of overlapping boxes, best first. */
function distinct(found: Detection[], sameBox: number): Detection[] {
    const kept: Detection[] = [];
    for (const d of [...found].sort((a, b) => b.score - a.score))
        if (!kept.some((k) => iou(k, d) > sameBox)) kept.push(d);
    return kept;
}

/**
 * The tick labels of one axis direction. The side is decided by position: a
 * strip on the near side of the plot (below it, or left of it) wins over one
 * on the far side, which serves only when it is alone.
 */
function pickAxis(
    detections: Detection[],
    regions: [near: Region, far: Region],
    along: Axis,
    minScore: number,
    sameBox: number
): Detection | undefined {
    const across: Axis = along === "x" ? "y" : "x";
    const plot = distinct(
        detections.filter((d) => d.region === "plot_area" && d.score >= 0.3),
        sameBox
    )[0];
    const strips = distinct(
        detections.filter(
            (d) => regions.includes(d.region) && d.score >= minScore
        ),
        sameBox
    );
    const isNear = (d: Detection) => {
        if (!plot) return d.region === regions[0];
        const offset = middle(d, across) - middle(plot, across);
        return along === "x" ? offset > 0 : offset < 0;
    };
    const near = strips.filter(isNear);
    const best = (near.length ? near : strips)[0];
    if (!best) return undefined;
    // One row of labels may come back in pieces, such as one per small panel.
    let box: Rect = best;
    for (const other of strips) {
        const thinner = Math.min(length(box, across), length(other, across));
        if (overlap(box, other, across) > 0.6 * thinner)
            box = union(box, other);
    }
    return { ...best, ...box };
}

export interface Regions {
    boxes: Partial<Record<ChartBoxKind, Detection>>;
    titles: Partial<Record<"horizontalAxis" | "verticalAxis", Detection>>;
}

export function pickRegions(
    detections: Detection[],
    options: DecodeOptions = DEFAULT_DECODE
): Regions {
    const { minScore, sameBox } = options;
    // A column of icons can look a little like tick labels and a lot like a
    // legend. A strip that scores higher as another kind of region is no axis.
    const strips = detections.filter(
        (d) =>
            !AXIS_REGIONS.includes(d.region) ||
            !detections.some(
                (o) =>
                    !AXIS_REGIONS.includes(o.region) &&
                    o.score > d.score &&
                    iou(o, d) > sameBox
            )
    );
    const best = (region: Region, least: number) =>
        distinct(
            detections.filter((d) => d.region === region && d.score >= least),
            sameBox
        )[0];
    const boxes: Regions["boxes"] = {
        horizontalAxis: pickAxis(
            strips,
            ["x_tick_labels", "top_tick_labels"],
            "x",
            minScore.horizontalAxis,
            sameBox
        ),
        verticalAxis: pickAxis(
            strips,
            ["y_tick_labels", "right_tick_labels"],
            "y",
            minScore.verticalAxis,
            sameBox
        ),
        // A colour bar explains colours too, so it serves when alone.
        legend:
            best("legend", minScore.legend) ??
            best("colorbar", minScore.legend),
    };
    return {
        boxes,
        titles: {
            horizontalAxis: boxes.horizontalAxis && best("x_title", 0.4),
            verticalAxis: boxes.verticalAxis && best("y_title", 0.4),
        },
    };
}

/**
 * Moves a strip's long edges onto the words it holds. The network knows
 * roughly where a strip is, a text detector knows exactly where text ends.
 * Only the thickness changes, and only a little: when the words disagree with
 * the network by much, one of them is wrong and the network's box stays.
 */
export function snapStrip(strip: Rect, along: Axis, words: Rect[]): Rect {
    const across: Axis = along === "x" ? "y" : "x";
    const inside = words.filter(
        (w) =>
            overlap(w, strip, along) > 0.5 * length(w, along) &&
            overlap(w, strip, across) > 0.6 * length(w, across)
    );
    if (inside.length < 2) return strip;
    const words1 = inside.reduce<Rect>(union, inside[0]);
    const thick = length(strip, across);
    const snapped = length(words1, across);
    if (snapped < 0.5 * thick || snapped > 1.6 * thick) return strip;
    return along === "x"
        ? { ...strip, y1: words1.y1, y2: words1.y2 }
        : { ...strip, x1: words1.x1, x2: words1.x2 };
}

/** Adds the border and turns pixels into shares of the image. */
export function normalize(
    box: Rect,
    size: { width: number; height: number },
    pad: number
): Rect {
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return {
        x1: clamp(box.x1 / size.width - pad),
        y1: clamp(box.y1 / size.height - pad),
        x2: clamp(box.x2 / size.width + pad),
        y2: clamp(box.y2 / size.height + pad),
    };
}
