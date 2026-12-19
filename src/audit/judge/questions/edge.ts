/**
 * Edge judge — question wording and thresholds. The only place edge question
 * text lives (spec rule 3). The truth table that reads these answers is
 * `interpretEdgeAnswers` in `../edges.ts`.
 *
 * All questions about one edge go in one request (the bundling rule). They
 * refer to the state by path: `source`, `target`, `link.type`,
 * `link.type_description`, `link.description`.
 */

import type { DecisionQuestion } from "../../../traversal/decision-provider.js";
import { DEFAULT_NOUL_NO, DEFAULT_NOUL_YES } from "../run.js";

export const EDGE_QUESTION_IDS = {
  /** Validity: the target is the kind of thing the link type says it links to. */
  targetFitsType: "target_fits_link_type",
  /** Validity: something in either node shows this relationship does not hold. */
  relationContradicted: "relationship_contradicted",
  /** Quality: the description says why the target matters to the source. */
  saysWhy: "description_says_why",
  /** Quality: the description is about this pair, not boilerplate for the type. */
  specific: "description_specific_to_pair",
  /** Quality: the description contradicts what the target says about itself. */
  contradicts: "description_contradicts_target",
} as const;

export type EdgeQuestionId = (typeof EDGE_QUESTION_IDS)[keyof typeof EDGE_QUESTION_IDS];

/** Noul thresholds per question: `>= yes` reads yes, `<= no` reads no, between is unsettled. */
export const EDGE_THRESHOLDS: Record<EdgeQuestionId, { yes: number; no: number }> = {
  [EDGE_QUESTION_IDS.targetFitsType]: { yes: DEFAULT_NOUL_YES, no: DEFAULT_NOUL_NO },
  [EDGE_QUESTION_IDS.relationContradicted]: { yes: DEFAULT_NOUL_YES, no: DEFAULT_NOUL_NO },
  [EDGE_QUESTION_IDS.saysWhy]: { yes: DEFAULT_NOUL_YES, no: DEFAULT_NOUL_NO },
  [EDGE_QUESTION_IDS.specific]: { yes: DEFAULT_NOUL_YES, no: DEFAULT_NOUL_NO },
  [EDGE_QUESTION_IDS.contradicts]: { yes: DEFAULT_NOUL_YES, no: DEFAULT_NOUL_NO },
};

/**
 * Asked when the edge has a link type and no field states the relationship.
 * Asks for the link to be read as a sentence because many types read as a noun too (`tests`, `guides`, `plans`):
 * asked what the type "names" or "points to", the model expected a page of
 * tests, and called the thing being tested the wrong kind.
 */
export const TARGET_FITS_TYPE: DecisionQuestion = {
  type: "noul",
  instructions:
    "`source` links to `target` with a link of type `link.type`. Read as a sentence, with `source` as the subject, " +
    "`link.type` as the verb and `target` as the object, does the link make sense?",
  criteria: {
    true: "`target` is something `source` could stand in that relationship to (for example, a system `owned-by` a team).",
    false: "`target` is the wrong kind of thing for that relationship (for example, a system `owned-by` a meeting note).",
  },
};

/**
 * The same question for a type without a description. Nothing then says which
 * sense the author meant, and a link is often about the page rather than its
 * subject (`owned-by` from a page about another company to whoever looks after
 * that page). Not knowing the sense is no evidence that the link is wrong, so
 * one sense that works is enough.
 */
export const TARGET_FITS_UNDEFINED_TYPE: DecisionQuestion = {
  type: "noul",
  instructions:
    `${TARGET_FITS_TYPE.instructions} \`link.type\` has no definition here, so one common sense in which the link is right is enough. ` +
    "That can be a sense about the page itself, such as who looks after it, rather than about the thing the page describes.",
  criteria: {
    true:
      "In at least one common sense of `link.type`, `target` is something `source`, or the page about it, could stand in " +
      "that relationship to (for example, a system `owned-by` a team).",
    false:
      "In every common sense of `link.type`, `target` is the wrong kind of thing for that relationship " +
      "(for example, a system `owned-by` a meeting note).",
  },
};

/**
 * Asked with the question above. Phrased as a contradiction so a
 * pair whose text simply doesn't mention the relationship is not flagged:
 * most true links are not restated in either body.
 */
export const RELATIONSHIP_CONTRADICTED: DecisionQuestion = {
  type: "noul",
  instructions:
    "`source` links to `target` with a link of type `link.type`. Does anything in `source` or `target` show that this relationship does not hold between these two?",
  criteria: {
    true:
      "One of the pages says something that rules the relationship out, such as an `owned-by` link to a person " +
      "when `source` names a different owner, or a `depends-on` link to a system `source` says it replaced.",
    false: "Nothing in either page rules the relationship out, whether or not the pages mention it.",
  },
};

/** Asked only when the edge has a description. */
export const DESCRIPTION_SAYS_WHY: DecisionQuestion = {
  type: "noul",
  instructions: "Does `link.description` say why `target` matters to `source`?",
  criteria: {
    true: "It names what `source` gets from `target` or uses it for, such as \"defines the pricing tiers this proposal quotes\".",
    false: "It only names or labels `target`, such as \"pricing page\" or \"see also\".",
  },
};

/** Asked only when the edge has a description. */
export const DESCRIPTION_SPECIFIC: DecisionQuestion = {
  type: "noul",
  instructions: "Is `link.description` about this particular `source` and `target`?",
  criteria: {
    true: "It mentions something specific to these two, so it would be wrong on a link between two other nodes.",
    false: "It is a phrase that would fit any `link.type` link, such as \"related document\" or \"relevant context\".",
  },
};

/** Asked only when the edge has a description. */
export const DESCRIPTION_CONTRADICTS_TARGET: DecisionQuestion = {
  type: "noul",
  instructions:
    "Does `link.description` state something about `target` that `target.description` or `target.body_excerpt` contradicts?",
  criteria: {
    true:
      "The link description says something about the target that the target's own text says is not so, " +
      "such as calling it a retired process when the target describes it as the current process.",
    false: "What the link description says about the target matches the target's text, or the target's text does not address it.",
  },
};
