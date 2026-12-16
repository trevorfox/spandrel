import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// Keep assets relative so the publish step can rewrite <base href> without
// rebuilding. The browser resolves graph.json and all hashed assets against
// document.baseURI.
const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: here,
  base: "./",
  build: {
    outDir: resolve(here, "../../../dist/web"),
    emptyOutDir: true,
    sourcemap: true,
    target: "es2022",
  },
  server: {
    port: 5173,
    proxy: {
      // Dev-mode proxy to the spandrel dev server running on 127.0.0.1:4000. Makes
      // graph.json and /events work when running `vite dev` standalone.
      "/graph.json": "http://127.0.0.1:4000",
      "/events": { target: "http://127.0.0.1:4000", ws: false },
      "/node": "http://127.0.0.1:4000",
      "/content": "http://127.0.0.1:4000",
      "/graph": "http://127.0.0.1:4000",
      "/search": "http://127.0.0.1:4000",
      "/linkTypes": "http://127.0.0.1:4000",
    },
  },
});
