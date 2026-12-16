import type { ContextPack } from "./collect-context.js";

/**
 * Size limit for a serialized pack on the MCP surface. MCP clients cut off
 * oversized tool results: Claude Code replaces anything past about 50,000
 * characters with a 2KB preview, so an oversized pack is worse than a small one.
 */
export const MAX_PACK_CHARS = 45_000;

const MIN_INSPECTED = 20;
const MIN_EDGES = 20;
const MAX_RUNNER_UPS = 10;
const TRUNCATION_NOTE = "\n\n[Truncated to fit. Use get_content for the full body.]";

/**
 * Trim a pack until `serialize(pack)` fits in `maxChars`, least useful parts
 * first: coverage listing, boundary edges, then whole nodes (which become
 * runner-ups), then the last remaining body. Every cut is counted in the pack.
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

  dropInspected(MIN_INSPECTED);
  dropEdges(MIN_EDGES);
  while (out.nodes.length > 1 && tooBig()) {
    const { content: _content, ...summary } = out.nodes.pop()!;
    out.runnerUps = [summary, ...out.runnerUps].slice(0, MAX_RUNNER_UPS);
  }
  dropInspected(0);
  dropEdges(0);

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
