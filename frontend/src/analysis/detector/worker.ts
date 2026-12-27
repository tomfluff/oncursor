/// <reference lib="webworker" />
import { createWasmSession } from "../shared/ortWasm";
import type { Raster } from "../shared/raster";
import type { ModelRunner } from "../shared/textDetector";
import type { ChartAnalysisResult, DetectedElement } from "../types";
import {
    DEFAULT_DECODE,
    normalize,
    pickRegions,
    type Detection,
    type Region,
} from "./decode";
import type { AnalyzeRequest, WorkerReply } from "./messages";
import { detectRegions } from "./network";

declare const self: DedicatedWorkerGlobalScope;

const MODEL = `${import.meta.env.BASE_URL}models/detector/regions.onnx`;
type Report = (stage: string, ratio?: number) => void;

let model: Promise<ModelRunner> | undefined;
function loadModel(report: Report): Promise<ModelRunner> {
    if (!model) {
        report("Downloading chart detector", 0);
        model = createWasmSession(MODEL, (n, total) =>
            report("Downloading chart detector", n / total)
        ).catch((error) => {
            model = undefined; // a failed download may be tried again
            throw error;
        });
    }
    return model;
}

const ROLES: Partial<Record<Region, DetectedElement["role"]>> = {
    x_title: "xAxisTitle",
    y_title: "yAxisTitle",
    chart_title: "chartTitle",
    plot_area: "plotArea",
    legend: "legend",
};

async function analyze(
    image: Raster,
    report: Report
): Promise<ChartAnalysisResult> {
    const network = await loadModel(report);
    report("Finding axes and legend");
    const detections = await detectRegions(network, image);
    const { boxes } = pickRegions(detections);
    const kinds = ["horizontalAxis", "verticalAxis", "legend"] as const;
    const found = kinds.flatMap((kind): [typeof kind, Detection][] => {
        const box = boxes[kind];
        return box ? [[kind, box]] : [];
    });
    return {
        boxes: Object.fromEntries(
            found.map(([kind, box]) => [
                kind,
                normalize(box, image, DEFAULT_DECODE.pad),
            ])
        ),
        confidence: Object.fromEntries(
            found.map(([kind, box]) => [kind, box.score])
        ),
        elements: detections.flatMap((d) => {
            const role = ROLES[d.region];
            return role
                ? [{ role, bbox: normalize(d, image, 0), score: d.score }]
                : [];
        }),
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
