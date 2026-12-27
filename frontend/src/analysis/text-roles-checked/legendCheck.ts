import type { Raster } from "../shared/raster";
import type { TextBox } from "../shared/textDetector";
import type { CheckRequest } from "./rulesWorker";

/** The rules need about 0.1 s on a laptop; this is for when they hang. */
const LIMIT_MS = 10_000;

/**
 * Whether to keep the model's legend: only if the rules find one too.
 *
 * If the rules fail or take too long, the check is skipped and the legend
 * stays. The test of this method (session A, 2026-12-25, with the earlier
 * pilot model) had no such failure, so its results say nothing about this case.
 *
 * The rules get a worker of their own because nothing else can stop them once
 * they run. It ends with the worker that started it, so stopping the analysis
 * stops both.
 */
export function confirmLegend(
    image: Raster,
    boxes: TextBox[]
): Promise<boolean> {
    return new Promise((resolve) => {
        const finish = (keep: boolean, problem?: string) => {
            clearTimeout(timer);
            worker?.terminate();
            if (problem) console.warn(`Legend check skipped: ${problem}`);
            resolve(keep);
        };
        let worker: Worker | undefined;
        const timer = setTimeout(
            () => finish(true, "the rules took too long"),
            LIMIT_MS
        );
        try {
            worker = new Worker(new URL("./rulesWorker.ts", import.meta.url), {
                type: "module",
            });
            worker.onmessage = ({ data }: MessageEvent<boolean>) =>
                finish(data);
            worker.onerror = (event) => {
                event.preventDefault();
                finish(true, event.message || "the rules could not start");
            };
            const request: CheckRequest = { image, boxes };
            worker.postMessage(request);
        } catch (error) {
            finish(true, String(error));
        }
    });
}
