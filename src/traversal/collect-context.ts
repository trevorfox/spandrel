/**
 * One-shot guided graph traversal via a System One `DecisionProvider` (e.g. Jev).
 *
 * Spec: `specs/2026-12-10-jev-context-traversal.md`.
 *
 * Division of labor:
 * - Main model (System Two) picks `start` path(s) + `goal`.
 * - DecisionProvider (System One) walks children, outgoing links, and incoming
 *   backlinks using node descriptions and typed edge metadata only — biased
 *   toward exploration and reading.
 * - Deterministic Spandrel runtime enforces `AccessPolicy`, prevents cycles,
 *   records inspected neighborhoods (for negative proofs), opens full bodies
 *   once at the end, and runs one optional body-triage pass only when over
 *   budget.
 */

import { INLINE_MENTION_LINK_TYPE } from "../links/inline.js";
import type { GraphStore } from "../storage/graph-store.js";
import type { SpandrelNode } from "../compiler/types.js";
import type { AccessPolicy } from "../access/policy.js";
import { accessLevelAtLeast } from "../access/policy.js";
import type { Actor } from "../access/types.js";
import { resolveNavigate, isNavigable } from "../graph-ops.js";
import type {
  DecisionProvider,
  DecisionQuestion,
} from "./decision-provider.js";

export interface CollectContextOptions {
  /** Entry node path(s) chosen by the main model (e.g. ["/clients/acme"]). */
  start: string[];
  /** What the main model needs to know or accomplish. */
  goal: string;
  /**
   * Max traversal hops from start. Default 3, hard cap 6. If nothing has been
   * opened when the limit is reached, the walk continues up to the hard cap.
   */
  maxHops?: number;
  /** Max opened nodes in final pack. Default 8, hard cap 20. */
  maxNodes?: number;
  /** Approximate token budget for opened bodies (chars / 4). Default 8000, hard cap 32000. */
  maxTokens?: number;
  /** Max nodes expanded per hop. Default 6. */
  beamWidth?: number;
  /** Probability threshold to follow edges/children out of a node. Default 0.25. */
  traverseThreshold?: number;
  /** Probability threshold to open a node's body into the pack. Default 0.45. */
  openThreshold?: number;
  /** Probability threshold for early stopping between hops. Default 0.85. */
  doneThreshold?: number;
  /**
   * Seed hop 0 with nodes that match the goal's keywords (path, name and
   * description; bodies only where the actor can read them). Lets a walk from
   * a broad start reach a deep node. Default true.
   */
  seedWithSearch?: boolean;
  /** Include navigable: false companion files. Default false. */
  includeNonNavigable?: boolean;
}

export interface PackedNode {
  path: string;
  name: string;
  description: string;
  content: string;
  confidence: number;
  via?: string;
  /**
   * Typed links pointing at this node ("where is it used"), grouped here
   * instead of in `edges`. `total` counts every visible one; when `links` is
   * shorter, `more` gives the exact call for the full list.
   */
  incoming: IncomingLinks;
}

/** A packed node before its incoming links are attached. */
type OpenedNode = Omit<PackedNode, "incoming">;

export interface IncomingLink {
  from: string;
  linkType: string | null;
  description: string | null;
}

export interface IncomingLinks {
  total: number;
  links: IncomingLink[];
  more?: string;
}

export interface PackedEdge {
  from: string;
  to: string;
  linkType: string | null;
  description: string | null;
}

export interface FrontierSummary {
  path: string;
  name: string;
  description: string;
  confidence: number;
  via?: string;
}

export interface CoverageEntry {
  source: string;
  /**
   * Paths the decision model looked at from `source`. Paths only: the decision
   * model already read their descriptions, and repeating them would spend the
   * main model's context on nodes judged not relevant. Open one to see it.
   */
  inspected: string[];
}

export type StoppedReason =
  | "done"
  | "frontier_exhausted"
  | "max_hops"
  | "budget_reached";

