import type { Raster, Rect } from "../shared/raster";
import type { TextBox } from "../shared/textDetector";
import type { Strip } from "./axes";
import type { Label, RGB } from "./labels";
import { findLayout, type Layout } from "./layout";
import { findLegend, type LegendResult, type Swatch } from "./legend";
import { findSpecialLegend } from "./specialLegends";
import { findColoredNames, findColoredText, findLineEnds } from "./textLegends";

/*
 * What this method knows about a chart before it decides, for methods that
 * learn from text boxes or combine several analyzers. Plain JSON, so it can
 * cross from the worker and be stored. Nothing here changes the method itself.
 * All boxes are normalized 0..1; lengths marked "units" are divided by `unit`.
 */

export interface SwatchFeatures {
    box: Rect;
    color: RGB;
    /** Distance to the text, in units. */
    gap: number;
    /** Share of its box that is ink: 1 for a solid patch, low for a line. */
    fill: number;
    /** An unbroken stroke or block. */
    clean: boolean;
    /** The detector boxed it as text, so it may be a character after all. */
    doubtful: boolean;
}

export type LabelRole = "xTick" | "yTick" | "legendItem" | "xTitle" | "yTitle";

export interface LabelFeatures {
    box: Rect;
    /** Height of the text line whatever its direction, in units. */
    lineHeight: number;
    kind: "level" | "upright" | "slanted";
    /** For slanted text: the end nearest the axis when hanging below it. */
    hang?: { x: number; y: number };
    ink: RGB;
    background: RGB;
    /** Stands on a colour that is not one of the page's. */
    onCell: boolean;
    /** A dot, square or stack of samples that the detector took for text. */
    marker: boolean;
    /** The colour sample beside the text, if there is one. */
    swatch: { left?: SwatchFeatures; right?: SwatchFeatures };
    detectorScore: number;
    /** Only when the text was read. */
    text?: string;
    textScore?: number;
    numeric?: boolean;
    /** What the rules decided. */
    role?: LabelRole;
}

export interface StripFeatures {
    /** Indices into `labels`. */
    members: number[];
    box: Rect;
    /** At least `threshold` is needed to be an axis. */
    score: number;
    /** The cues that add up to the score. */
    parts: Record<string, number>;
    /** Below or left of the plot, not above or right of it. */
    usual: boolean;
    chosen: boolean;
}

export interface LegendFeatures {
    members: number[];
    box: Rect;
    /** Comparable only between candidates of one kind. */
    score: number;
    kind:
        | "swatches"
        | "barOrSizes"
        | "colouredWords"
        | "lineEnds"
        | "names"
        | "joined";
    chosen: boolean;
}

export interface LayoutFeatures {
    width: number;
    height: number;
    /** Median text height, in pixels of `width` x `height`. */
    unit: number;
    page: RGB[];
    /** Most labels stand around a circle. */
    polar: boolean;
    labels: LabelFeatures[];
    rows: StripFeatures[];
    columns: StripFeatures[];
    legends: LegendFeatures[];
    /** The rules' own answer, as the app gets it. */
    boxes: Partial<Record<"horizontalAxis" | "verticalAxis" | "legend", Rect>>;
}

const NUMBER =
    /^[(<>~≈]?[-+−–]?[$€£¥]?[-+−–]?\d[\d.,\s]*(e[-+]?\d+|[%‰°]|[kKmMbB]n?|)[)*]?$/;

/** Whether a tick or value reads as a number, with its sign, unit or suffix. */
export const isNumeric = (text: string): boolean => NUMBER.test(text.trim());

/** Runs the method on a chart's text boxes and reports all it has found. */
export function layoutFeatures(image: Raster, boxes: TextBox[]) {
    const layout = findLayout(image, boxes);
    return { layout, features: describe(image, layout) };
}

/**
 * Describes a finished layout. Call it again after reading the text of
 * `layout.labels[i].source` to have `text` and `numeric` filled in.
 */
