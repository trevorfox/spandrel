/**
 * Pair judge — impact #5 (judged missing links), #6 (duplicates),
 * #7 (pair-level content conflicts).
 *
 * Spec: `specs/2026-12-18-jev-graph-judges.md` § 4. One `CandidatePair` is one
 * object, so every judgment about it — should-link in both directions, link
 * type in both directions with companion Nouls, same entity, contradiction —
 * goes in ONE request. For an already-linked pair code knows before the
 * request that no missing-link warning can follow, so the should-link and
 * link-type questions (and `link_types` state) are left out; duplicate and
 * conflict are still asked.
 *
 * Body excerpts are chosen by the rare terms the two nodes share (see
 * `sharedTerms`), not just the leading paragraphs: a contradiction sits where
 * both nodes talk about the same specifics, which can be deep in a long body.
 *
 * Wording and thresholds: `./questions/pair.ts`. This file holds the state
 * builder and the truth table.
 *
 * ## Truth table (R = "X refers to what Y describes", N = "someone acting on
 * X would need Y"; each read as yes / unsettled / no)
 *
 * Duplicate:  same_subject yes AND one_page_redundant yes → `duplicate_node`
 *             (path a, names b). Any other combination → nothing: a pair on
 *             one subject where each page has its own job is not a duplicate.
 * Conflict:   contradictory_facts yes → `content_conflict` (path a, names b).
 *             unsettled / no          → nothing. Independent of duplicate.
 * Missing link, per direction X → Y, only when `!pair.linked` and the pair
 * was not judged a duplicate (the fix for a duplicate is a merge, not a link):
 *
 *               N yes   N unsettled   N no
 *   R yes       warn    warn          warn
 *   R unsettled warn    —             —
 *   R no        —       —             —
 *
 * Relevance (R) decides. Need never vetoes: whoever walks the graph decides
 * from the link description whether to follow it. N only rescues an unsettled R.
 * One warning per pair, in the direction with the higher R (backlinks cover
 * the reverse). Its path is the source node and its `score` is R, which
 * `rankMissingLinks` sorts and caps by.
 * Access (`graph.access`, see `./access.ts`): a direction the policy blocks is
 * never suggested. The other direction is offered only when it qualifies by the
 * table above on its own answers. When the blocked direction was the better of
 * the two, the pair counts once in `heldByAccess`, whether or not the other
 * direction took its place. Duplicate and conflict ignore access.
 * Suggested type (only when a direction warns and the graph declares types):
 *   fits yes       → name the type (Choice top option; the single type when
 *                    only one is declared).
 *   fits no        → say no declared type fits.
 *   fits unsettled → no suggestion.
 */

import type { ValidationWarning } from "../../compiler/types.js";
import type { DecisionAnswer, DecisionRequest, DecisionResponse } from "../../traversal/decision-provider.js";
import { tokenize } from "./candidates.js";
import { excerptByTerms } from "./excerpt.js";
import { readNoul, runJudge, type NoulReading } from "./run.js";
import type { CandidatePair, JudgeGraph, JudgeRunOptions, JudgeRunResult, ObjectJudge } from "./types.js";
import {
  PAIR_BODY_EXCERPT_CHARS,
  PAIR_MAX_SHARED_TERMS,
  PAIR_NOUL_NO,
  PAIR_NOUL_YES,
  PAIR_Q,
  linkTypeDescription,
  pairQuestions,
} from "./questions/pair.js";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export interface PairNodeState {
  path: string;
  name: string;
  description: string;
  /** Omitted when the node has no body. */
  body_excerpt?: string;
}

export interface PairState {
  a: PairNodeState;
  b: PairNodeState;
  /** Declared link types (stem → description). Omitted when none declared. */
  link_types?: Record<string, string>;
}

/** Document frequency of each term across the graph, cached per graph. */
const dfCache = new WeakMap<JudgeGraph["nodes"], Map<string, number>>();

function nodeTerms(node: { name: string; description: string; content: string }): Set<string> {
  return new Set(tokenize(`${node.name}\n${node.description}\n${node.content ?? ""}`));
}

function documentFrequency(graph: JudgeGraph): Map<string, number> {
  let df = dfCache.get(graph.nodes);
  if (!df) {
    df = new Map();
    for (const node of graph.nodes.values()) {
      for (const t of nodeTerms(node)) df.set(t, (df.get(t) ?? 0) + 1);
    }
    dfCache.set(graph.nodes, df);
  }
  return df;
}