export interface ContextPack {
  goal: string;
  start: string[];
  nodes: PackedNode[];
  /**
   * Typed links that do not point at a packed node: links out of packed nodes,
   * and links to and from runner-ups. Links into a packed node are in that
   * node's `incoming`. An endpoint missing from `nodes` was not opened.
   */
  edges: PackedEdge[];
  /** Links left out of `edges` by the cap. Non-zero means `edges` is partial. */
  edgesOmitted: number;
  runnerUps: FrontierSummary[];
  coverage: {
    hopsRun: number;
    nodesInspected: number;
    /** Inspected nodes left out of `bySource` by the listing cap. */
    inspectedOmitted: number;
    /** Candidates the per-hop cap dropped that were never inspected later. */
    frontierDropped: number;
    jevCalls: number;
    stoppedReason: StoppedReason;
    /** The final ranking ran: candidates were read again with body excerpts and compared. */
    finalRankRan: boolean;
    /**
     * Set when the final ranking ran: false when no candidate looked like it
     * holds what the goal needs, so no body was opened.
     */
    answerFound?: boolean;
    bySource: CoverageEntry[];
  };
}

// Defaults & hard caps
const DEFAULT_MAX_HOPS = 3;
const HARD_MAX_HOPS = 6;
const DEFAULT_MAX_NODES = 8;
const HARD_MAX_NODES = 20;
const DEFAULT_MAX_TOKENS = 8_000;
const HARD_MAX_TOKENS = 32_000;
const MIN_MAX_TOKENS = 500;
const DEFAULT_BEAM_WIDTH = 6;
const DEFAULT_TRAVERSE_THRESHOLD = 0.25;
const DEFAULT_OPEN_THRESHOLD = 0.45;
const DEFAULT_DONE_THRESHOLD = 0.85;
const HIGH_WALK_VETO = 0.75;
const MAX_FRONTIER_PER_HOP = 40;
const MAX_SEARCH_SEEDS = 5;
const MAX_RUNNER_UPS = 15;
/** Shared budget for `edges` plus every packed node's `incoming.links`. */
const MAX_EDGES = 60;
/** Incoming links listed per packed node before `more` takes over. */
const MAX_INCOMING_PER_NODE = 15;
const MAX_COVERAGE_ITEMS = 50;
/** Candidates read again with body excerpts in the final ranking. */
const FINAL_POOL = 20;
/** Total excerpt per final question; split across the candidates. */
const FINAL_EXCERPT_BUDGET = 40_000;
const FINAL_MIN_EXCERPT = 600;
const FINAL_MAX_EXCERPT = 2_400;
/** A candidate below this "holds what the goal needs" probability is not opened. */
const FIT_THRESHOLD = 0.3;
/** Choice probability at which one body is enough. */
const SURE_THRESHOLD = 0.8;
/** Bodies opened when the Choice is not sure. */
const OPEN_WHEN_UNSURE = 3;

interface FrontierCandidate {
  path: string;
  name: string;
  description: string;
  via: string;
  source: string;
  priority: number; // lower sorts first when capping frontier batch
  alreadyExpanded: boolean;
}

interface SelectedEntry {
  path: string;
  name: string;
  description: string;
  confidence: number;
  via: string;
}


/**
 * Walk a Spandrel `GraphStore` starting at `options.start` to assemble a
 * grounded `ContextPack` for `options.goal` in one caller-facing operation.
 */
