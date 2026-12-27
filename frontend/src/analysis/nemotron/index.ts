/**
 * Chart analysis with NVIDIA's Nemotron Graphic Elements detector: a large
 * network that finds every tick label, legend label and title and says which
 * is which; group.ts and legend.ts turn those into the boxes the app needs.
 * The model is a big download, so this is an option and not the default.
 */
import { createWorkerAnalyzer } from "../shared/workerAnalyzer";

export default createWorkerAnalyzer(
    () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })
);
