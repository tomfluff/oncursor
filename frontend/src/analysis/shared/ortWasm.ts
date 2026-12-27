/**
 * ONNX Runtime with its WASM backend only, for use inside a worker. Unlike
 * onnxSession.ts it has no lazy imports: a worker is loaded on demand as a
 * whole, and a single file needs no special build settings.
 */
import * as ort from "onnxruntime-web/wasm";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { fetchCached, type Progress } from "./modelCache";
import type { ModelRunner } from "./textDetector";

ort.env.logLevel = "error";
// More threads need a cross-origin isolated page, which GitHub Pages is not.
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = { wasm: wasmUrl };

export async function createWasmSession(
    url: string,
    onProgress?: Progress
): Promise<ModelRunner> {
    const bytes = await fetchCached(url, onProgress);
    const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
    });
    return { ort, session, run: (feeds) => session.run(feeds) };
}
