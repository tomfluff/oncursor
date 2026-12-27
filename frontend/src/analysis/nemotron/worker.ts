/// <reference lib="webworker" />
import type { Raster } from "../shared/raster";
import {
    recogniseText,
    type ModelRunner,
    type TextBox,
} from "../shared/textDetector";
import type { WorkerReply, WorkerRequest } from "../shared/workerAnalyzer";
import type { ChartAnalysisResult } from "../types";
import { layoutOf, type Layout } from "./analyze";
import type { Word } from "./group";
import { detectWords, INPUT_SIDE } from "./network";
import { hasGraphicsCard, openModel, type Runner } from "./runtime";

declare const self: DedicatedWorkerGlobalScope;

const MODELS = `${import.meta.env.BASE_URL}models/`;
const DETECTOR = `${MODELS}nemotron/graphic_elements_int8w.onnx`;
const READER = `${MODELS}ppocr/PP-OCRv6_tiny_rec.onnx`;
const READER_CHARS = `${MODELS}ppocr/PP-OCRv6_tiny_rec.dict.json`;

type Report = (stage: string, ratio?: number) => void;

let detector: Promise<Runner> | undefined;
function loadDetector(report: Report): Promise<Runner> {
    if (!detector) {
        report("Downloading chart detector", 0);
        detector = hasGraphicsCard()
            .then((gpu) =>
                openModel(DETECTOR, gpu ? "webgpu" : "wasm", (n, total) =>
                    n < total
                        ? report("Downloading chart detector", n / total)
                        : report("Preparing chart detector")
                )
            )
            .catch((error) => {
                detector = undefined; // a failed download may be tried again
                throw error;
            });
    }
    return detector;
}

interface Reader {
    model: ModelRunner;
    chars: string[];
}
let reader: Promise<Reader> | undefined;
function loadReader(): Promise<Reader> {
    reader ??= (async () => {
        const [model, listed] = await Promise.all([
            // Tiny, and its input size changes with every title: CPU is best.
            openModel(READER, "wasm"),
            fetch(READER_CHARS).then((r) => r.json() as Promise<string[]>),
        ]);
        // The reader's class 0 means "no character" and its last one is a space.
        return { model, chars: ["", ...listed, " "] };
    })().catch((error) => {
        reader = undefined;
        throw error;
    });
    return reader;
}

/** Least mean character probability for a title to be worth showing. */
const READABLE = 0.75;

function asTextBox(word: Word): TextBox {
    const { x1, y1, x2, y2, score } = word;
    const quad: TextBox["quad"] = [
        [x1, y1],
        [x2, y1],
        [x2, y2],
        [x1, y2],
    ];
    return { x1, y1, x2, y2, quad, score, angle: 0 };
}

async function readTitles(
    image: Raster,
    layout: Layout,
    report: Report
): Promise<ChartAnalysisResult["axisTitles"]> {
    const kinds = ["horizontalAxis", "verticalAxis"] as const;
    const titles = kinds.flatMap((kind) => {
        const title = layout[kind]?.title;
        return title ? [{ kind, box: asTextBox(title) }] : [];
    });
    if (!titles.length) return {};
    try {
        report("Reading axis names");
        const { model, chars } = await loadReader();
        const boxes = titles.map((t) => t.box);
        await recogniseText(model, chars, image, boxes);
    } catch (error) {
        // The boxes matter most; names are a bonus the user can type instead.
        console.warn("Could not read the axis names", error);
        return {};
    }
    return Object.fromEntries(
        titles.flatMap(({ kind, box }) =>
            box.text && (box.textScore ?? 0) >= READABLE
                ? [[kind, box.text]]
                : []
        )
    );
}

async function analyze(
    image: Raster,
    report: Report
): Promise<ChartAnalysisResult> {
    const model = await loadDetector(report);
    report(
        model.backend === "webgpu"
            ? "Finding axes and legend"
            : "Finding axes and legend (slow without a graphics card)"
    );
    const words = await detectWords(model, image, INPUT_SIDE[model.backend]);
    const layout = layoutOf(words, image);
    const axisTitles = await readTitles(image, layout, report);
    return { ...layout.result, axisTitles };
}

self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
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