export async function collectContext(
  store: GraphStore,
  policy: AccessPolicy,
  actor: Actor,
  provider: DecisionProvider,
  options: CollectContextOptions,
): Promise<ContextPack> {
  const goal = options.goal.trim();
  const startPaths = normalizeStartPaths(options.start);

  const maxHops = clampInt(options.maxHops ?? DEFAULT_MAX_HOPS, 1, HARD_MAX_HOPS);
  const maxNodes = clampInt(options.maxNodes ?? DEFAULT_MAX_NODES, 1, HARD_MAX_NODES);
  const maxTokens = clampInt(options.maxTokens ?? DEFAULT_MAX_TOKENS, MIN_MAX_TOKENS, HARD_MAX_TOKENS);
  const beamWidth = clampInt(options.beamWidth ?? DEFAULT_BEAM_WIDTH, 1, 20);
  const traverseThreshold = options.traverseThreshold ?? DEFAULT_TRAVERSE_THRESHOLD;
  const openThreshold = options.openThreshold ?? DEFAULT_OPEN_THRESHOLD;
  const doneThreshold = options.doneThreshold ?? DEFAULT_DONE_THRESHOLD;
  const seedWithSearch = options.seedWithSearch ?? true;
  const includeNonNavigable = options.includeNonNavigable ?? false;

  const evaluated = new Set<string>();
  const expanded = new Set<string>();
  const selected = new Map<string, SelectedEntry>();
  const runnerUpPool = new Map<string, FrontierSummary>();
  const coverageMap = new Map<string, string[]>();
  let coverageCount = 0;
  const droppedByCap = new Set<string>();

  function capFrontier(map: Map<string, FrontierCandidate>): FrontierCandidate[] {
    const kept = rankAndCapFrontier(map, MAX_FRONTIER_PER_HOP);
    if (kept.length < map.size) {
      const keptPaths = new Set(kept.map((c) => c.path));
      for (const p of map.keys()) if (!keptPaths.has(p)) droppedByCap.add(p);
    }
    return kept;
  }

  function recordCoverage(c: FrontierCandidate): void {
    if (coverageCount >= MAX_COVERAGE_ITEMS) return;
    let bucket = coverageMap.get(c.source);
    if (!bucket) {
      bucket = [];
      coverageMap.set(c.source, bucket);
    }
    bucket.push(c.path);
    coverageCount++;
  }

  async function canReadLevel(nodePath: string, minLevel: "exists" | "description" | "content"): Promise<boolean> {
    const node = await store.getNode(nodePath);
    if (!node) return false;
    const level = policy.resolveLevel(actor, nodePath, node.frontmatter);
    return accessLevelAtLeast(level, minLevel);
  }

  async function expandNeighbors(
    sourcePath: string,
    targetMap: Map<string, FrontierCandidate>,
  ): Promise<void> {
    if (expanded.has(sourcePath)) return;
    if (!(await canReadLevel(sourcePath, "description"))) return;
    expanded.add(sourcePath);

    const nav = await resolveNavigate(store, sourcePath, undefined, undefined, {
      includeNonNavigable,
    });
    if (!nav) return;

    const neighborMap = await store.getNodes(nav.neighbors.map((n) => n.path));
    for (const n of nav.neighbors) {
      if (evaluated.has(n.path)) continue;
      const targetNode = neighborMap.get(n.path);
      if (!targetNode) continue;
      if (!includeNonNavigable && !isNavigable(targetNode)) continue;
      const level = policy.resolveLevel(actor, n.path, targetNode.frontmatter);
      if (!accessLevelAtLeast(level, "description")) continue;
      // An inline body link and its anchor text come from the linking node's
      // body, so they are followed only where that body is readable.
      if (n.linkType === INLINE_MENTION_LINK_TYPE) {
        const bodyHolder = n.relation === "incoming" ? n.path : sourcePath;
        if (!(await canReadLevel(bodyHolder, "content"))) continue;
      }

      const via = formatVia(sourcePath, n);
      const priority = n.relation === "child" ? 2 : 1; // typed links before children

      const existing = targetMap.get(n.path);
      if (!existing || priority < existing.priority) {
        targetMap.set(n.path, {
          path: targetNode.path,
          name: targetNode.name,
          description: targetNode.description,
          via,
          source: sourcePath,
          priority,
          alreadyExpanded: expanded.has(targetNode.path),
        });
      }
    }
  }

  // --- Hop 0 seed: start nodes + immediate neighbors + optional search seeds ---
  const seedMap = new Map<string, FrontierCandidate>();

  for (const sp of startPaths) {
    const node = await store.getNode(sp);
    if (!node) continue;
    const level = policy.resolveLevel(actor, sp, node.frontmatter);
    if (!accessLevelAtLeast(level, "description")) continue;

    // Expand start immediately so hop 0 sees both the start node and its 1-hop neighborhood.
    await expandNeighbors(sp, seedMap);

    seedMap.set(sp, {
      path: node.path,
      name: node.name,
      description: node.description,
      via: "start",
      source: "start",
      priority: 0,
      alreadyExpanded: true,
    });
  }

  if (seedWithSearch && goal.length > 0) {
    const seeds = await keywordSeeds(store, policy, actor, goal, includeNonNavigable);
    let added = 0;
    for (const node of seeds) {
      if (added >= MAX_SEARCH_SEEDS) break;
      if (seedMap.has(node.path)) continue;
      seedMap.set(node.path, {
        path: node.path,
        name: node.name,
        description: node.description,
        via: "search-seed",
        source: "search",
        // Seeds rank with typed links, so a large start neighborhood can't cap them out.
        priority: 1,
        alreadyExpanded: expanded.has(node.path),
      });
      added++;
    }
  }

  let frontier = capFrontier(seedMap);
  let hopsRun = 0;
  let jevCalls = 0;
  let stoppedReason: StoppedReason = "frontier_exhausted";

  // --- Guided hop loop ---
  let hopLimit = maxHops;
  for (let hop = 0; hop < hopLimit; hop++) {
    const batch = frontier.filter((c) => !evaluated.has(c.path));
    if (batch.length === 0) {
      stoppedReason = "frontier_exhausted";
      break;
    }

    hopsRun++;

    // Each question names its candidate in full, so the model never has to
    // look one up by position in a shared list. Question ids are not sent.
    const questions: Record<string, DecisionQuestion> = {};
    for (let i = 0; i < batch.length; i++) {
      const c = batch[i];
      const about = describeCandidate(c);
      questions[`open_${i}`] = {
        type: "noul",
        instructions:
          `Should we open ${c.path} and include its full content in the context pack for the goal? ${about}`,
      };
      if (!c.alreadyExpanded) {
        questions[`walk_${i}`] = {
          type: "noul",
          instructions:
            `Should we follow children, outgoing links, or incoming backlinks from ${c.path} to find more nodes needed for the goal? ` +
            `Answer yes for hubs, collections, or bridge nodes even if we don't need to open their own body. ${about}`,
        };
      }
    }

    const askDone = batch.some((c) => !c.alreadyExpanded);
    if (askDone) {
      questions.__done = {
        type: "noul",
        instructions:
          `Comparing already_selected plus the relevant items in frontier against whether another hop beyond frontier is needed, ` +
          `will we have the complete best set of nodes for the goal after processing this frontier without expanding further?`,
      };
    }

    const state = {
      goal,
      already_selected: Array.from(selected.values()).map((s) => ({
        path: s.path,
        name: s.name,
        description: s.description,
      })),
      frontier: batch.map((c) => ({
        path: c.path,
        name: c.name,
        description: c.description,
        via: c.via,
      })),
    };

    const decision = await provider.decide({ state, questions });
    jevCalls++;

    // Score the entire frontier batch first (never short-circuit mid-hop).
    const expandCandidates: Array<{ path: string; score: number }> = [];

    for (let i = 0; i < batch.length; i++) {
      const c = batch[i];
      evaluated.add(c.path);
      recordCoverage(c);

      const openAns = decision.answers[`open_${i}`];
      const openProb = openAns?.type === "noul" ? openAns.probability : 0;

      if (openProb >= openThreshold) {
        const prev = selected.get(c.path);
        if (!prev || openProb > prev.confidence) {
          selected.set(c.path, {
            path: c.path,
            name: c.name,
            description: c.description,
            confidence: openProb,
            via: c.via,
          });
        }
        runnerUpPool.delete(c.path);
      } else if (!selected.has(c.path)) {
        const prev = runnerUpPool.get(c.path);
        if (!prev || openProb > prev.confidence) {
          runnerUpPool.set(c.path, {
            path: c.path,
            name: c.name,
            description: c.description,
            confidence: openProb,
            via: c.via,
          });
        }
      }

      if (!c.alreadyExpanded) {
        const walkAns = decision.answers[`walk_${i}`];
        const walkProb = walkAns?.type === "noul" ? walkAns.probability : 0;
        if (walkProb >= traverseThreshold && !expanded.has(c.path)) {
          expandCandidates.push({ path: c.path, score: walkProb });
        }
      }
    }

    // Between-hop stop checks
    if (expandCandidates.length === 0) {
      stoppedReason = "frontier_exhausted";
      break;
    }

    expandCandidates.sort((a, b) => b.score - a.score);
    const maxWalk = expandCandidates[0].score;
    const doneAns = askDone ? decision.answers.__done : undefined;
    const doneProb = doneAns?.type === "noul" ? doneAns.probability : 0;

    if (doneProb >= doneThreshold && maxWalk < HIGH_WALK_VETO && selected.size > 0) {
      stoppedReason = "done";
      break;
    }

    if (selected.size >= maxNodes * 2) {
      stoppedReason = "budget_reached";
      break;
    }

    if (hop === hopLimit - 1) {
      // An empty pack is the worst outcome for the main model: keep walking
      // while there is somewhere to go, up to the hard cap.
      if (selected.size === 0 && hopLimit < HARD_MAX_HOPS) {
        hopLimit++;
      } else {
        stoppedReason = "max_hops";
        break;
      }
    }

    // Expand top beamWidth nodes into next frontier
    const nextMap = new Map<string, FrontierCandidate>();
    for (const candidate of expandCandidates.slice(0, beamWidth)) {
      await expandNeighbors(candidate.path, nextMap);
    }
    frontier = capFrontier(nextMap);
  }

  // --- Final ranking: the walk's candidates judged side by side ---
  // The walk judged each candidate alone, from its description. Here the
  // strongest are read again with an excerpt of their body: one Choice question
  // weighs them against each other, and one Noul per candidate says whether it
  // holds anything the goal needs. Code then opens one body when the Choice is
  // sure, a few when it is not, and none when nothing fits.
  const pool: FrontierSummary[] = [...selected.values(), ...runnerUpPool.values()].sort(
    (a, b) => b.confidence - a.confidence || a.path.localeCompare(b.path),
  );
  const rankable: Array<{ entry: FrontierSummary; node: SpandrelNode }> = [];
  const unranked: FrontierSummary[] = [];
  for (const entry of pool) {
    const node = await store.getNode(entry.path);
    if (!node) continue;
    const level = policy.resolveLevel(actor, entry.path, node.frontmatter);
    // A description-only node can be listed but never opened or excerpted.
    if (accessLevelAtLeast(level, "content") && rankable.length < FINAL_POOL) rankable.push({ entry, node });
    else unranked.push(entry);
  }

  const toOpened = (r: { entry: FrontierSummary; node: SpandrelNode }, confidence: number): OpenedNode => ({
    path: r.node.path,
    name: r.node.name,
    description: r.node.description,
    content: r.node.content,
    confidence: round3(confidence),
    via: r.entry.via,
  });
  const summarize = (r: { entry: FrontierSummary }, confidence: number): FrontierSummary => ({
    ...r.entry,
    confidence: round3(confidence),
  });

  let packedNodes: OpenedNode[] = [];
  let listedRanked: FrontierSummary[] = [];
  let finalRankRan = false;
  let answerFound: boolean | undefined;

  const ranking = rankable.length > 0 ? await rankFinal(provider, goal, rankable.map((r) => r.node)) : null;
  if (rankable.length > 0) jevCalls++;

  if (ranking) {
    finalRankRan = true;
    const scored = rankable.map((r, i) => ({ r, p: ranking.choice[i], fits: ranking.fits[i] }));
    const fitting = scored.filter((s) => s.fits >= FIT_THRESHOLD).sort((a, b) => b.p - a.p || b.fits - a.fits);
    const rest = scored.filter((s) => s.fits < FIT_THRESHOLD).sort((a, b) => b.fits - a.fits);
    answerFound = fitting.length > 0;

    const want = fitting.length === 0 ? 0 : fitting[0].p >= SURE_THRESHOLD ? 1 : Math.min(OPEN_WHEN_UNSURE, maxNodes);
    let usedTokens = 0;
    const listedFirst: typeof scored = [];
    for (const s of fitting) {
      const tokens = estimateTokens(s.r.node.content);
      if (packedNodes.length < want && (usedTokens + tokens <= maxTokens || packedNodes.length === 0)) {
        packedNodes.push(toOpened(s.r, s.fits));
        usedTokens += tokens;
      } else {
        listedFirst.push(s);
      }
    }
    listedRanked = [...listedFirst, ...rest].map((s) => summarize(s.r, s.fits));
  } else {
    // No ranking (nothing readable, or the request failed): fall back to the
    // walk's own order, as many bodies as the budget allows.
    let usedTokens = 0;
    for (const r of rankable) {
      const tokens = estimateTokens(r.node.content);
      const opened = r.entry.confidence >= openThreshold && packedNodes.length < maxNodes &&
        (usedTokens + tokens <= maxTokens || packedNodes.length === 0);
      if (opened) {
        packedNodes.push(toOpened(r, r.entry.confidence));
        usedTokens += tokens;
      } else {
        listedRanked.push(summarize(r, r.entry.confidence));
      }
    }
  }

  // --- Listed candidates: ranked order first, then the walk's order ---
  const runnerUps = [...listedRanked, ...unranked.map((e) => summarize({ entry: e }, e.confidence))].slice(
    0,
    MAX_RUNNER_UPS,
  );

  const { edges, edgesOmitted, incoming } = await collectEdges(
    store,
    policy,
    actor,
    packedNodes.map((n) => n.path),
    runnerUps.map((r) => r.path),
  );
  const nodesWithIncoming: PackedNode[] = packedNodes.map((n) => ({
    ...n,
    incoming: incoming.get(n.path) ?? { total: 0, links: [] },
  }));

  const bySource: CoverageEntry[] = Array.from(coverageMap.entries()).map(([source, inspected]) => ({
    source,
    inspected,
  }));

  return {
    goal,
    start: startPaths,
    nodes: nodesWithIncoming,
    edges,
    edgesOmitted,
    runnerUps,
    coverage: {
      hopsRun,
      nodesInspected: evaluated.size,
      inspectedOmitted: evaluated.size - coverageCount,
      frontierDropped: Array.from(droppedByCap).filter((p) => !evaluated.has(p)).length,
      jevCalls,
      stoppedReason,
      finalRankRan,
      ...(answerFound === undefined ? {} : { answerFound }),
      bySource,
    },
  };
}

