import type { Raster, Rect } from "../shared/raster";
import type { TextBox } from "../shared/textDetector";
import { cutLines } from "./v9/cutLines";
import { Edges, isPolar, pageColors } from "./v9/evidence";
import {
    colorDistance,
    median,
    prepareLabels,
    type Label,
    type RGB,
} from "./v9/labels";
import {
    findSwatches,
    type Side,
    type Swatch,
    type Swatches,
} from "./v9/legend";
import { findSpecialLegend } from "./v9/specialLegends";

/**
 * What the role model sees of a chart: numbers about each text box, never the
 * pixels. Training runs this same file in Node, so a change here means that
 * the features must be extracted and the model trained again.
 *
 * Lengths are in units of the median text height, positions are shares of the
 * image, and colours count only as differences.
 */
export interface ChartFeatures {
    labels: Label[];
    unit: number;
    swatches: Swatches;
    /** A colour bar or size legend, which has no sample beside each label. */
    special?: { box: Rect; entries: Label[] };
    /** Row by row: labels.length x FEATURES.length. */
    values: Float32Array;
    /** Row by row: labels.length x GEOMETRY.length; for the pairwise terms. */
    geometry: Float32Array;
}

const SWATCH = [
    "present",
    "gap",
    "w",
    "h",
    "fill",
    "clean",
    "doubtful",
    "tint",
    "unlike",
];

export const FEATURES = [
    ...["cx", "cy", "x1", "x2", "y1", "y2"],
    ...["w", "h", "line", "level", "upright", "slanted", "rising"],
    ...["marker", "score", "offPage", "contrast", "inkTint", "groundTint"],
    ...SWATCH.map((name) => `left.${name}`),
    ...SWATCH.map((name) => `right.${name}`),
    ...["ray.up", "ray.down", "ray.left", "ray.right"],
    ...["edge.up", "edge.down", "edge.left", "edge.right"],
    ...["same.cy", "same.y1", "same.x1", "same.x2", "same.cx"],
    ...["row.even", "row.span", "row.ink", "col.even", "col.span", "col.ink"],
    ...["share.above", "share.below", "share.left", "share.right"],
    ...["next.up", "next.down", "next.left", "next.right"],
    ...["all.count", "all.w", "all.h", "all.aspect", "all.polar"],
    ...["all.swatches", "special.entry", "special.any"],
];

export const GEOMETRY = [
    ...["x1", "y1", "x2", "y2", "ax", "ay", "line"],
    ...["r", "g", "b"],
    ...["swatch", "swatchX", "sr", "sg", "sb"],
];

const tint = (c: RGB) => (Math.max(...c) - Math.min(...c)) / 255;
const cap = (value: number, most: number) => Math.min(value, most) / most;

/** How far the first ink is from a label's side, in pixels. */
function ray(
    image: Raster,
    label: Label,
    dx: number,
    dy: number,
    unit: number,
    reach: number
): number {
    const { width, height, data } = image;
    const band = Math.max(1, Math.round(0.25 * unit));
    const b = label.background;
    const midX = dx ? 0 : (label.hang?.x ?? label.cx);
    for (let d = Math.ceil(0.15 * unit); d < reach; d++) {
        for (let k = -band; k <= band; k++) {
            const x = Math.round(
                dx ? (dx > 0 ? label.x2 : label.x1) + dx * d : midX + k
            );
            const y = Math.round(
                dy ? (dy > 0 ? label.y2 : label.y1) + dy * d : label.cy + k
            );
            if (x < 0 || y < 0 || x >= width || y >= height) return reach;
            const p = (y * width + x) * 4;
            if (
                Math.abs(data[p] - b[0]) > 14 ||
                Math.abs(data[p + 1] - b[1]) > 14 ||
                Math.abs(data[p + 2] - b[2]) > 14
            )
                return d;
        }
    }
    return reach;
}

/** The longest straight edge just beyond each side: axis line, frame, panel. */
function edgesAround(edges: Edges, label: Label, unit: number): number[] {
    const reach = 2.5 * unit;
    const half = 8 * unit;
    const run = 1.5 * unit;
    const x = label.hang?.x ?? label.cx;
    const strongest = (from: number, read: (v: number) => number) => {
        let most = 0;
        for (let v = from; v < from + reach; v++) most = Math.max(most, read(v));
        return most;
    };
    const level = (y: number) => edges.horizontal(y, x - half, x + half, run);
    const upright = (v: number) =>
        edges.vertical(v, label.cy - half, label.cy + half, run);
    return [
        strongest(label.y1 - reach, level),
        strongest(label.y2, level),
        strongest(label.x1 - reach, upright),
        strongest(label.x2, upright),
    ];
}

/** 1 for even gaps between positions, towards 0 for scattered ones. */
function evenness(positions: number[]): number {
    const sorted = [...positions].sort((a, b) => a - b);
    const gaps = sorted
        .slice(1)
        .map((v, i) => v - sorted[i])
        .filter((gap) => gap > 1);
    if (gaps.length < 2) return gaps.length / 2;
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const variance =
        gaps.reduce((a, gap) => a + (gap - mean) ** 2, 0) / gaps.length;
    return 1 / (1 + Math.sqrt(variance) / mean);
}

const spread = (values: number[]) =>
    values.length ? Math.max(...values) - Math.min(...values) : 0;

