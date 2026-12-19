/**
 * Pair judge — question wording, ids and thresholds.
 *
 * Every word sent to Jev about a candidate pair lives here (spec rule 3).
 * The truth table that reads the answers lives in `../pairs.ts`.
 *
 * State shape the questions refer to (built in `../pairs.ts`):
 *
 *   a:          { path, name, description, body_excerpt? }
 *   b:          { path, name, description, body_excerpt? }
 *   link_types: { <stem>: <description> }   — only when the graph declares types
 *
 * `a` and `b` are the two nodes of an unordered candidate pair. Direction is a
 * judgment, so every directional question is asked both ways.
 */

import type { DecisionQuestion } from "../../../traversal/decision-provider.js";
import { DEFAULT_NOUL_NO, DEFAULT_NOUL_YES } from "../run.js";

/** Question ids. Not sent to the model as text; stable for tests and logs. */
export const PAIR_Q = {
  aRefersB: "a_refers_to_b",
  bRefersA: "b_refers_to_a",
  aNeedsB: "a_reader_needs_b",
  bNeedsA: "b_reader_needs_a",
  typeAB: "link_type_a_to_b",
  typeABFits: "link_type_a_to_b_fits",
  typeBA: "link_type_b_to_a",
  typeBAFits: "link_type_b_to_a_fits",
  sameSubject: "same_subject",
  redundant: "one_page_redundant",
  contradict: "contradictory_facts",
} as const;

/** Noul thresholds for the pair judge (the shared 0.7 / 0.3 defaults). */
export const PAIR_NOUL_YES = DEFAULT_NOUL_YES;
export const PAIR_NOUL_NO = DEFAULT_NOUL_NO;

/**
 * Character budget for each node's body excerpt. Two excerpts per request, so
 * the bodies cost at most ~2 × 1500 chars (≈ 750 tokens) plus names,
 * descriptions and the link-type list.
 */
export const PAIR_BODY_EXCERPT_CHARS = 1500;

/** Most shared terms used to pick which body paragraphs go in the excerpts. */
export const PAIR_MAX_SHARED_TERMS = 12;

/** How a declared link type is described to the model (state and Choice criteria). */
export function linkTypeDescription(stem: string, description: string | undefined): string {
  return description && description.trim() ? description.trim() : `A "${stem}" relationship.`;
}

type Side = "a" | "b";
const other = (s: Side): Side => (s === "a" ? "b" : "a");

function refersQuestion(from: Side): DecisionQuestion {
  const to = other(from);
  return {
    type: "noul",
    instructions: `Does \`${from}\` mention or discuss the specific thing that \`${to}\` is about?`,
    criteria: {
      true: `\`${from}\` names or discusses the particular person, project, decision or object \`${to}\` describes.`,
      false: `\`${from}\` only shares a general topic or vocabulary with \`${to}\`.`,
    },
  };
}

function needsQuestion(from: Side): DecisionQuestion {
  const to = other(from);
  return {
    type: "noul",
    instructions:
      `Would someone reading \`${from}\` in order to act on it need the information in \`${to}\` to do so well?`,
    criteria: {
      true: `Acting on \`${from}\` without \`${to}\` would risk a mistake or leave a question \`${to}\` answers.`,
      false: `\`${to}\` is background a reader of \`${from}\` could skip without acting worse.`,
    },
  };
}

/** Choice of declared link type for the edge `from` → `to`. Needs ≥ 2 types. */
function typeChoice(from: Side, linkTypes: Map<string, string | undefined>): DecisionQuestion {
  const to = other(from);
  const criteria: Record<string, string> = {};
  for (const [stem, description] of linkTypes) {
    criteria[stem] = linkTypeDescription(stem, description);
  }
  return {
    type: "choice",
    instructions: `Which link type best describes how \`${from}\` relates to \`${to}\`?`,
    criteria,
  };
}

/** Companion Noul for `typeChoice`: does any declared type fit at all? */
function typeFits(from: Side): DecisionQuestion {
  const to = other(from);
  return {
    type: "noul",
    instructions: `Does one of the link types in \`link_types\` accurately describe how \`${from}\` relates to \`${to}\`?`,
  };
}

// A duplicate is two judgments: same subject, and nothing lost by dropping a
// page. One combined question flagged a spec page and its authoring guide
// (same subject, different jobs) at p=0.75 on docs/.
const SAME_SUBJECT: DecisionQuestion = {
  type: "noul",
  instructions: "Are `a` and `b` about the same thing?",
  criteria: {
    true: "Both pages are about one and the same person, project, decision, concept or object.",
    false: "They are about two different things, even if closely related, such as a project and its client.",
  },
};

const REDUNDANT: DecisionQuestion = {
  type: "noul",
  instructions:
    "Could one of `a` and `b` be deleted without readers losing anything, because the other page already covers it?",
  criteria: {
    true: "One page repeats what the other says, so keeping both only adds a second place to update.",
    false: "Each page has a job the other does not do, such as one page about a product and another about its pricing.",
  },
};

const CONTRADICT: DecisionQuestion = {
  type: "noul",
  instructions: "Do `a` and `b` state facts about the same subject that cannot both be true?",
  criteria: {
    true: "One page states a fact, such as a date, amount, owner or status, that the other page states differently.",
    false: "The pages agree, or cover different facts, or one simply leaves out something the other says.",
  },
};

/**
 * All questions for one pair — the whole bundle for one request.
 *
 * `linkTypes` is the graph's declared link types (stem → description).
 * With none declared the type questions are skipped; with exactly one, the
 * Choice would be degenerate, so only the companion Noul is asked and the
 * single type is the suggestion when it fits.
 *
 * `mayLink` says which directions the access policy allows. A blocked one
 * needs no link type. Its relevance is still asked, in the same request, so
 * the run can report how many suggestions were held back.
 */
export function pairQuestions(
  linkTypes: Map<string, string | undefined>,
  opts: { linked?: boolean; mayLink?: { ab: boolean; ba: boolean } } = {},
): Record<string, DecisionQuestion> {
  const qs: Record<string, DecisionQuestion> = {
    [PAIR_Q.sameSubject]: SAME_SUBJECT,
    [PAIR_Q.redundant]: REDUNDANT,
    [PAIR_Q.contradict]: CONTRADICT,
  };
  // An already-linked pair can't get a missing-link warning: skip those questions.
  if (opts.linked) return qs;
  qs[PAIR_Q.aRefersB] = refersQuestion("a");
  qs[PAIR_Q.bRefersA] = refersQuestion("b");
  qs[PAIR_Q.aNeedsB] = needsQuestion("a");
  qs[PAIR_Q.bNeedsA] = needsQuestion("b");
  const { ab, ba } = opts.mayLink ?? { ab: true, ba: true };
  if (linkTypes.size >= 1) {
    if (ab) qs[PAIR_Q.typeABFits] = typeFits("a");
    if (ba) qs[PAIR_Q.typeBAFits] = typeFits("b");
  }
  if (linkTypes.size >= 2) {
    if (ab) qs[PAIR_Q.typeAB] = typeChoice("a", linkTypes);
    if (ba) qs[PAIR_Q.typeBA] = typeChoice("b", linkTypes);
  }
  return qs;
}
