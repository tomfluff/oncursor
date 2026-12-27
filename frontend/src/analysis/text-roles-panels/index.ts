/**
 * The learned text model for figures with several panels. It was trained to
 * mark the tick labels of every panel, and it returns every strip of them, so
 * the overview can show the one that belongs to the cursor's place.
 *
 * strips.ts groups the labels; pickAxis() in data/uploaded-chart.ts chooses.
 */
import { createWorkerAnalyzer } from "../shared/workerAnalyzer";
import { P } from "../text-roles/v9/params";

export default createWorkerAnalyzer(
    () =>
        new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
    { longSide: P.workSide }
);
