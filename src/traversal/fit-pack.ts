import type { ContextPack } from "./collect-context.js";
import { setIncomingMore } from "./collect-context.js";

/**
 * Size limit for a serialized pack on the MCP surface. MCP clients cut off
 * oversized tool results: Claude Code replaces anything past about 50,000
 * characters with a 2KB preview, so an oversized pack is worse than a small one.
 */
export const MAX_PACK_CHARS = 45_000;

const MIN_INSPECTED = 20;
const MIN_EDGES = 20;
/** Incoming links each node keeps before whole nodes are dropped. */
const MIN_INCOMING_PER_NODE = 5;
const MAX_RUNNER_UPS = 15;
const TRUNCATION_NOTE = "\n\n[Truncated to fit. Use get_content for the full body.]";

/**
 * Trim a pack until `serialize(pack)` fits in `maxChars`, least useful parts
 * first: coverage listing, boundary edges, incoming lists (weakest node first,
 * down to a few each), then whole nodes (which become runner-ups), then the last
 * remaining body. Every cut is counted in the pack: `edgesOmitted` for edges,
 * and for incoming lists `total` stays the full count and `more` gives the
 * follow-up call.
 */
export function fitPack(
  pack: ContextPack,
  serialize: (pack: ContextPack) => string,
  maxChars: number = MAX_PACK_CHARS,
): ContextPack {
  const out = structuredClone(pack);
  const tooBig = () => serialize(out).length > maxChars;
  const { coverage } = out;

  const dropInspected = (keep: number) => {
    let listed = coverage.bySource.reduce((n, s) => n + s.inspected.length, 0);
    while (listed > keep && tooBig()) {
      const last = coverage.bySource[coverage.bySource.length - 1];
      last.inspected.pop();
      if (last.inspected.length === 0) coverage.bySource.pop();
      listed--;
      coverage.inspectedOmitted++;
    }
  };
  const dropEdges = (keep: number) => {
    while (out.edges.length > keep && tooBig()) {
      out.edges.pop();
      out.edgesOmitted++;
    }
  };

  const dropIncoming = (keep: number) => {
    for (let i = out.nodes.length - 1; i >= 0 && tooBig(); i--) {
      const node = out.nodes[i];
      while (node.incoming.links.length > keep && tooBig()) node.incoming.links.pop();
      setIncomingMore(node.path, node.incoming);
    }
  };

  dropInspected(MIN_INSPECTED);
  dropEdges(MIN_EDGES);
  dropIncoming(MIN_INCOMING_PER_NODE);
  while (out.nodes.length > 1 && tooBig()) {
    const { content: _content, incoming: _incoming, ...summary } = out.nodes.pop()!;
    out.runnerUps = [summary, ...out.runnerUps].slice(0, MAX_RUNNER_UPS);
  }
  dropInspected(0);
  dropEdges(0);
  dropIncoming(0);

  const node = out.nodes[0];
  while (node && node.content.length > TRUNCATION_NOTE.length && tooBig()) {
    const body = node.content.endsWith(TRUNCATION_NOTE)
      ? node.content.slice(0, -TRUNCATION_NOTE.length)
      : node.content;
    // Halve the overshoot per pass: escaped characters count twice when
    // serialized, so removing the full excess at once could empty the body.
    const excess = serialize(out).length - maxChars;
    const next = body.slice(0, Math.max(0, body.length - Math.max(Math.ceil(excess / 2), 100)));
    node.content = next + TRUNCATION_NOTE;
    if (next.length === 0) break;
  }
  return out;
}
