import type { ValidationWarning } from "../compiler/types.js";
import type { GraphStore } from "../storage/graph-store.js";
import type { AccessLevel, Actor } from "./types.js";
import type { AccessPolicy } from "./policy.js";

/**
 * Leaves out a warning's `relatedPath` and `linkType` when the actor would not
 * be shown a link from its page to that one. Both can say more than the
 * message does. Which warnings the actor gets at all is up to the caller.
 */
export async function shapeWarnings(
  { store, policy, actor }: { store: GraphStore; policy: AccessPolicy; actor: Actor },
  warnings: ValidationWarning[],
): Promise<ValidationWarning[]> {
  const pageOf = (address: string) => address.split("#", 1)[0];
  const about = warnings.filter((w) => w.relatedPath !== undefined);
  const paths = [...new Set(about.flatMap((w) => [w.path, pageOf(w.relatedPath!)]))];
  const nodes = await store.getNodes(paths);
  const levels = new Map<string, AccessLevel>(
    paths.map((p) => [p, policy.resolveLevel(actor, p, nodes.get(p)?.frontmatter ?? {})]),
  );
  return warnings.map((w) => {
    if (w.relatedPath === undefined) return w;
    const to = pageOf(w.relatedPath);
    const edge = { from: w.path, to, type: "link" as const, linkType: w.linkType };
    if (policy.shapeEdge(edge, levels.get(w.path)!, levels.get(to)!)) return w;
    const { relatedPath: _page, linkType: _type, ...rest } = w;
    return rest;
  });
}
