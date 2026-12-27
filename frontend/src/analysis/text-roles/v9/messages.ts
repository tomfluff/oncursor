import type { AnalysisProgress, ChartAnalysisResult } from "../../types";

export interface AnalyzeRequest {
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
