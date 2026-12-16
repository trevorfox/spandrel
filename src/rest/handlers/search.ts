import type { RestHandler } from "../types.js";
import { jsonResponse, errorResponse } from "../router.js";
import { resolveSearch } from "../../graph-ops.js";
import { nodeHref } from "../shape.js";

/**
 * GET /search?q=&path= — keyword search across node text and edge metadata.
 *
 * Access gating happens inside `resolveSearch` (shared with the MCP `search`
 * tool): results need `description`, body matches and snippets need
 * `content`, and edge matches need the far endpoint at `exists` or higher.
 * Optional `path` parameter scopes search to a subtree.
 */
export const handleSearch: RestHandler = async (_req, url, ctx) => {
  const q = url.searchParams.get("q");
  if (!q) return errorResponse(400, "missing q parameter");

  const scopePath = url.searchParams.get("path") ?? undefined;
  const results = await resolveSearch(ctx.store, q, scopePath, {
    policy: ctx.policy,
    actor: ctx.actor,
  });

  return jsonResponse(200, {
    results: results.map((r) => ({
      ...r,
      _links: { self: { href: nodeHref(r.path) } },
    })),
  });
};
