import type { AnalysisProgress, ChartAnalysisResult } from "../types";
import type { LayoutFeatures } from "./features";

export interface AnalyzeRequest {
    id: number;
    /** RGBA pixels, already flattened onto white. */
    pixels: ArrayBuffer;
    width: number;
    height: number;
    /** Reply with features instead of a result; see features.ts. */
    features?: FeatureOptions;
}

export interface FeatureOptions {
    /** Also read every label, for `text` and `numeric`. Takes longer. */
    text?: boolean;
}

export type WorkerReply =
    | { id: number; type: "progress"; progress: AnalysisProgress }
    | { id: number; type: "result"; result: ChartAnalysisResult }
    | { id: number; type: "error"; message: string };

/** The answer to a request with `features`, in place of a result. */
export interface FeatureReply {
    id: number;
    type: "features";
    result: LayoutFeatures;
}
