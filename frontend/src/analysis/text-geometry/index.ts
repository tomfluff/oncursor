/**
 * Training-free chart analysis: a small text detector finds the words, and
 * geometry decides what they are. Tick labels stand in an even row or column
 * along the plot's edge; legend entries stand beside colour samples.
 *
 * The approach follows Poco & Heer (2017), FigureSeer (Siegel et al., 2016)
 * and ReVision (Savva et al., 2011); layout.ts holds the steps, params.ts the
 * thresholds. Everything runs in a worker, so the page stays responsive.
 */
import type {
    AnalyzeOptions,
    ChartAnalysisResult,
    ChartAnalyzer,
} from "../types";
import type { LayoutFeatures } from "./features";
import type {
    AnalyzeRequest,
    FeatureOptions,
    FeatureReply,
    WorkerReply,
} from "./messages";
import { P } from "./params";

interface Job {
    resolve: (result: ChartAnalysisResult | LayoutFeatures) => void;
    reject: (error: Error) => void;
    onProgress: AnalyzeOptions["onProgress"];
}

const jobs = new Map<number, Job>();
let worker: Worker | undefined;
let lastId = 0;

function stopWorker() {
    worker?.terminate();
    worker = undefined;
}

function getWorker(): Worker {
    if (worker) return worker;
    const created = new Worker(new URL("./worker.ts", import.meta.url), {
        type: "module",
    });
    created.onmessage = ({ data }: MessageEvent<
        WorkerReply | FeatureReply
    >) => {
        const job = jobs.get(data.id);
        if (!job) return;
        if (data.type === "progress") {
            job.onProgress?.(data.progress);
            return;
        }
        jobs.delete(data.id);
        if (data.type !== "error") {
            job.resolve(data.result);
            return;
        }
        // A failed start (say, a download that broke) can leave the runtime
        // unusable for good, so the next try gets a new worker.
        if (!jobs.size) stopWorker();
        job.reject(new Error(data.message));
    };
    created.onerror = (event) => {
        // The worker itself is broken: fail what waits and start afresh.
        stopWorker();
        const error = new Error(event.message || "Chart analysis failed");
        for (const job of jobs.values()) job.reject(error);
        jobs.clear();
    };
    return (worker = created);
}

/** Copies the image's pixels, scaled down if huge, on a white background. */
function readPixels(image: ImageBitmap): ImageData {
    const scale = Math.min(1, P.workSide / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Could not read the image");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return context.getImageData(0, 0, canvas.width, canvas.height);
}

async function send<T extends ChartAnalysisResult | LayoutFeatures>(
    image: ImageBitmap,
    { signal, onProgress }: AnalyzeOptions,
    features?: FeatureOptions
): Promise<T> {
    signal?.throwIfAborted();
    const { data, width, height } = readPixels(image);
    const id = ++lastId;
    return new Promise<T>((resolve, reject) => {
        const abort = () => {
            jobs.delete(id);
            // Ending the worker is the only way to stop a download or a
            // running network. The files that arrived stay cached.
            if (!jobs.size) stopWorker();
            reject(signal?.reason ?? new Error("Stopped"));
        };
        signal?.addEventListener("abort", abort, { once: true });
        const settled = () => signal?.removeEventListener("abort", abort);
        jobs.set(id, {
            resolve: (result) => {
                settled();
                // The worker answers each request with the kind it asked for.
                resolve(result as T);
            },
            reject: (error) => {
                settled();
                reject(error);
            },
            onProgress,
        });
        const pixels = data.buffer as ArrayBuffer;
        const request: AnalyzeRequest = { id, pixels, width, height, features };
        getWorker().postMessage(request, [pixels]);
    });
}

/**
 * The text labels, candidate axes and candidate legends of a chart, with the
 * cues behind them, for methods that build on this one (see features.ts).
 */
export const extractFeatures = (
    image: ImageBitmap,
    options: AnalyzeOptions & FeatureOptions = {}
): Promise<LayoutFeatures> =>
    send(image, options, { text: options.text ?? false });

const analyzer: ChartAnalyzer = {
    analyze: (image, options = {}) => send(image, options),
};

export default analyzer;
