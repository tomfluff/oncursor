/**
 * ONNX Runtime for the large detector: WebGPU when the machine has a real
 * graphics card, otherwise WASM on the CPU, from one library and one binary.
 *
 * shared/onnxSession.ts picks its build with lazy imports, which a worker can
 * only use with extra bundler settings. Here the build with both backends is
 * imported directly, so no settings are needed.
 */
import * as ort from "onnxruntime-web/webgpu";
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import { fetchCached, type Progress } from "../shared/modelCache";
import type { ModelRunner } from "../shared/textDetector";

ort.env.logLevel = "error";
// More threads need a cross-origin isolated page, which GitHub Pages is not.
ort.env.wasm.numThreads = globalThis.crossOriginIsolated
    ? Math.min(4, navigator.hardwareConcurrency || 1)
    : 1;
ort.env.wasm.wasmPaths = { wasm: wasmUrl };

export type Backend = "webgpu" | "wasm";
export interface Runner extends ModelRunner {
    backend: Backend;
}

interface Adapter {
    isFallbackAdapter?: boolean;
    info?: { isFallbackAdapter?: boolean; architecture?: string };
}

/** Some browsers never answer when the graphics driver is in trouble. */
const ADAPTER_WAIT = 3000;

/** True for a real graphics card; the software stand-in is slower than WASM. */
export async function hasGraphicsCard(): Promise<boolean> {
    const { gpu } = navigator as unknown as {
        gpu?: { requestAdapter(): Promise<Adapter | null> };
    };
    if (!gpu) return false;
    const silence = new Promise<null>((resolve) =>
        setTimeout(() => resolve(null), ADAPTER_WAIT)
    );
    const adapter = await Promise.race([
        gpu.requestAdapter().catch(() => null),
        silence,
    ]);
    return (
        !!adapter &&
        !adapter.isFallbackAdapter &&
        !adapter.info?.isFallbackAdapter &&
        adapter.info?.architecture !== "swiftshader"
    );
}

async function open(bytes: Uint8Array, backend: Backend): Promise<Runner> {
    const session = await ort.InferenceSession.create(bytes, {
        executionProviders: [backend],
        graphOptimizationLevel: "all",
    });
    return { ort, session, backend, run: (feeds) => session.run(feeds) };
}

export async function openModel(
    url: string,
    wanted: Backend,
    onProgress?: Progress
): Promise<Runner> {
    const bytes = await fetchCached(url, onProgress);
    if (wanted === "webgpu") {
        try {
            return await open(bytes, "webgpu");
        } catch (error) {
            // For example too little graphics memory. The CPU is slow but works.
            console.warn("WebGPU failed, using the CPU instead:", error);
        }
    }
    return open(bytes, "wasm");
}
