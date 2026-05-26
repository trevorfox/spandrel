/**
 * Dev-server URL → node-path routing.
 *
 * The dev server exposes each node at two shapes that match what
 * `spandrel publish` writes to disk and what the SPA's lazy
 * node-loader fetches:
 *
 *   - `/clients/acme.md`           sibling form emitted next to the node file
 *   - `/clients/acme/index.md`     directory form fetched by the SPA
 *
 * Both normalize to the same node path. The root node is addressed as
 * `/.md` / `/.json` (sentinel) or the directory form `/index.md`.
 */

import path from "node:path";

export function extensionToNodePath(urlPath: string, ext: ".md" | ".json"): string | null {
  if (!urlPath.endsWith(ext)) return null;
  if (urlPath === "/" + ext || urlPath === "/index" + ext) return "/";
  let withoutExt = urlPath.slice(0, -ext.length);
  if (!withoutExt.startsWith("/")) return null;
  // Accept both the sibling form (`/foo/bar.md`) emitted by
  // `spandrel publish` and the directory form (`/foo/bar/index.md`) the
  // SPA's node-loader fetches via `document.baseURI`. Without this,
  // deep-link content fetches in dev mode fall through to the SPA
  // fallback and the viewer renders the HTML shell as a node body.
  if (withoutExt.endsWith("/index")) {
    withoutExt = withoutExt.slice(0, -"/index".length);
  }
  return withoutExt;
}

/**
 * Whether a missing static path should serve the SPA shell (`index.html`)
 * instead of returning 404.
 *
 * The viewer is hash-routed, so the only legitimate extensionless requests
 * the server sees are deep-link refreshes the client router resolves on its
 * own — serve those the shell. Anything carrying an extension is either a
 * missing asset or a `.md`/`.json` node route that did not resolve, and is a
 * genuine 404. Without this gate the SPA fallback returned `index.html`/200
 * for every bad path, masking broken internal links during browsing (#54).
 */
export function isSpaFallbackPath(urlPath: string): boolean {
  return path.extname(urlPath) === "";
}

/**
 * Body + content-type for a `.md`/`.json` node route whose path parsed as a
 * node address but matched no node. Mirrors the requested format so a `curl`
 * of either sibling route gets a coherent 404 payload rather than the HTML
 * shell (#54).
 */
export function nodeNotFoundResponse(
  ext: ".md" | ".json",
  nodePath: string,
): { contentType: string; body: string } {
  if (ext === ".json") {
    return {
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({ error: "not_found", path: nodePath }, null, 2),
    };
  }
  return {
    contentType: "text/markdown; charset=utf-8",
    body: `# 404 — node not found\n\nNo node at \`${nodePath}\`.\n`,
  };
}
