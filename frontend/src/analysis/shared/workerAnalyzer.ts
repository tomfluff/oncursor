/**
 * The page's side of an analysis method that runs in a worker: sends it the
 * pixels, passes progress on, and really stops the work when asked to.
 */
import type {
    AnalysisProgress,
    AnalyzeOptions,
    ChartAnalysisResult,
    ChartAnalyzer,
} from "../types";

export interface WorkerRequest {
    id: number;
    /** RGBA pixels, already flattened onto white. */
    pixels: ArrayBuffer;
    width: number;
    height: number;
}

export type WorkerReply =
    | { id: number; type: "progress"; progress: AnalysisProgress }
    | { id: number; type: "result"; result: ChartAnalysisResult }
    | { id: number; type: "error"; message: string };

interface Job {
    resolve: (result: ChartAnalysisResult) => void;
    reject: (error: unknown) => void;
    onProgress: AnalyzeOptions["onProgress"];
}

/** Copies the image's pixels, scaled down if huge, on a white background. */
function readPixels(image: ImageBitmap, longSide: number): ImageData {
    const scale = Math.min(1, longSide / Math.max(image.width, image.height));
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

export function createWorkerAnalyzer(
    /** Must contain `new Worker(new URL(...))` itself, for the bundler. */
    startWorker: () => Worker,
    { longSide = 2000 } = {}
): ChartAnalyzer {
    const jobs = new Map<number, Job>();
    let worker: Worker | undefined;
    let lastId = 0;

    const stopWorker = () => {
        worker?.terminate();
        worker = undefined;
    };
    const getWorker = (): Worker => {
        if (worker) return worker;
        worker = startWorker();
        worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
            const job = jobs.get(data.id);
            if (!job) return;
            if (data.type === "progress") {
                job.onProgress?.(data.progress);
                return;
            }
            jobs.delete(data.id);
            if (data.type === "result") {
                job.resolve(data.result);
                return;
            }
            // A failed start (say, a download that broke) can leave the
            // runtime unusable for good, so the next try gets a new worker.
            if (!jobs.size) stopWorker();
            job.reject(new Error(data.message));
        };
        worker.onerror = (event) => {
            // The worker itself is broken: fail what waits and start afresh.
            stopWorker();
            const error = new Error(event.message || "Chart analysis failed");
            for (const job of jobs.values()) job.reject(error);
            jobs.clear();
        };
        return worker;
    };

    return {
        async analyze(image, { signal, onProgress } = {}) {
            signal?.throwIfAborted();
            const { data, width, height } = readPixels(image, longSide);
            const id = ++lastId;
            let abort: (() => void) | undefined;
            const answer = new Promise<ChartAnalysisResult>((resolve, reject) => {
                abort = () => {
                    jobs.delete(id);
                    // Ending the worker is the only way to stop a download or
                    // a running network. The files that arrived stay cached.
                    if (!jobs.size) stopWorker();
                    reject(signal?.reason ?? new Error("Stopped"));
                };
                signal?.addEventListener("abort", abort, { once: true });
                jobs.set(id, { resolve, reject, onProgress });
                const pixels = data.buffer as ArrayBuffer;
                const request: WorkerRequest = { id, pixels, width, height };
                getWorker().postMessage(request, [pixels]);
            });
            try {
                return await answer;
            } finally {
                if (abort) signal?.removeEventListener("abort", abort);
            }
        },
    };
}