// --- Helpers -------------------------------------------------------------

/**
 * One request over the final candidates. The Choice is asked twice, with the
 * options in opposite orders, because the model leans toward the first option;
 * the two are averaged. Returns null if the request fails.
 */
async function rankFinal(
  provider: DecisionProvider,
  goal: string,
  nodes: SpandrelNode[],
): Promise<{ choice: number[]; fits: number[] } | null> {
  const excerptChars = clampInt(FINAL_EXCERPT_BUDGET / nodes.length, FINAL_MIN_EXCERPT, FINAL_MAX_EXCERPT);
  const option = (n: SpandrelNode) => ({
    name: n.name,
    description: n.description,
    content_excerpt: truncate(n.content, excerptChars),
  });
  const forward: Record<string, unknown> = {};
  for (const n of nodes) forward[n.path] = option(n);
  const reversed: Record<string, unknown> = {};
  for (const n of [...nodes].reverse()) reversed[n.path] = option(n);

  const instructions = "Which of these nodes holds the content that best answers the goal?";
  const questions: Record<string, DecisionQuestion> = {
    best: { type: "choice", instructions, criteria: forward },
    best_reversed: { type: "choice", instructions, criteria: reversed },
  };
  nodes.forEach((n, i) => {
    questions[`fits_${i}`] = {
      type: "noul",
      instructions:
        `Does ${n.path} hold information needed to answer the goal? Its name: ${n.name}. ` +
        `Its description: ${n.description} Its content begins: ${truncate(n.content, excerptChars)}`,
    };
  });

  let res: Awaited<ReturnType<DecisionProvider["decide"]>>;
  try {
    res = await provider.decide({ state: { goal }, questions });
  } catch {
    return null;
  }
  const probOf = (key: string, path: string): number => {
    const a = res.answers[key];
    return a?.type === "choice" ? a.probabilities[path] ?? 0 : 0;
  };
  return {
    choice: nodes.map((n) => (probOf("best", n.path) + probOf("best_reversed", n.path)) / 2),
    fits: nodes.map((_, i) => {
      const a = res.answers[`fits_${i}`];
      return a?.type === "noul" ? a.probability : 0;
    }),
  };
}

