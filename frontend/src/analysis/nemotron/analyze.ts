/** The detected words as the result the app and the evaluation use. */
import type { Raster, Rect } from "../shared/raster";
import type { ChartAnalysisResult, DetectedElement } from "../types";
import { findAxes, type AxisGroup, type Word, type WordClass } from "./group";
import { findLegend } from "./legend";

/** Border added around each box, as a share of the image side. */
const PAD = 0.005;

const ROLES: Record<WordClass, DetectedElement["role"]> = {
    chart_title: "chartTitle",
    x_title: "xAxisTitle",
    y_title: "yAxisTitle",
    xlabel: "text",
    ylabel: "text",
    other: "text",
    legend_label: "text",
    legend_title: "text",
    mark_label: "text",
    value_label: "text",
};

function normalize(r: Rect, image: Raster, pad = 0) {
    return {
        x1: Math.max(0, r.x1 / image.width - pad),
        y1: Math.max(0, r.y1 / image.height - pad),
        x2: Math.min(1, r.x2 / image.width + pad),
        y2: Math.min(1, r.y2 / image.height + pad),
    };
}

export interface Layout {
    result: ChartAnalysisResult;
    horizontalAxis?: AxisGroup;
    verticalAxis?: AxisGroup;
}

export function layoutOf(words: Word[], image: Raster): Layout {
    const { horizontalAxis, verticalAxis } = findAxes(words, image);
    const legend = findLegend(words, image);
    const parts = { horizontalAxis, verticalAxis, legend };
    const roles = new Map<Word, DetectedElement["role"]>();
    horizontalAxis?.labels.forEach((w) => roles.set(w, "xTickLabel"));
    verticalAxis?.labels.forEach((w) => roles.set(w, "yTickLabel"));
    legend?.labels.forEach((w) => roles.set(w, "legendItem"));

    const result: ChartAnalysisResult = {
        boxes: {},
        confidence: {},
        elements: words
            .filter((w) => w.score >= 0.25)
            .map((w) => ({
                role: roles.get(w) ?? ROLES[w.kind],
                bbox: normalize(w, image),
                score: w.score,
            })),
    };
    for (const kind of ["horizontalAxis", "verticalAxis", "legend"] as const) {
        const part = parts[kind];
        if (!part) continue;
        result.boxes[kind] = normalize(part.box, image, PAD);
        result.confidence = { ...result.confidence, [kind]: part.score };
    }
    return { result, horizontalAxis, verticalAxis };
}
