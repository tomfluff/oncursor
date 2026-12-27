/**
 * Chart analysis with a small learned model over text boxes. The words are
 * found as in text-geometry, and a transformer that sees only where they stand
 * and what is around them (never the picture) gives each one its role: tick
 * label, legend entry, title. The parts are the boxes around those labels.
 *
 * features.ts is what the model sees, in training and here; decode.ts turns
 * its answer into boxes. Everything runs in a worker.
 */
import type {
    AnalyzeOptions,
    ChartAnalysisResult,
    ChartAnalyzer,
} from "../types";
import type { AnalyzeRequest, WorkerReply } from "./messages";
import { P } from "./v9/params";

interface Job {
    resolve: (result: ChartAnalysisResult) => void;
    reject: (error: Error) => void;
    onProgress: AnalyzeOptions["onProgress"];
}

const jobs = new Map<number, Job>();
let worker: Worker | undefined;
let lastId = 0;

function getWorker(): Worker {
    if (worker) return worker;
    const created = new Worker(new URL("./worker.ts", import.meta.url), {
        type: "module",
    });
    created.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
        const job = jobs.get(data.id);
        if (!job) return;
        if (data.type === "progress") {
            job.onProgress?.(data.progress);
            return;
        }
        jobs.delete(data.id);
        if (data.type === "result") job.resolve(data.result);
        else job.reject(new Error(data.message));
    };
    created.onerror = (event) => {
        // The worker itself is broken: fail what waits and start afresh.
        created.terminate();
        worker = undefined;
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

const analyzer: ChartAnalyzer = {
    async analyze(image, { signal, onProgress } = {}) {
        signal?.throwIfAborted();
        const { data, width, height } = readPixels(image);
        const id = ++lastId;
        return new Promise<ChartAnalysisResult>((resolve, reject) => {
            const abort = () => {
                // The worker finishes on its own; its answer finds no job.
                jobs.delete(id);
                reject(signal?.reason ?? new Error("Stopped"));
            };
            signal?.addEventListener("abort", abort, { once: true });
            const settle =
                <T>(done: (value: T) => void) =>
                (value: T) => {
                    signal?.removeEventListener("abort", abort);
                    done(value);
                };
            jobs.set(id, {
                resolve: settle(resolve),
                reject: settle(reject),
                onProgress,
            });
            const pixels = data.buffer as ArrayBuffer;
            const request: AnalyzeRequest = { id, pixels, width, height };
            getWorker().postMessage(request, [pixels]);
        });
    },
};

export default analyzer;