/**
 * Gather the links a reader needs to place the pack. Links into a packed node
 * are grouped on that node (`incoming`), so "where is X used?" is answered on X
 * with a count that shows whether the list is complete. Every other typed link
 * touching a packed node or runner-up goes in the flat `edges` list. Prose
 * `mentions` are skipped everywhere: they are links written in a body, so the
 * packed bodies already carry the ones between packed nodes.
 *
 * Both path lists arrive most-relevant first. Links are listed in that order
 * against one shared budget (`MAX_EDGES`), with at most
 * `MAX_INCOMING_PER_NODE` per node, so a busy hub low in the pack cannot crowd
 * out links on the nodes that matter. `incoming.total` always counts every
 * visible link, listed or not.
 */
async function collectEdges(
  store: GraphStore,
  policy: AccessPolicy,
  actor: Actor,
  packedPaths: string[],
  runnerUpPaths: string[],
): Promise<{ edges: PackedEdge[]; edgesOmitted: number; incoming: Map<string, IncomingLinks> }> {
  const packed = new Set(packedPaths);
  const relevance = new Map([...packedPaths, ...runnerUpPaths].map((p, i) => [p, i]));
  const rankOf = (e: { from: string; to: string }) =>
    Math.min(relevance.get(e.from) ?? Infinity, relevance.get(e.to) ?? Infinity);

  const candidates = (await store.getEdges({ type: "link" })).filter((e) => {
    // A prose mention is a link in its source's body. Between packed nodes the
    // body is already in the pack, so listing it again only spends context.
    if (e.linkType === INLINE_MENTION_LINK_TYPE) return false;
    if (packed.has(e.from) && packed.has(e.to)) return true;
    return !!e.linkType && rankOf(e) !== Infinity;
  });

  const endpoints = await store.getNodes([...new Set(candidates.flatMap((e) => [e.from, e.to]))]);
  const visible = (p: string): boolean => {
    const node = endpoints.get(p);
    return !!node && accessLevelAtLeast(policy.resolveLevel(actor, p, node.frontmatter), "exists");
  };

  const seen = new Set<string>();
  const ranked: Array<{ edge: PackedEdge; rank: number }> = [];
  for (const e of candidates) {
    const key = `${e.from}|${e.to}|${e.linkType ?? ""}|${e.description ?? ""}`;
    if (seen.has(key) || !visible(e.from) || !visible(e.to)) continue;
    seen.add(key);
    ranked.push({
      edge: {
        from: e.from,
        to: e.to,
        linkType: e.linkType ?? null,
        description: e.description ?? null,
      },
      // Into a packed node: ranked by that node, since it is listed there.
      rank: packed.has(e.to) ? relevance.get(e.to)! : rankOf(e),
    });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.edge.from.localeCompare(b.edge.from));

  const incoming = new Map<string, IncomingLinks>(
    packedPaths.map((p) => [p, { total: 0, links: [] }]),
  );
  const edges: PackedEdge[] = [];
  let listed = 0;
  let edgesOmitted = 0;
  for (const { edge } of ranked) {
    const group = incoming.get(edge.to);
    if (group) {
      group.total++;
      if (listed < MAX_EDGES && group.links.length < MAX_INCOMING_PER_NODE) {
        group.links.push({ from: edge.from, linkType: edge.linkType, description: edge.description });
        listed++;
      }
    } else if (listed < MAX_EDGES) {
      edges.push(edge);
      listed++;
    } else {
      edgesOmitted++;
    }
  }
  for (const [p, group] of incoming) setIncomingMore(p, group);

  return { edges, edgesOmitted, incoming };
}

