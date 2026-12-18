/**
 * Pair judge — impact #5 (judged missing links), #6 (duplicates),
 * #7 (pair-level content conflicts).
 *
 * Spec: `specs/2026-12-18-jev-graph-judges.md` § 4. One `CandidatePair` is one
 * object, so every judgment about it — should-link in both directions, link
 * type in both directions with companion Nouls, same entity, contradiction —
 * goes in ONE request. Questions are asked speculatively: the should-link
 * questions are asked even for already-linked pairs, and `interpret` simply
 * ignores them there.
 *
 * Wording and thresholds: `./questions/pair.ts`. This file holds the state
 * builder and the truth table.
 *
 * ## Truth table (R = "X refers to what Y describes", N = "someone acting on
 * X would need Y"; each read as yes / unsettled / no)
 *
 * Duplicate:  same_entity yes → `duplicate_node` (path a, names b).
 *             unsettled / no  → nothing.
 * Conflict:   contradictory_facts yes → `content_conflict` (path a, names b).
 *             unsettled / no          → nothing. Independent of duplicate.
 * Missing link, per direction X → Y, only when `!pair.linked` and the pair
 * was not judged a duplicate (the fix for a duplicate is a merge, not a link):
 *
 *               N yes   N unsettled   N no
 *   R yes       warn    warn          —
 *   R unsettled warn    —             —
 *   R no        —       —             —
 *
 * Both directions can warn; each warning's path is its source node.
 * Suggested type (only when a direction warns and the graph declares types):
 *   fits yes       → name the type (Choice top option; the single type when
 *                    only one is declared).
 *   fits no        → say no declared type fits.
 *   fits unsettled → no suggestion.
 */

import type { ValidationWarning } from "../../compiler/types.js";
import type { DecisionAnswer, DecisionRequest, DecisionResponse } from "../../traversal/decision-provider.js";
import { readNoul, runJudge, type NoulReading } from "./run.js";
import type { CandidatePair, JudgeGraph, JudgeRunOptions, JudgeRunResult, ObjectJudge } from "./types.js";
import {
  PAIR_BODY_EXCERPT_CHARS,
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

const TRUNCATION_MARK = "[…]";

/**
 * Cut `body` at paragraph boundaries so the result stays under `budget`
 * characters. Whole paragraphs are kept in order; when even the first
 * paragraph is over budget it is cut at the last sentence (or word) boundary
 * under budget. A truncated excerpt ends with `[…]` so the reader knows text
 * was dropped. Local helper: a shared `excerpt.ts` is being built separately.
 */
export function pairBodyExcerpt(body: string, budget = PAIR_BODY_EXCERPT_CHARS): string {
  const text = body.trim();
  if (text.length <= budget) return text;
  const room = Math.max(0, budget - TRUNCATION_MARK.length - 2);
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const kept: string[] = [];
  let used = 0;
  for (const p of paragraphs) {
    const cost = (kept.length ? 2 : 0) + p.length;
    if (used + cost > room) break;
    kept.push(p);
    used += cost;
  }
  if (kept.length === 0) {
    const head = paragraphs[0].slice(0, room);
    const sentenceEnd = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
    const wordEnd = head.lastIndexOf(" ");
    const cut = sentenceEnd > room / 2 ? sentenceEnd + 1 : wordEnd > 0 ? wordEnd : room;
    kept.push(head.slice(0, cut).trimEnd());
  }
  return `${kept.join("\n\n")}\n\n${TRUNCATION_MARK}`;
}

function nodeState(graph: JudgeGraph, path: string): PairNodeState | null {
  const node = graph.nodes.get(path);
  if (!node) return null;
  const state: PairNodeState = { path: node.path, name: node.name, description: node.description };
  const excerpt = pairBodyExcerpt(node.content ?? "");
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

export function buildPairState(pair: CandidatePair, graph: JudgeGraph): PairState | null {
  const a = nodeState(graph, pair.a);
  const b = nodeState(graph, pair.b);
  if (!a || !b) return null;
  const state: PairState = { a, b };
  const types = declaredTypes(graph);
  if (types.size > 0) {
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
  if (refers === "yes") return needs !== "no";
  if (refers === "unsettled") return needs === "yes";
  return false;
}

const fmt = (p: number) => p.toFixed(2);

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
    return { state, questions: pairQuestions(declaredTypes(graph)) };
  },

  interpret(pair, res, graph): ValidationWarning[] {
    const out: ValidationWarning[] = [];

    const same = noul(res, PAIR_Q.sameEntity);
    if (same.reading === "yes") {
      out.push({
        path: pair.a,
        type: "duplicate_node",
        message: `[duplicate_node.judged] ${pair.a} and ${pair.b} appear to describe the same thing (p=${fmt(same.p)}); consider merging them.`,
      });
    }

    const conflict = noul(res, PAIR_Q.contradict);
    if (conflict.reading === "yes") {
      out.push({
        path: pair.a,
        type: "content_conflict",
        message: `[content_conflict.judged] ${pair.a} and ${pair.b} appear to state contradictory facts about the same subject (p=${fmt(conflict.p)}).`,
      });
    }

    if (pair.linked || same.reading === "yes") return out;

    const types = declaredTypes(graph);
    const directions = [
      { from: pair.a, to: pair.b, refers: PAIR_Q.aRefersB, needs: PAIR_Q.aNeedsB, type: PAIR_Q.typeAB, fits: PAIR_Q.typeABFits },
      { from: pair.b, to: pair.a, refers: PAIR_Q.bRefersA, needs: PAIR_Q.bNeedsA, type: PAIR_Q.typeBA, fits: PAIR_Q.typeBAFits },
    ];
    for (const d of directions) {
      const refers = noul(res, d.refers);
      const needs = noul(res, d.needs);
      if (!shouldLink(refers.reading, needs.reading)) continue;

      let suggestion = "";
      if (types.size > 0) {
        const fits = noul(res, d.fits);
        if (fits.reading === "yes") {
          const stem = types.size === 1 ? [...types.keys()][0] : choice(res, d.type);
          suggestion = ` Suggested type: ${stem}.`;
        } else if (fits.reading === "no") {
          suggestion = " No declared link type clearly fits.";
        }
      }

      out.push({
        path: d.from,
        type: "missing_link",
        message:
          `[missing_link.judged] ${d.from} → ${d.to}: ${d.from} refers to what ${d.to} describes ` +
          `(p=${fmt(refers.p)}) and a reader acting on it would need it (p=${fmt(needs.p)}), but no link exists.${suggestion}`,
      });
    }
    return out;
  },
};

/** Run the pair judge over candidate pairs: one Jev request per pair. */
export function judgePairs(
  pairs: Iterable<CandidatePair>,
  graph: JudgeGraph,
  opts: JudgeRunOptions,
): Promise<JudgeRunResult> {
  return runJudge(pairJudge, pairs, graph, opts);
}
