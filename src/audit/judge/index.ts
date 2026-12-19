/**
 * Jev graph judges — entry point used by `spandrel audit --judge`.
 *
 * Plans the objects each scope will judge (edges, nodes, candidate pairs),
 * then runs each scope's judge: one Jev request per object.
 */

import type { MissingLinkCandidate } from "../missing-links.js";
import { embeddingCandidatePairs, mergeCandidatePairs, tfidfCandidatePairs } from "./candidates.js";
import { edgeJudge } from "./edges.js";
import { nodeJudge } from "./nodes.js";
import { pairJudge } from "./pairs.js";
import { runJudge } from "./run.js";
import type { CandidatePair, JudgeGraph, JudgeRunOptions, JudgeRunResult, ObjectJudge } from "./types.js";
import type { SpandrelEdge, SpandrelNode } from "../../compiler/types.js";

export { linkAccess, linkAccessFromPolicy, unknownAccess, type LinkAccess } from "./access.js";

export type JudgeScope = "edges" | "nodes" | "pairs";
export const ALL_JUDGE_SCOPES: JudgeScope[] = ["edges", "nodes", "pairs"];

export interface JudgePlan {
  edges: SpandrelEdge[];
  nodes: SpandrelNode[];
  pairs: CandidatePair[];
  /** Requests each scope will send (objects with something to ask). */
  requests: Record<JudgeScope, number>;
}

/** Work out what each scope will judge, without calling Jev. */
export function planJudges(
  graph: JudgeGraph,
  scopes: JudgeScope[],
  embeddingCandidates: MissingLinkCandidate[] = [],
): JudgePlan {
  const byPath = <T extends { path: string }>(xs: T[]) => [...xs].sort((a, b) => a.path.localeCompare(b.path));
  const edges = scopes.includes("edges") ? graph.edges : [];
  const nodes = scopes.includes("nodes") ? byPath([...graph.nodes.values()]) : [];
  const pairs = scopes.includes("pairs")
    ? mergeCandidatePairs(tfidfCandidatePairs(graph), embeddingCandidatePairs(embeddingCandidates, graph))
    : [];
  const count = <O>(judge: ObjectJudge<O>, objs: O[]) => objs.filter((o) => judge.buildRequest(o, graph) !== null).length;
  return {
    edges,
    nodes,
    pairs,
    requests: {
      edges: count(edgeJudge, edges),
      nodes: count(nodeJudge, nodes),
      pairs: count(pairJudge, pairs),
    },
  };
}

export type JudgesResult = JudgeRunResult;

/** Run every planned scope. Scopes run one after another; requests within a scope run concurrently. */
export async function runJudges(graph: JudgeGraph, plan: JudgePlan, opts: JudgeRunOptions): Promise<JudgesResult> {
  const out: JudgesResult = { warnings: [], failures: [], requests: 0, inputTokens: 0, heldByAccess: 0 };
  // Thunks, so one scope finishes before the next starts and `concurrency` holds overall.
  const runs = [
    () => runJudge(edgeJudge, plan.edges, graph, opts),
    () => runJudge(nodeJudge, plan.nodes, graph, opts),
    () => runJudge(pairJudge, plan.pairs, graph, opts),
  ];
  for (const run of runs) {
    const r = await run();
    out.warnings.push(...r.warnings);
    out.failures.push(...r.failures);
    out.requests += r.requests;
    out.inputTokens += r.inputTokens;
    out.heldByAccess += r.heldByAccess;
  }
  return out;
}

export function parseJudgeScopes(value: string): JudgeScope[] {
  const parts = value.split(",").map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (!ALL_JUDGE_SCOPES.includes(p as JudgeScope)) {
      throw new Error(`--judge-scope: unknown scope "${p}" (expected any of ${ALL_JUDGE_SCOPES.join(", ")})`);
    }
  }
  return parts.length > 0 ? (parts as JudgeScope[]) : [...ALL_JUDGE_SCOPES];
}