/** Set or clear `more` so it is present exactly when `links` is partial. */
export function setIncomingMore(path: string, group: IncomingLinks): void {
  if (group.links.length < group.total) {
    group.more = `get_references('${path.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}', 'incoming')`;
  } else {
    delete group.more;
  }
}

const STOPWORDS = new Set(
  ("about all also and any are because been being between both but can could did does each " +
   "every explain find for from give had has have how into its list more most name not now " +
   "only our right should show some such tell than that the their them then there these they " +
   "this those was were what when where which who why will with would your matter actively")
    .split(" "),
);

/** Lowercased keywords from a natural-language goal, lightly stemmed. */
export function goalTerms(goal: string): string[] {
  const words = goal.toLowerCase().match(/[a-z0-9][a-z0-9-]*/g) ?? [];
  const terms = new Set<string>();
  for (const w of words) {
    if (w.length < 3 || STOPWORDS.has(w)) continue;
    terms.add(w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
  }
  return [...terms];
}

/**
 * Nodes matching the goal's keywords, best first. Path, name and description
 * count for any node the actor can describe; the body counts only where the
 * actor can read it, so a seed never reveals what a hidden body contains.
 * Goals with several keywords need at least two to match.
 */
async function keywordSeeds(
  store: GraphStore,
  policy: AccessPolicy,
  actor: Actor,
  goal: string,
  includeNonNavigable: boolean,
): Promise<SpandrelNode[]> {
  const terms = goalTerms(goal);
  if (terms.length === 0) return [];
  const minMatched = Math.min(2, terms.length);

  const scored: Array<{ node: SpandrelNode; matched: number; score: number }> = [];
  for (const node of await store.getAllNodes()) {
    if (!includeNonNavigable && !isNavigable(node)) continue;
    const level = policy.resolveLevel(actor, node.path, node.frontmatter);
    if (!accessLevelAtLeast(level, "description")) continue;

    const meta = `${node.path} ${node.name} ${node.description}`.toLowerCase();
    const body = accessLevelAtLeast(level, "content") ? node.content.toLowerCase() : "";
    let matched = 0;
    let score = 0;
    for (const t of terms) {
      if (meta.includes(t)) {
        matched++;
        score += 2;
      } else if (body.includes(t)) {
        matched++;
        score += 1;
      }
    }
    if (matched >= minMatched) scored.push({ node, matched, score });
  }

  scored.sort((a, b) => b.matched - a.matched || b.score - a.score || a.node.path.localeCompare(b.node.path));
  return scored.map((s) => s.node);
}

function normalizeStartPaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let p = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
    if (!seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out.length > 0 ? out : ["/"];
}

function formatVia(
  sourcePath: string,
  n: {
    path: string;
    relation: "child" | "outgoing" | "incoming";
    linkType: string | null;
    linkDescription: string | null;
  },
): string {
  if (n.relation === "child") {
    return `${sourcePath} —[child]→ ${n.path}`;
  }
  const typePart = n.linkType ? `:${n.linkType}` : "";
  const descPart = n.linkDescription ? `: ${n.linkDescription}` : "";
  return `${sourcePath} —[${n.relation}${typePart}${descPart}]→ ${n.path}`;
}

function describeCandidate(c: { name: string; description: string; via: string }): string {
  const desc = c.description ? ` Its description: ${c.description}` : "";
  return `Its name: ${c.name}.${desc} How we reached it: ${c.via}.`;
}

function rankAndCapFrontier(
  map: Map<string, FrontierCandidate>,
  cap: number,
): FrontierCandidate[] {
  return Array.from(map.values())
    .sort((a, b) => a.priority - b.priority || a.path.localeCompare(b.path))
    .slice(0, cap);
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(0, maxChars - 1)) + "…";
}

function clampInt(n: number, min: number, max: number): number {
  const rounded = Math.round(n);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
