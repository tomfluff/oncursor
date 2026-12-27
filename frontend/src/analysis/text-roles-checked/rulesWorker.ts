/// <reference lib="webworker" />
import type { Raster } from "../shared/raster";
import type { TextBox } from "../shared/textDetector";
import { findLayout } from "./v10/layout";

declare const self: DedicatedWorkerGlobalScope;

export interface CheckRequest {
    image: Raster;
    boxes: TextBox[];
}

/** Answers whether the rules (tg-v10) find any legend, wherever it is. */
self.onmessage = ({ data }: MessageEvent<CheckRequest>) =>
    self.postMessage(findLayout(data.image, data.boxes).legend !== undefined);
