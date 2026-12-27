/// <reference lib="webworker" />
import { createWasmSession } from "../shared/ortWasm";
import type { Raster, Rect } from "../shared/raster";
import {
    detectText,
    recogniseText,
    type ModelRunner,
} from "../shared/textDetector";
import { loadWords, mendSpacing } from "../shared/wordSpacing";
import type { ChartAnalysisResult, DetectedElement } from "../types";
import { describe, type LayoutFeatures } from "./features";
import type { Label } from "./labels";
import { findLayout } from "./layout";
import type {
    AnalyzeRequest,
    FeatureOptions,
    FeatureReply,
    WorkerReply,
} from "./messages";

declare const self: DedicatedWorkerGlobalScope;

const MODELS = `${import.meta.env.BASE_URL}models/ppocr/`;
type Report = (stage: string, ratio?: number) => void;

/** Runs `make` once and shares the result; a failure may be tried again. */
function once<T>(make: (report: Report) => Promise<T>) {
    let made: Promise<T> | undefined;
    return (report: Report) =>
        (made ??= make(report).catch((error) => {
            made = undefined;
            throw error;
        }));
}

const loadDetector = once((report) => {
    report("Downloading text finder", 0);
    return createWasmSession(`${MODELS}PP-OCRv6_tiny_det.onnx`, (n, total) =>
        report("Downloading text finder", n / total)
    );
});

const loadReader = once(
    async (report): Promise<{ model: ModelRunner; chars: string[] }> => {
        report("Downloading text reader", 0);
        // The small character list comes first: if it fails, no model has
        // been set up yet that would be left behind.
        const response = await fetch(`${MODELS}PP-OCRv6_tiny_rec.dict.json`);
        if (!response.ok) throw new Error("Could not download the characters");
        // Class 0 means "no character", and the last class is a space.
        const characters: string[] = await response.json();
        if (!Array.isArray(characters)) {
            throw new Error("The character list is damaged");
        }
        const model = await createWasmSession(`${MODELS}PP-OCRv6_tiny_rec.onnx`, (n, total) =>
            report("Downloading text reader", n / total)
        );
        return { model, chars: ["", ...characters, " "] };
    }
);

const loadEnglish = once(() => loadWords(`${MODELS}words-en.txt`));

async function layOut(image: Raster, report: Report) {
    const detector = await loadDetector(report);
    report("Finding text");
    const boxes = await detectText(detector, image);
    report("Finding axes and legend");
    return findLayout(image, boxes);
}

async function extract(
    image: Raster,
    { text }: FeatureOptions,
    report: Report
): Promise<LayoutFeatures> {
    const layout = await layOut(image, report);
    if (text) {
        const { model, chars } = await loadReader(report);
        report("Reading text");
        const lines = layout.labels.filter((label) => !label.marker);
        await recogniseText(
            model,
            chars,
            image,
            lines.map((label) => label.source)
        );
    }
    return describe(image, layout);
}

async function analyze(
    image: Raster,
    report: Report
): Promise<ChartAnalysisResult> {
    const layout = await layOut(image, report);

    const titles = await readTitles(image, layout.titles, report);
    const normal = (r: Rect) => ({
        x1: r.x1 / image.width,
        y1: r.y1 / image.height,
        x2: r.x2 / image.width,
        y2: r.y2 / image.height,
    });
    const roles = new Map<Label, DetectedElement["role"]>();
    const mark = (labels: Label[], role: DetectedElement["role"]) =>
        labels.forEach((label) => roles.set(label, role));
    mark(layout.row, "xTickLabel");
    mark(layout.column, "yTickLabel");
    mark(layout.entries, "legendItem");
    mark(layout.titles.horizontalAxis, "xAxisTitle");
    mark(layout.titles.verticalAxis, "yAxisTitle");
    const kinds = ["horizontalAxis", "verticalAxis", "legend"] as const;
    return {
        boxes: Object.fromEntries(
            kinds.flatMap((kind) => {
                const box = layout[kind];
                return box ? [[kind, normal(box)]] : [];
            })
        ),
        axisTitles: titles,
        confidence: layout.confidence,
        elements: layout.labels
            .filter((label) => !label.marker)
            .map((label) => ({
                role: roles.get(label) ?? "text",
                bbox: normal(label),
                text: label.source.text || undefined,
                score: label.source.score,
            })),
    };
}

/** Least mean character probability for a title to be worth showing. */
const READABLE = 0.75;

/** Reads the axis titles, the only text the app can use. */
async function readTitles(
    image: Raster,
    titles: Record<"horizontalAxis" | "verticalAxis", Label[]>,
    report: Report
): Promise<ChartAnalysisResult["axisTitles"]> {
    const lines = [...titles.horizontalAxis, ...titles.verticalAxis];
    if (!lines.length) return {};
    try {
        const [{ model, chars }, words] = await Promise.all([
            loadReader(report),
            loadEnglish(report),
        ]);
        report("Reading axis names");
        await recogniseText(
            model,
            chars,
            image,
            lines.map((label) => label.source)
        );
        for (const { source } of lines)
            source.text = mendSpacing(source.text ?? "", words);
    } catch (error) {
        // The boxes matter most; names are a bonus the user can type instead.
        console.warn("Could not read the axis names", error);
        return {};
    }
    const read = (labels: Label[]) => {
        const sure = labels.every(
            ({ source }) => source.text && (source.textScore ?? 0) >= READABLE
        );
        if (!labels.length || !sure) return undefined;
        return labels.map(({ source }) => source.text).join(" ");
    };
    return {
        horizontalAxis: read(titles.horizontalAxis),
        verticalAxis: read(titles.verticalAxis),
    };
}

self.onmessage = async ({ data }: MessageEvent<AnalyzeRequest>) => {
    const { id, pixels, width, height, features } = data;
    const reply = (message: WorkerReply | FeatureReply) => self.postMessage(message);
    try {
        const image = { data: new Uint8ClampedArray(pixels), width, height };
        const report: Report = (stage, ratio) =>
            reply({ id, type: "progress", progress: { stage, ratio } });
        if (features) {
            const result = await extract(image, features, report);
            reply({ id, type: "features", result });
        } else {
            const result = await analyze(image, report);
            reply({ id, type: "result", result });
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        reply({ id, type: "error", message });
    }
};
