/**
 * Jev graph judges — shared contract.
 *
 * Spec: `specs/2026-12-18-jev-graph-judges.md`. Design: `./design.md`.
 *
 * ## The bundling rule
 *
 * **Every judgment about one object goes in ONE Jev request.** An object is
 * an edge, a node, or a candidate pair. An edge's validity and its
 * description quality are asked together; a pair's should-link, link-type,
 * duplicate and conflict questions are asked together. Never split one
 * object's judgments across requests — the state is paid for once and the
 * questions run in parallel. `ObjectJudge.buildRequest` takes exactly one
 * object and returns exactly one request, which makes the rule structural.
 *
 * ## Judgments from Jev, decisions in code
 *
 * Questions ask narrow, observable judgments (Nouls/Choices/Scores).
 * `interpret` is the truth table: plain code that maps answers to zero or
 * more `ValidationWarning`s. Question wording and thresholds for an object
 * type live in that type's `questions` module — one place to audit and edit.
 */

import type { SpandrelEdge, SpandrelNode, LinkTypeInfo, ValidationWarning } from "../../compiler/types.js";
import type { LinkAccess } from "./access.js";
import type { DecisionProvider, DecisionRequest, DecisionResponse } from "../../traversal/decision-provider.js";

/** Read-only view of the compiled graph that judges build state from. */
export interface JudgeGraph {
  nodes: Map<string, SpandrelNode>;
  edges: SpandrelEdge[];
  linkTypes: Map<string, LinkTypeInfo>;
  /**
   * Who may see what (`linkAccess(config)`), so no suggested link shows a
   * reader a page they cannot see. Absent: every link may be suggested.
   */
  access?: LinkAccess;
}

/**
 * One object type's judge. `O` is the object (an edge, a node, a pair).
 *
 * - `buildRequest` MUST put every question about `obj` in the single request
 *   it returns (the bundling rule). Return `null` to skip an object that has
 *   nothing worth asking (e.g. a hierarchy edge).
 * - `interpret` MUST be pure: answers in, warnings out. A Noul between the
 *   yes/no thresholds is "unsettled" and must map to a defined outcome (usually
 *   no warning), not fall through.
 */
export interface ObjectJudge<O> {
  /** Short id used in logs and failure reports: "edge", "node", "pair". */
  readonly kind: string;
  /** Stable id for one object, for failure reports and caching. */
  objectId(obj: O): string;
  buildRequest(obj: O, graph: JudgeGraph): DecisionRequest | null;
  interpret(obj: O, res: DecisionResponse, graph: JudgeGraph): ValidationWarning[];
  /** How many suggestions `interpret` left out because of `graph.access`. */
  heldByAccess?(obj: O, res: DecisionResponse, graph: JudgeGraph): number;
}

/**
 * A candidate pair for the pair judge. Produced by candidate generators
 * (TF-IDF, embeddings) and merged by `mergeCandidatePairs`.
 *
 * Pairs are unordered for generation: `a < b` lexicographically. Direction
 * (which node should link to which) is a judgment, not a generator output.
 */
export interface CandidatePair {
  a: string;
  b: string;
  /** Which generators surfaced the pair, with each one's score. */
  sources: Array<{ generator: "tfidf" | "embedding"; score: number }>;
  /** True when a `link`-type edge already exists in either direction. */
  linked: boolean;
}

/** A failed Jev call. Reported, never treated as a "no" answer. */
export interface JudgeFailure {
  judge: string;
  objectId: string;
  error: string;
}

export interface JudgeRunResult {
  warnings: ValidationWarning[];
  failures: JudgeFailure[];
  /** Number of Jev requests sent (one per judged object). */
  requests: number;
  inputTokens: number;
  /** Missing-link suggestions held back by `JudgeGraph.access`. */
  heldByAccess: number;
}

export interface JudgeRunOptions {
  provider: DecisionProvider;
  /** Max in-flight requests. Default 8. */
  concurrency?: number;
  /**
   * Optional hook to see each exact payload (step 4 of the TypeSafe workflow:
   * expose the request so any result can be rerun).
   */
  onRequest?: (judge: string, objectId: string, req: DecisionRequest) => void;
}
