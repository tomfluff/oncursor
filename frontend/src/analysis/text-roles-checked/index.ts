/**
 * The learned text model of text-roles with a second opinion on the legend.
 * The axes and the legend box are the model's own, but the legend is dropped
 * when the layout rules (tg-v10, in v10/) find none in the same chart. The
 * two make different mistakes, so this removes most legends that aren't there
 * and costs a few real ones.
 */
import { createWorkerAnalyzer } from "../shared/workerAnalyzer";
import { P } from "../text-roles/v9/params";

export default createWorkerAnalyzer(
    () =>
        new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
    { longSide: P.workSide }
);
