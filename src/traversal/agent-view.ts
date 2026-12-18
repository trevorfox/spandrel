import yaml from "js-yaml";
import type { ContextPack } from "./collect-context.js";

/**
 * The pack as the agent reads it on the MCP surface: YAML, bodies as block
 * text, links as one line each, and no scores. Library callers keep the typed
 * `ContextPack`; this is only its rendering.
 */
export function packToYaml(pack: ContextPack): string {
  const c = pack.coverage;
  const view = {
    goal: pack.goal,
    ...(c.answerFound === false ? { answer_found: false } : {}),
    nodes: pack.nodes.map((n) => ({
      path: n.path,
      name: n.name,
      description: n.description,
      ...(n.incoming.total > 0
        ? {
            incoming: {
              total: n.incoming.total,
              links: n.incoming.links.map((l) => link(l.from, l.linkType, l.description)),
              ...(n.incoming.more ? { more: n.incoming.more } : {}),
            },
          }
        : {}),
      content: n.content,
    })),
    candidates: pack.runnerUps.map((r) => ({ path: r.path, name: r.name, description: r.description })),
    edges: pack.edges.map((e) => `${link(e.from, e.linkType, null)} ${e.to}${e.description ? `: ${e.description}` : ""}`),
    ...(pack.edgesOmitted > 0 ? { edges_omitted: pack.edgesOmitted } : {}),
    coverage: {
      hops: c.hopsRun,
      nodes_inspected: c.nodesInspected,
      stopped: c.stoppedReason,
      ...(c.inspectedOmitted > 0 ? { inspected_omitted: c.inspectedOmitted } : {}),
      ...(c.frontierDropped > 0 ? { frontier_dropped: c.frontierDropped } : {}),
      checked: Object.fromEntries(c.bySource.map((s) => [s.source, s.inspected])),
    },
  };
  return yaml.dump(view, { lineWidth: -1, noRefs: true });
}

function link(from: string, linkType: string | null, description: string | null): string {
  return `${from} [${linkType ?? "link"}]${description ? `: ${description}` : ""}`;
}
