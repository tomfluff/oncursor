/**
 * Lazy ONNX Runtime Web sessions: WebGPU when a real adapter exists, WASM otherwise.
 *
 * Nothing here is loaded until the first call: `onnxruntime-web` is imported dynamically, so it
 * lands in its own chunk, and the .wasm binary is an emitted asset that is fetched on first use.
 */
import type { InferenceSession, Tensor } from "onnxruntime-web";
// Stating the binary's address keeps it right under the app's base path, both
// in the dev server (which otherwise looks next to its pre-bundled copy of the
// library) and in the production build.
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import { fetchCached, type Progress } from "./modelCache";

export type Backend = "webgpu" | "wasm";
export type OrtModule = typeof import("onnxruntime-web");

export interface OnnxSession {
    ort: OrtModule;
    session: InferenceSession;
    backend: Backend;
    run(feeds: Record<string, Tensor>): Promise<InferenceSession.OnnxValueMapType>;
    release(): Promise<void>;
}

export interface SessionOptions {
    /** "auto" picks WebGPU only when a hardware adapter exists. Default "wasm". */
    backend?: Backend | "auto";
    /** WASM threads. Forced to 1 by the browser unless the page is cross-origin isolated. */
    threads?: number;
    onProgress?: Progress;
    /** Name of the Cache Storage bucket for model files; null turns caching off. */
    cacheName?: string | null;
    extra?: InferenceSession.SessionOptions;
}

/** True when WebGPU has a hardware adapter (software fallbacks are slower than WASM). */
export async function hasHardwareWebGPU(): Promise<boolean> {
    try {
        const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
        const adapter = (await gpu?.requestAdapter()) as
            | { isFallbackAdapter?: boolean; info?: { isFallbackAdapter?: boolean; architecture?: string } }
            | null
            | undefined;
        if (!adapter) return false;
        return !(
            adapter.isFallbackAdapter ||
            adapter.info?.isFallbackAdapter ||
            adapter.info?.architecture === "swiftshader"
        );
    } catch {
        return false;
    }
}

// The two builds have separate .wasm binaries, so only the one in use is downloaded.
const modules: Partial<Record<Backend, Promise<OrtModule>>> = {};
export function loadOrt(backend: Backend, threads?: number): Promise<OrtModule> {
    return (modules[backend] ??= (async () => {
        const ort = (backend === "webgpu"
            ? await import("onnxruntime-web/webgpu")
            : await import("onnxruntime-web/wasm")) as unknown as OrtModule;
        ort.env.logLevel = "error";
        ort.env.wasm.numThreads = globalThis.crossOriginIsolated
            ? (threads ?? Math.min(4, navigator.hardwareConcurrency || 1))
            : 1;
        if (backend === "wasm") ort.env.wasm.wasmPaths = { wasm: wasmUrl };
        return ort;
    })());
}

export async function createOnnxSession(url: string, options: SessionOptions = {}): Promise<OnnxSession> {
    const wanted = options.backend ?? "wasm";
    let backend: Backend = wanted === "auto" ? ((await hasHardwareWebGPU()) ? "webgpu" : "wasm") : wanted;
    const bytes = await fetchCached(url, options.onProgress, options.cacheName);
    const open = async (b: Backend) => {
        const ort = await loadOrt(b, options.threads);
        const session = await ort.InferenceSession.create(bytes, {
            executionProviders: [b],
            graphOptimizationLevel: "all",
            ...options.extra,
        });
        return { ort, session };
    };
    let opened: Awaited<ReturnType<typeof open>>;
    try {
        opened = await open(backend);
    } catch (error) {
        if (wanted !== "auto" || backend === "wasm") throw error;
        backend = "wasm";
        opened = await open(backend);
    }
    const { ort, session } = opened;
    return { ort, session, backend, run: (feeds) => session.run(feeds), release: () => session.release() };
}
