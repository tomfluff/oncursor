import react from "@vitejs/plugin-react";
import { copyFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

// Copies dist/index.html -> dist/404.html after build. GitHub Pages serves
// 404.html for any unknown path, so this makes client-side routes (e.g.
// /app/embed) and refreshes load the SPA instead of a hard 404.
const spaFallback = {
    name: "spa-github-pages-404",
    closeBundle() {
        const index = resolve("dist", "index.html");
        if (existsSync(index)) {
            copyFileSync(index, resolve("dist", "404.html"));
        }
    },
};

// https://vite.dev/config/
export default defineConfig(({ command }) => ({
    // Served from https://visual-context.github.io/app/
    base: "/app/",
    plugins: [react(), spaFallback],
    define: {
        // Analysis methods that are not offered to the public (see
        // src/analysis/registry.ts): on a development server always, in a
        // build only when asked for with VITE_ALL_ANALYZERS=1.
        __ALL_ANALYZERS__: JSON.stringify(
            command === "serve" || process.env.VITE_ALL_ANALYZERS === "1"
        ),
    },
    resolve: {
        alias: {
            "@tabler/icons-react":
                "@tabler/icons-react/dist/esm/icons/index.mjs",
        },
    },
    server: { port: 3000, host: true, watch: { usePolling: true } },
    preview: { port: 3000, host: true },
}));
