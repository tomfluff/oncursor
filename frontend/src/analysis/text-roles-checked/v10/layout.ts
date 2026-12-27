import type { Raster, Rect } from "../../shared/raster";
import type { TextBox } from "../../shared/textDetector";
import { absorbWrappedLines, findAxes, type Strip } from "./axes";
import { Edges, isPolar, pageColors } from "./evidence";
import {
    median,
    prepareLabels,
    unionRect,
    type Label,
    type RGB,
} from "./labels";
import { cutLines } from "./cutLines";
import { P } from "./params";
import {
    findSpecialLegend,
    growStack,
    type SpecialLegend,
} from "./specialLegends";
import { findColoredNames, findColoredText, findLineEnds } from "./textLegends";
import { findTitle } from "./titles";
import {
    findLegend,
    findSwatches,
    type LegendResult,
    type Swatches,
} from "./legend";

export interface Layout {
    horizontalAxis?: Rect;
    verticalAxis?: Rect;
    legend?: Rect;
    unit: number;
    labels: Label[];
    row: Label[];
    column: Label[];
    entries: Label[];
    /** Lines of the axis titles, in reading order. */
    titles: { horizontalAxis: Label[]; verticalAxis: Label[] };
    /** 0..1 for each part that was found. */
    confidence: Partial<
        Record<"horizontalAxis" | "verticalAxis" | "legend", number>
    >;
    /** Why parts were accepted or refused; for the debug overlays. */
    notes: string[];
    /** What the decisions were based on, for features.ts. */
    basis: {
        edges: Edges;
        page: RGB[];
        swatches: Swatches;
        rows: Strip[];
        columns: Strip[];
        polar: boolean;
    };
}

/** From text boxes and pixels to the chart's parts. No model runs here. */
export function findLayout(image: Raster, boxes: TextBox[]): Layout {
    const labels = prepareLabels(image, cutLines(image, boxes));
    const unit = median(labels.map((l) => l.line)) || 10;
    const notes: string[] = [];
    const edges = new Edges(image);
    const page = pageColors(image);
    const swatches = findSwatches(image, labels, unit);
    // A clear legend is taken out first, or its column of names could pass for
    // an axis, and its bottom row for the x labels.
    const special = findSpecialLegend(image, labels, unit);
    const early =
        (special && joinNeighbour(special, labels, swatches, unit, edges, page, image.width)) ??
        findLegend(labels, swatches, unit, edges, page, image.width, true) ??
        findColoredText(image, labels, unit);
    const claimed = new Set(early?.entries);
    const others = labels.filter((l) => !l.marker && !claimed.has(l));
    const polar = isPolar(others, unit);
    if (polar) notes.push("polar");
    const axes = findAxes({
        image,
        edges,
        labels: others,
        polar,
        unit,
        page,
        withSwatch: new Set(swatches.left.keys()),
    });
    const column = axes.column;
    const row =
        axes.row &&
        absorbWrappedLines(axes.row, labels, column?.members ?? [], unit);
    const describe = (name: string, strip?: Strip) =>
        strip &&
        notes.push(
            `${name} ${strip.score.toFixed(1)} ` +
                Object.entries(strip.parts)
                    .map(([k, v]) => `${k} ${v.toFixed(1)}`)
                    .join(" ")
        );
    /** A little air around the ink, never past the image. */
    const padded = (box: Rect | undefined, [inX, inY]: number[]) => {
        if (!box) return undefined;
        const x = Math.max(inX * unit, P.padShare * image.width);
        const y = Math.max(inY * unit, P.padShare * image.height);
        return {
            x1: Math.max(0, box.x1 - x),
            y1: Math.max(0, box.y1 - y),
            x2: Math.min(image.width, box.x2 + x),
            y2: Math.min(image.height, box.y2 + y),
        };
    };
    describe("row", row);
    describe("column", column);
    const used = new Set([...(row?.members ?? []), ...(column?.members ?? [])]);
    const rest = labels.filter((l) => !used.has(l));
    const legend =
        early ??
        findLineEnds(image, rest, row?.box, column?.box, unit) ??
        findLegend(rest, swatches, unit, edges, page, image.width) ??
        findColoredNames(rest, row?.box, unit);
    const free = rest.filter((l) => !legend?.entries.includes(l));
    const titleOf = (axis: "x" | "y", strip?: Strip, other?: Strip) =>
        strip ? findTitle(axis, strip.box, other?.box, free, unit) : [];
    const sure = (score: number | undefined, [half, slope]: number[]) =>
        score === undefined
            ? undefined
            : 1 / (1 + Math.exp(-slope * (score - half)));
    return {
        horizontalAxis: padded(row?.box, P.padStrip),
        verticalAxis: padded(column?.box, P.padStrip),
        legend: padded(legend?.box, P.padLegend),
        unit,
        labels,
        row: row?.members ?? [],
        column: column?.members ?? [],
        entries: legend?.entries ?? [],
        titles: {
            horizontalAxis: titleOf("x", row, column),
            verticalAxis: titleOf("y", column, row),
        },
        confidence: {
            horizontalAxis: sure(row?.score, P.confidence.axis),
            verticalAxis: sure(column?.score, P.confidence.axis),
            legend: sure(legend?.score, P.confidence.legend),
        },
        notes,
        basis: {
            edges,
            page,
            swatches,
            rows: axes.rows,
            columns: axes.columns,
            polar,
        },
    };
}

/** Seaborn and Plotly stack a size legend and a colour legend in one block. */
function joinNeighbour(
    special: SpecialLegend,
    labels: Label[],
    swatches: Swatches,
    unit: number,
    edges: Edges,
    page: RGB[],
    imageWidth: number
): LegendResult {
    const others = labels.filter((l) => !special.entries.includes(l));
    const more = findLegend(
        others,
        swatches,
        unit,
        edges,
        page,
        imageWidth,
        true
    );
    const grown = special.stacks ? growStack(special, labels, unit) : special;
    if (!more) return grown;
    const [a, b] = [grown.box, more.box];
    const gap = Math.max(a.y1, b.y1) - Math.min(a.y2, b.y2);
    const shared = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1);
    if (gap > 4 * unit || shared < 0.4 * Math.min(a.x2 - a.x1, b.x2 - b.x1))
        return grown;
    return {
        box: unionRect([a, b]),
        entries: [...new Set([...grown.entries, ...more.entries])],
        score: grown.score + more.score,
    };
}