/**
 * Terms both nodes use, rarest in the graph first (ties alphabetical), capped.
 * These are the specifics — names, figures, dates — the pair has in common.
 */
export function sharedTerms(aPath: string, bPath: string, graph: JudgeGraph, max = PAIR_MAX_SHARED_TERMS): string[] {
  const a = graph.nodes.get(aPath);
  const b = graph.nodes.get(bPath);
  if (!a || !b) return [];
  const bTerms = nodeTerms(b);
  const df = documentFrequency(graph);
  return [...nodeTerms(a)]
    .filter((t) => bTerms.has(t))
    .sort((x, y) => (df.get(x) ?? 0) - (df.get(y) ?? 0) || x.localeCompare(y))
    .slice(0, max);
}

function nodeState(graph: JudgeGraph, path: string, terms: string[]): PairNodeState | null {
  const node = graph.nodes.get(path);
  if (!node) return null;
  const state: PairNodeState = { path: node.path, name: node.name, description: node.description };
  const excerpt = excerptByTerms(node.content ?? "", terms, PAIR_BODY_EXCERPT_CHARS);
  if (excerpt) state.body_excerpt = excerpt;
  return state;
}

function declaredTypes(graph: JudgeGraph): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  for (const [stem, info] of [...graph.linkTypes].sort(([x], [y]) => x.localeCompare(y))) {
    out.set(stem, info.description);
  }
  return out;
}

/** Which directions the access policy lets us suggest. Both, when there is no policy. */
function mayLink(pair: CandidatePair, graph: JudgeGraph): { ab: boolean; ba: boolean } {
  const a = graph.nodes.get(pair.a);
  const b = graph.nodes.get(pair.b);
  if (!graph.access || !a || !b) return { ab: true, ba: true };
  return { ab: graph.access.allowsLink(a, b), ba: graph.access.allowsLink(b, a) };
}

export function buildPairState(pair: CandidatePair, graph: JudgeGraph): PairState | null {
  const terms = sharedTerms(pair.a, pair.b, graph);
  const a = nodeState(graph, pair.a, terms);
  const b = nodeState(graph, pair.b, terms);
  if (!a || !b) return null;
  const state: PairState = { a, b };
  const types = declaredTypes(graph);
  const may = mayLink(pair, graph);
  if (!pair.linked && types.size > 0 && (may.ab || may.ba)) {
    state.link_types = Object.fromEntries(
      [...types].map(([stem, d]) => [stem, linkTypeDescription(stem, d)]),
    );
  }
  return state;
}

// ---------------------------------------------------------------------------
// Answer reading (a missing or mistyped answer is an error, not a "no")
// ---------------------------------------------------------------------------

function answer(res: DecisionResponse, id: string): DecisionAnswer {
  const a = res.answers[id];
  if (!a) throw new Error(`pair judge: missing answer "${id}"`);
  return a;
}

function noul(res: DecisionResponse, id: string): { reading: NoulReading; p: number } {
  const a = answer(res, id);
  if (a.type !== "noul") throw new Error(`pair judge: answer "${id}" is ${a.type}, expected noul`);
  return { reading: readNoul(a.probability, PAIR_NOUL_YES, PAIR_NOUL_NO), p: a.probability };
}

function choice(res: DecisionResponse, id: string): string {
  const a = answer(res, id);
  if (a.type !== "choice") throw new Error(`pair judge: answer "${id}" is ${a.type}, expected choice`);
  return a.choice;
}

/** Truth table for one should-link direction (see file header). */
export function shouldLink(refers: NoulReading, needs: NoulReading): boolean {
  if (refers === "yes") return true;
  if (refers === "unsettled") return needs === "yes";
  return false;
}

const fmt = (p: number) => p.toFixed(2);

function isDuplicate(res: DecisionResponse): boolean {
  return noul(res, PAIR_Q.sameSubject).reading === "yes" && noul(res, PAIR_Q.redundant).reading === "yes";
}

/** Directions worth a link, most relevant first, each marked with whether access allows it. */
function linkDirections(pair: CandidatePair, res: DecisionResponse, graph: JudgeGraph) {
  // The fix for a duplicate is a merge, not a link.
  if (pair.linked || isDuplicate(res)) return [];
  const may = mayLink(pair, graph);
  return [
    { from: pair.a, to: pair.b, allowed: may.ab, refers: PAIR_Q.aRefersB, needs: PAIR_Q.aNeedsB, type: PAIR_Q.typeAB, fits: PAIR_Q.typeABFits },
    { from: pair.b, to: pair.a, allowed: may.ba, refers: PAIR_Q.bRefersA, needs: PAIR_Q.bNeedsA, type: PAIR_Q.typeBA, fits: PAIR_Q.typeBAFits },
  ]
    .map((d) => ({ ...d, r: noul(res, d.refers), n: noul(res, d.needs) }))
    .filter((d) => shouldLink(d.r.reading, d.n.reading))
    .sort((x, y) => y.r.p - x.r.p);
}

