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
import type { Label } from "./v9/labels";
import { findTitle } from "./v9/titles";
import { decodeRoles, KINDS, ROLES, type Kind, type Role } from "./decode";
import { describeChart, FEATURES, GEOMETRY } from "./features";
import type { AnalyzeRequest, WorkerReply } from "./messages";

declare const self: DedicatedWorkerGlobalScope;

// The text models are the ones text-geometry uses, under the same address, so
// the browser keeps one copy for both methods.
const TEXT_MODELS = `${import.meta.env.BASE_URL}models/ppocr/`;
// Browsers keep a model by its address and never ask again, so a new model
// needs a new name. It must also match features.ts, which changes with it.
const ROLE_MODEL = `${import.meta.env.BASE_URL}models/text-roles/roles-full1.onnx`;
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
    return createWasmSession(`${TEXT_MODELS}PP-OCRv6_tiny_det.onnx`, (n, all) =>
        report("Downloading text finder", n / all)
    );
});

const loadRoles = once((report) => {
    report("Downloading layout model", 0);
    return createWasmSession(ROLE_MODEL, (n, all) =>
        report("Downloading layout model", n / all)
    );
});

const loadReader = once(
    async (report): Promise<{ model: ModelRunner; chars: string[] }> => {
        report("Downloading text reader", 0);
        // The small character list comes first: if it fails, no model has
        // been set up yet that would be left behind.
        const response = await fetch(`${TEXT_MODELS}PP-OCRv6_tiny_rec.dict.json`);
        if (!response.ok) throw new Error("Could not download the characters");
        // Class 0 means "no character", and the last class is a space.
        const characters: string[] = await response.json();
        if (!Array.isArray(characters)) {
            throw new Error("The character list is damaged");
        }
        const model = await createWasmSession(`${TEXT_MODELS}PP-OCRv6_tiny_rec.onnx`, (n, all) =>
            report("Downloading text reader", n / all)
        );
        return { model, chars: ["", ...characters, " "] };
    }
);

const loadEnglish = once(() => loadWords(`${TEXT_MODELS}words-en.txt`));

/** The model's answer: a role per label, and whether each part exists. */
async function askModel(
    { ort, run }: ModelRunner,
    chart: ReturnType<typeof describeChart>
) {
    const n = chart.labels.length;
    const tensor = (data: Float32Array, dims: number[]) =>
        new ort.Tensor("float32", data, dims);
    const out = await run({
        x: tensor(chart.values, [1, n, FEATURES.length]),
        g: tensor(chart.geometry, [1, n, GEOMETRY.length]),
    });
    return {
        roles: (await out.roles.getData()) as Float32Array,
        present: (await out.present.getData()) as Float32Array,
    };
}

const ELEMENT: Partial<Record<Role, DetectedElement["role"]>> = {
    legendEntry: "legendItem",
    colorBar: "legendItem",
    legendTitle: "legendItem",
    xTitle: "xAxisTitle",
    yTitle: "yAxisTitle",
    chartTitle: "chartTitle",
};

async function analyze(
    image: Raster,
    report: Report
): Promise<ChartAnalysisResult> {
    const detector = await loadDetector(report);
    const model = await loadRoles(report);
    report("Finding text");
    const boxes = await detectText(detector, image);
    if (!boxes.length) return { boxes: {} };
    report("Finding axes and legend");
    const chart = describeChart(image, boxes);
    const { labels, unit } = chart;
    const { roles, present } = await askModel(model, chart);
    const parts = decodeRoles(chart, roles, present, image.width, image.height);

    const likely = labels.map((_, i): Role => {
        const own = roles.subarray(i * ROLES.length, (i + 1) * ROLES.length);
        return ROLES[own.indexOf(Math.max(...own))];
    });
    const used = new Set(KINDS.flatMap((kind) => parts[kind]?.members ?? []));
    const free = labels.filter((_, i) => !used.has(i));
    const titleOf = (axis: "x" | "y", kind: Kind, other: Kind): Label[] => {
        const box = parts[kind]?.box;
        if (!box) return [];
        const marked = free.filter(
            (l) => likely[labels.indexOf(l)] === `${axis}Title`
        );
        // The model names the titles; geometry picks the one beside the strip.
        return findTitle(axis, box, parts[other]?.box, marked, unit);
    };
    const titles = {
        horizontalAxis: titleOf("x", "horizontalAxis", "verticalAxis"),
        verticalAxis: titleOf("y", "verticalAxis", "horizontalAxis"),
    };
    const axisTitles = await readTitles(image, titles, report);

    const normal = (r: Rect) => ({
        x1: r.x1 / image.width,
        y1: r.y1 / image.height,
        x2: r.x2 / image.width,
        y2: r.y2 / image.height,
    });
    const roleOf = (i: number): DetectedElement["role"] => {
        if (parts.horizontalAxis?.members.includes(i)) return "xTickLabel";
        if (parts.verticalAxis?.members.includes(i)) return "yTickLabel";
        return ELEMENT[likely[i]] ?? "text";
    };
    const each = <T>(read: (kind: Kind) => T | undefined) =>
        Object.fromEntries(
            KINDS.flatMap((kind) => {
                const value = read(kind);
                return value === undefined ? [] : [[kind, value]];
            })
        );
    return {
        boxes: each((kind) => parts[kind] && normal(parts[kind].box)),
        axisTitles,
        confidence: each(
            (kind) =>
                parts[kind] &&
                parts[kind].confidence * present[KINDS.indexOf(kind)]
        ),
        elements: labels.flatMap((label, i) =>
            label.marker
                ? []
                : [
                      {
                          role: roleOf(i),
                          bbox: normal(label),
                          text: label.source.text || undefined,
                          score: label.source.score,
                      },
                  ]
        ),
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
        const sources = lines.map((label) => label.source);
        await recogniseText(model, chars, image, sources);
        for (const source of sources)
            source.text = mendSpacing(source.text ?? "", words);
    } catch (error) {
        // The boxes matter most; names are a bonus the user can type instead.
        console.warn("Could not read the axis names", error);
        return {};
    }
    const read = (lines: Label[]) => {
        const sure = lines.every(
            ({ source }) => source.text && (source.textScore ?? 0) >= READABLE
        );
        if (!lines.length || !sure) return undefined;
        return lines.map(({ source }) => source.text).join(" ");
    };
    return {
        horizontalAxis: read(titles.horizontalAxis),
        verticalAxis: read(titles.verticalAxis),
    };
}

self.onmessage = async ({ data }: MessageEvent<AnalyzeRequest>) => {
    const { id, pixels, width, height } = data;
    const reply = (message: WorkerReply) => self.postMessage(message);
    try {
        const image = { data: new Uint8ClampedArray(pixels), width, height };
        const result = await analyze(image, (stage, ratio) =>
            reply({ id, type: "progress", progress: { stage, ratio } })
        );
        reply({ id, type: "result", result });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        reply({ id, type: "error", message });
    }
};
