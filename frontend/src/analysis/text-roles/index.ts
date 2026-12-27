/**
 * Chart analysis with a small learned model over text boxes. The words are
 * found as in text-geometry, and a transformer that sees only where they stand
 * and what is around them (never the picture) gives each one its role: tick
 * label, legend entry, title. The parts are the boxes around those labels.
 *
 * features.ts is what the model sees, in training and here; decode.ts turns
 * its answer into boxes. Everything runs in a worker.
 */
import { createWorkerAnalyzer } from "../shared/workerAnalyzer";
import { P } from "./v9/params";

export default createWorkerAnalyzer(
    () =>
        new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
    { longSide: P.workSide }
);
