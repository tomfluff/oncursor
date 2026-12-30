import type { ChartBoxes, ChartBoxKind } from "../data/uploaded-chart";
import type { Bbox } from "../types/visualization-types";

/**
 * Automatic chart analysis: finding the axes and the legend in an uploaded
 * chart image, in the browser, so the user does not have to draw the boxes.
 * Each method is a {@link ChartAnalyzer}; see registry.ts for the list.
 */

export interface AnalysisProgress {
    /** Short text for the user, e.g. "Downloading model". */
    stage: string;
    /** 0..1 when the stage can report how far along it is. */
    ratio?: number;
}

export interface AnalyzeOptions {
    signal?: AbortSignal;
    onProgress?: (progress: AnalysisProgress) => void;
}

/** A chart part an analyzer found, beyond the three boxes the app needs. */
export interface DetectedElement {
    role:
        | "xTickLabel"
        | "yTickLabel"
        | "xAxisTitle"
        | "yAxisTitle"
        | "chartTitle"
        | "legend"
        | "legendItem"
        | "plotArea"
        | "text";
    /** Normalized 0..1 to the image. */
    bbox: Bbox;
    text?: string;
    score?: number;
}

export interface ChartAnalysisResult {
    /** Normalized 0..1 boxes. A missing kind means "this chart has none". */
    boxes: ChartBoxes;
    /** Axis titles read from the image, when the method can read text. */
    axisTitles?: Partial<Record<"horizontalAxis" | "verticalAxis", string>>;
    /** 0..1 per box, when the method has a meaningful score. */
    confidence?: Partial<Record<ChartBoxKind, number>>;
    /** Everything else the method found; used for debugging and evaluation. */
    elements?: DetectedElement[];
}

export interface ChartAnalyzer {
    analyze(
        image: ImageBitmap,
        options?: AnalyzeOptions
    ): Promise<ChartAnalysisResult>;
}

/** What the upload dialog shows for a method, without loading its code. */
export interface ChartAnalyzerInfo {
    id: string;
    label: string;
    /** One sentence on how it works and what it costs (download, time). */
    description: string;
    /** Loads the method's code (and nothing else) on first use. */
    load: () => Promise<ChartAnalyzer>;
    /**
     * Whether this device can run the method well. Methods without it are
     * always offered; the others only after this resolves to true.
     */
    available?: () => Promise<boolean>;
    /**
     * For a method that suits only some images: choosing it holds for the
     * current image, and the next one starts with the usual method again.
     */
    thisImageOnly?: boolean;
}