export function describeChart(image: Raster, boxes: TextBox[]): ChartFeatures {
    const labels = prepareLabels(image, cutLines(image, boxes));
    const unit = median(labels.map((l) => l.line)) || 10;
    const { width, height } = image;
    const page = pageColors(image);
    const edges = new Edges(image);
    const swatches = findSwatches(image, labels, unit);
    const special = findSpecialLegend(image, labels, unit);
    const polar = isPolar(labels, unit) ? 1 : 0;
    const near = 0.5 * unit;
    const reach = 8 * unit;
    const count = labels.length;

    const describeSwatch = (label: Label, side: Side): number[] => {
        const swatch = swatches[side].get(label);
        if (!swatch) return SWATCH.map(() => 0);
        const { box, color, gap, fill, clean, doubtful } = swatch;
        let unlike = 255;
        for (const other of swatches[side].values())
            if (other !== swatch)
                unlike = Math.min(unlike, colorDistance(other.color, color));
        return [
            1,
            gap / unit,
            (box.x2 - box.x1) / unit,
            (box.y2 - box.y1) / unit,
            fill,
            clean ? 1 : 0,
            doubtful ? 1 : 0,
            tint(color),
            unlike / 255,
        ];
    };

    const values = labels.flatMap((l) => {
        const agree = (at: (o: Label) => number) =>
            labels.filter((o) => Math.abs(at(o) - at(l)) <= near);
        const sameMiddle = agree((o) => o.cy);
        const sameTop = agree((o) => o.y1);
        const lefts = agree((o) => o.x1);
        const rights = agree((o) => o.x2);
        const centers = agree((o) => o.cx);
        const larger = (a: Label[], b: Label[]) => (b.length > a.length ? b : a);
        const row = larger(sameMiddle, sameTop);
        const column = larger(larger(rights, lefts), centers);
        const alikeInk = (group: Label[]) =>
            group.filter((o) => colorDistance(o.ink, l.ink) < 70).length /
            group.length;
        const share = (test: (o: Label) => boolean) =>
            labels.filter(test).length / count;
        /** Gap to the nearest label straight that way. */
        const next = (gapTo: (o: Label) => number, sideways: boolean) => {
            let least = 12 * unit;
            for (const o of labels) {
                if (o === l) continue;
                const overlaps = sideways
                    ? Math.min(o.y2, l.y2) > Math.max(o.y1, l.y1)
                    : Math.min(o.x2, l.x2) > Math.max(o.x1, l.x1);
                const gap = gapTo(o);
                if (overlaps && gap > -0.3 * unit) least = Math.min(least, gap);
            }
            return Math.max(0, least) / (12 * unit);
        };
        return [
            l.cx / width,
            l.cy / height,
            l.x1 / width,
            l.x2 / width,
            l.y1 / height,
            l.y2 / height,
            Math.log(Math.max(0.1, l.w / unit)),
            Math.log(Math.max(0.1, l.h / unit)),
            l.line / unit,
            l.kind === "level" ? 1 : 0,
            l.kind === "upright" ? 1 : 0,
            l.kind === "slanted" ? 1 : 0,
            l.hang ? (l.hang.x > l.cx ? 1 : -1) : 0,
            l.marker ? 1 : 0,
            l.source.score,
            Math.min(...page.map((c) => colorDistance(c, l.background))) / 255,
            colorDistance(l.ink, l.background) / 255,
            tint(l.ink),
            tint(l.background),
            ...describeSwatch(l, "left"),
            ...describeSwatch(l, "right"),
            ray(image, l, 0, -1, unit, reach) / reach,
            ray(image, l, 0, 1, unit, reach) / reach,
            ray(image, l, -1, 0, unit, reach) / reach,
            ray(image, l, 1, 0, unit, reach) / reach,
            ...edgesAround(edges, l, unit),
            ...[sameMiddle, sameTop, lefts, rights, centers].map((group) =>
                cap(group.length, 12)
            ),
            evenness(row.map((o) => o.hang?.x ?? o.cx)),
            spread(row.map((o) => o.cx)) / width,
            alikeInk(row),
            evenness(column.map((o) => o.cy)),
            spread(column.map((o) => o.cy)) / height,
            alikeInk(column),
            share((o) => o.cy < l.y1),
            share((o) => o.cy > l.y2),
            share((o) => o.cx < l.x1),
            share((o) => o.cx > l.x2),
            next((o) => l.y1 - o.y2, false),
            next((o) => o.y1 - l.y2, false),
            next((o) => l.x1 - o.x2, true),
            next((o) => o.x1 - l.x2, true),
            cap(count, 128),
            width / unit / 100,
            height / unit / 100,
            Math.log(width / height),
            polar,
            swatches.left.size / count,
            special?.entries.includes(l) ? 1 : 0,
            special ? 1 : 0,
        ];
    });

    const geometry = labels.flatMap((l) => {
        const swatch: Swatch | undefined =
            swatches.left.get(l) ?? swatches.right.get(l);
        return [
            ...[l.x1, l.y1, l.x2, l.y2].map((v) => v / unit),
            (l.hang?.x ?? l.cx) / unit,
            (l.hang?.y ?? l.cy) / unit,
            l.line / unit,
            ...l.ink.map((v) => v / 255),
            swatch ? 1 : 0,
            (swatch?.box.x1 ?? 0) / unit,
            ...(swatch?.color ?? [0, 0, 0]).map((v) => v / 255),
        ];
    });
    return {
        labels,
        unit,
        swatches,
        special,
        values: Float32Array.from(values),
        geometry: Float32Array.from(geometry),
    };
}

/** A label together with the colour sample beside it. */
export function withSwatch(label: Label, swatches: Swatches): Rect[] {
    const swatch = swatches.left.get(label) ?? swatches.right.get(label);
    return swatch ? [label, swatch.box] : [label];
}
