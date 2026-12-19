import type { SpandrelEdge, ValidationWarning } from "./compiler/types.js";
import { LEVELS, countIncomingPages, identityOf, mergeFindings, rankFindings } from "./audit/levels.js";

/**
 * Lines for a terminal: a heading per level, then its warnings, most important
 * first. Every warning is printed, also when several are the same problem;
 * those stand together. `edges` must be the whole graph's, or pages would look
 * less linked than they are.
 */
export function renderByLevel(
  warnings: ValidationWarning[],
  edges: SpandrelEdge[],
  line: (w: ValidationWarning) => string,
): string[] {
  const sameProblem = new Map<string, ValidationWarning[]>();
  for (const w of warnings) {
    const identity = identityOf(w);
    const list = sameProblem.get(identity);
    if (list) list.push(w);
    else sameProblem.set(identity, [w]);
  }
  const incoming = countIncomingPages(edges);
  const ranked = rankFindings(mergeFindings(warnings), (path) => incoming.get(path) ?? 0);

  const lines: string[] = [];
  for (const { id, label, help } of LEVELS) {
    const group = ranked.filter((r) => r.level === id).flatMap((r) => sameProblem.get(r.identity)!);
    if (group.length === 0) continue;
    if (lines.length > 0) lines.push("");
    lines.push(`${label} (${group.length}): ${help}`, ...group.map(line));
  }
  return lines;
}