// ---------------------------------------------------------------------------
// Judge
// ---------------------------------------------------------------------------

export const pairJudge: ObjectJudge<CandidatePair> = {
  kind: "pair",

  objectId(pair) {
    return `${pair.a} <-> ${pair.b}`;
  },

  buildRequest(pair, graph): DecisionRequest | null {
    if (pair.a === pair.b) return null;
    const state = buildPairState(pair, graph);
    if (!state) return null;
    return { state, questions: pairQuestions(declaredTypes(graph), { linked: pair.linked, mayLink: mayLink(pair, graph) }) };
  },

  interpret(pair, res, graph): ValidationWarning[] {
    const out: ValidationWarning[] = [];

    const same = noul(res, PAIR_Q.sameSubject);
    const redundant = noul(res, PAIR_Q.redundant);
    if (isDuplicate(res)) {
      out.push({
        path: pair.a,
        type: "duplicate_node",
        subkind: "judged",
        relatedPath: pair.b,
        message:
          `[duplicate_node.judged] ${pair.a} and ${pair.b} are about the same thing (p=${fmt(same.p)}) ` +
          `and one repeats the other (p=${fmt(redundant.p)}); merge them, or leave them if the overlap is intended.`,
      });
    }

    const conflict = noul(res, PAIR_Q.contradict);
    if (conflict.reading === "yes") {
      out.push({
        path: pair.a,
        type: "content_conflict",
        subkind: "judged",
        relatedPath: pair.b,
        message: `[content_conflict.judged] ${pair.a} and ${pair.b} appear to state contradictory facts about the same subject (p=${fmt(conflict.p)}).`,
      });
    }

    const types = declaredTypes(graph);
    const d = linkDirections(pair, res, graph).find((x) => x.allowed);
    if (d) {
      let suggestion = "";
      let linkType: string | undefined;
      if (types.size > 0) {
        const fits = noul(res, d.fits);
        if (fits.reading === "yes") {
          linkType = types.size === 1 ? [...types.keys()][0] : choice(res, d.type);
          suggestion = ` Suggested type: ${linkType}.`;
        } else if (fits.reading === "no") {
          suggestion = " No declared link type clearly fits.";
        }
      }

      out.push({
        path: d.from,
        type: "missing_link",
        subkind: "judged",
        relatedPath: d.to,
        ...(linkType && { linkType }),
        score: d.r.p,
        message:
          `[missing_link.judged] ${d.from} → ${d.to}: ${d.from} refers to what ${d.to} describes ` +
          `(relevance ${fmt(d.r.p)}), but no link exists.${suggestion}`,
      });
    }
    return out;
  },

  heldByAccess(pair, res, graph) {
    const best = linkDirections(pair, res, graph)[0];
    return best && !best.allowed ? 1 : 0;
  },
};

/** Default most missing-link suggestions per source page. */
export const DEFAULT_MAX_LINKS_PER_PAGE = 3;

/**
 * One worklist of scored `missing_link` warnings, most relevant first, keeping
 * at most `perPage` per source page. `held` counts what the cap left out.
 */
export function rankMissingLinks(
  links: ValidationWarning[],
  perPage = DEFAULT_MAX_LINKS_PER_PAGE,
): { kept: ValidationWarning[]; held: number } {
  const sorted = [...links].sort(
    (x, y) => (y.score ?? 0) - (x.score ?? 0) || x.path.localeCompare(y.path) || x.message.localeCompare(y.message),
  );
  const used = new Map<string, number>();
  const kept = sorted.filter((w) => {
    const n = used.get(w.path) ?? 0;
    used.set(w.path, n + 1);
    return n < perPage;
  });
  return { kept, held: sorted.length - kept.length };
}

/** Run the pair judge over candidate pairs: one Jev request per pair. */
export function judgePairs(
  pairs: Iterable<CandidatePair>,
  graph: JudgeGraph,
  opts: JudgeRunOptions,
): Promise<JudgeRunResult> {
  return runJudge(pairJudge, pairs, graph, opts);
}
