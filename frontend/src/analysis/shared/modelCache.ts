export type Progress = (loaded: number, total: number) => void;

/** Fetches a file with byte progress, keeping it in Cache Storage for later visits. */
export async function fetchCached(
    url: string,
    onProgress?: Progress,
    cacheName: string | null = "oncursor-models-v1",
): Promise<Uint8Array> {
    const cache = cacheName && "caches" in globalThis ? await caches.open(cacheName).catch(() => null) : null;
    const hit = await cache?.match(url);
    if (hit) {
        const bytes = new Uint8Array(await hit.arrayBuffer());
        onProgress?.(bytes.length, bytes.length);
        return bytes;
    }
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`Could not download ${url} (${response.status})`);
    // A single-page host answers a wrong address with its start page.
    if (response.headers.get("content-type")?.includes("text/html"))
        throw new Error(`Could not download ${url} (not a model file)`);
    // Content-Length is the compressed size when the host gzips, so treat it as a hint only.
    const total = Number(response.headers.get("content-length")) || 0;
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    const reader = response.body.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.length;
        onProgress?.(loaded, Math.max(total, loaded));
    }
    const bytes = new Uint8Array(loaded);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    onProgress?.(loaded, loaded);
    await cache?.put(url, new Response(bytes)).catch(() => undefined); // quota errors are not fatal
    return bytes;
}
