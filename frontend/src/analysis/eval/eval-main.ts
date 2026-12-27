/**
 * Developer page for measuring the analysis methods (eval.html, dev server
 * only; it is not part of the production build). It runs one method over a
 * list of chart images and leaves the predictions on `window.__eval` for a
 * script to collect and score.
 *
 *   /app/eval.html?analyzer=<id>&manifest=<url>&offset=0&limit=50
 *
 * The manifest is a JSON array of `{ id, image }`, with `image` relative to
 * the manifest's URL.
 */
import { CHART_ANALYZERS } from "../registry";
import type { ChartAnalysisResult, ChartAnalyzer } from "../types";

interface ManifestEntry {
    id: string;
    image: string;
}

interface EvalRecord {
    id: string;
    ms: number;
    result?: ChartAnalysisResult;
    error?: string;
}

interface EvalState {
    done: boolean;
    total: number;
    loadMs: number;
    records: EvalRecord[];
    fatal?: string;
}

declare global {
    interface Window {
        __eval: EvalState;
    }
}

const EXTRA_ANALYZERS: Record<string, () => Promise<ChartAnalyzer>> = {
    prior: () => import("./prior-baseline").then((m) => m.default),
    "text-geometry": () => import("../text-geometry").then((m) => m.default),
    "text-roles": () => import("../text-roles").then((m) => m.default),
    detector: () => import("../detector").then((m) => m.default),
    nemotron: () => import("../nemotron").then((m) => m.default),
};

const log = (line: string) => {
    const out = document.getElementById("log");
    if (out) out.textContent += line + "\n";
    console.log(line);
};

async function run() {
    const params = new URLSearchParams(location.search);
    const analyzerId = params.get("analyzer") ?? "";
    const manifestUrl = params.get("manifest") ?? "";
    const offset = Number(params.get("offset") ?? 0);
    const limit = Number(params.get("limit") ?? Infinity);

    const state: EvalState = { done: false, total: 0, loadMs: 0, records: [] };
    window.__eval = state;

    const load =
        CHART_ANALYZERS.find((a) => a.id === analyzerId)?.load ??
        EXTRA_ANALYZERS[analyzerId];
    if (!load) {
        const known = [
            ...CHART_ANALYZERS.map((a) => a.id),
            ...Object.keys(EXTRA_ANALYZERS),
        ].join(", ");
        throw new Error(`Unknown analyzer "${analyzerId}". Known: ${known}`);
    }

    const manifest: ManifestEntry[] = await (await fetch(manifestUrl)).json();
    const entries = manifest.slice(offset, offset + limit);
    state.total = entries.length;

    const loadStart = performance.now();
    const analyzer = await load();
    state.loadMs = performance.now() - loadStart;
    log(`${analyzerId}: ${entries.length} images`);

    for (const entry of entries) {
        const start = performance.now();
        const record: EvalRecord = { id: entry.id, ms: 0 };
        try {
            const blob = await (
                await fetch(new URL(entry.image, new URL(manifestUrl, location.href)))
            ).blob();
            const bitmap = await createImageBitmap(blob);
            // Time the analysis only, not the image download.
            const analyzeStart = performance.now();
            record.result = await analyzer.analyze(bitmap);
            record.ms = performance.now() - analyzeStart;
            bitmap.close();
        } catch (e) {
            record.error = e instanceof Error ? e.message : String(e);
            record.ms = performance.now() - start;
        }
        state.records.push(record);
        log(
            `${state.records.length}/${entries.length} ${entry.id} ` +
                `${Math.round(record.ms)}ms ${record.error ?? ""}`
        );
    }
    state.done = true;
}

run().catch((e) => {
    const message = e instanceof Error ? e.message : String(e);
    window.__eval = {
        ...(window.__eval ?? { total: 0, loadMs: 0, records: [] }),
        done: true,
        fatal: message,
    };
    log(`FATAL ${message}`);
});