export function describe(image: Raster, layout: Layout): LayoutFeatures {
    const { width, height } = image;
    const { labels, unit, basis } = layout;
    const { edges, page, swatches } = basis;
    const normal = (r: Rect): Rect => ({
        x1: r.x1 / width,
        y1: r.y1 / height,
        x2: r.x2 / width,
        y2: r.y2 / height,
    });
    const indices = (members: Label[]) => members.map((m) => labels.indexOf(m));
    const far = (a: RGB, b: RGB) =>
        Math.max(...a.map((v, k) => Math.abs(v - b[k])));

    const roles = new Map<Label, LabelRole>();
    const mark = (members: Label[], role: LabelRole) =>
        members.forEach((m) => roles.set(m, role));
    mark(layout.row, "xTick");
    mark(layout.column, "yTick");
    mark(layout.entries, "legendItem");
    mark(layout.titles.horizontalAxis, "xTitle");
    mark(layout.titles.verticalAxis, "yTitle");

    const sample = (s: Swatch | undefined): SwatchFeatures | undefined =>
        s && {
            box: normal(s.box),
            color: s.color,
            gap: s.gap / unit,
            fill: s.fill,
            clean: s.clean,
            doubtful: s.doubtful,
        };
    /** Shared members as a share of all: 1 when two groups are the same. */
    const likeness = (a: Label[], b: Label[]) => {
        const shared = a.filter((l) => b.includes(l)).length;
        return shared / (a.length + b.length - shared || 1);
    };
    // The final strip may have gained wrapped lines or lost a corner label, so
    // the candidate it came from is the most similar one.
    const describeStrips = (strips: Strip[], final: Label[]) => {
        const alike = strips.map((s) => likeness(s.members, final));
        const source = final.length ? alike.indexOf(Math.max(...alike)) : -1;
        return strips.map(
            (s, i): StripFeatures => ({
                members: indices(s.members),
                box: normal(s.box),
                score: s.score,
                parts: s.parts,
                usual: s.usual,
                chosen: i === source,
            })
        );
    };

    const legends: LegendFeatures[] = [];
    const seen = new Set<string>();
    const add = (
        kind: LegendFeatures["kind"],
        found: LegendResult | undefined
    ) => {
        if (!found) return;
        const members = indices(found.entries).sort((a, b) => a - b);
        const key = `${kind} ${members.join()}`;
        if (seen.has(key)) return;
        seen.add(key);
        legends.push({
            members,
            box: normal(found.box),
            score: found.score,
            kind,
            chosen: likeness(found.entries, layout.entries) === 1,
        });
    };
    const taken = new Set([...layout.row, ...layout.column]);
    const rest = labels.filter((l) => !taken.has(l));
    const [row, column] = [layout.row, layout.column].map((members) =>
        members.length
            ? {
                  x1: Math.min(...members.map((m) => m.x1)),
                  y1: Math.min(...members.map((m) => m.y1)),
                  x2: Math.max(...members.map((m) => m.x2)),
                  y2: Math.max(...members.map((m) => m.y2)),
              }
            : undefined
    );
    add("barOrSizes", findSpecialLegend(image, labels, unit));
    for (const [among, strict] of [
        [labels, true],
        [rest, false],
    ] as const)
        findLegend(among, swatches, unit, edges, page, width, strict, (one) =>
            add("swatches", one)
        );
    add("colouredWords", findColoredText(image, labels, unit));
    add("lineEnds", findLineEnds(image, rest, row, column, unit));
    add("names", findColoredNames(rest, row, unit));
    // The final legend may join several of these, or have grown.
    if (layout.legend && !legends.some((l) => l.chosen))
        legends.push({
            members: indices(layout.entries).sort((a, b) => a - b),
            box: normal(layout.legend),
            score: Math.max(0, ...legends.map((l) => l.score)),
            kind: "joined",
            chosen: true,
        });

    const { horizontalAxis, verticalAxis, legend } = layout;
    return {
        width,
        height,
        unit,
        page,
        polar: basis.polar,
        labels: labels.map((label) => {
            const { text, textScore } = label.source;
            return {
                box: normal(label),
                lineHeight: label.line / unit,
                kind: label.kind,
                hang: label.hang && {
                    x: label.hang.x / width,
                    y: label.hang.y / height,
                },
                ink: label.ink,
                background: label.background,
                onCell: page.every((c) => far(c, label.background) > 24),
                marker: label.marker,
                swatch: {
                    left: sample(swatches.left.get(label)),
                    right: sample(swatches.right.get(label)),
                },
                detectorScore: label.source.score,
                text,
                textScore,
                numeric: text === undefined ? undefined : isNumeric(text),
                role: roles.get(label),
            };
        }),
        rows: describeStrips(basis.rows, layout.row),
        columns: describeStrips(basis.columns, layout.column),
        legends,
        boxes: {
            ...(horizontalAxis && { horizontalAxis: normal(horizontalAxis) }),
            ...(verticalAxis && { verticalAxis: normal(verticalAxis) }),
            ...(legend && { legend: normal(legend) }),
        },
    };
}
