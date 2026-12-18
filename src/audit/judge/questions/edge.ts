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
  [EDGE_QUESTION_IDS.saysWhy]: { yes: DEFAULT_NOUL_YES, no: DEFAULT_NOUL_NO },
  [EDGE_QUESTION_IDS.specific]: { yes: DEFAULT_NOUL_YES, no: DEFAULT_NOUL_NO },
  [EDGE_QUESTION_IDS.contradicts]: { yes: DEFAULT_NOUL_YES, no: DEFAULT_NOUL_NO },
};

/** Asked whenever the edge has a link type. */
export const TARGET_FITS_TYPE: DecisionQuestion = {
  type: "noul",
  instructions:
    "`source` links to `target` with a link of type `link.type`. Is `target` the kind of thing a `link.type` link points to?\n\n" +
    "True: `target` is what the link type names, judged from `target.name`, `target.description` and `target.body_excerpt` " +
    "(for example, a link of type `owned-by` points to a person or team, and `target` is a team).\n" +
    "False: `target` is a different kind of thing than the link type names " +
    "(for example, a link of type `owned-by` points to a meeting note).",
};

/** Asked only when the edge has a description. */
export const DESCRIPTION_SAYS_WHY: DecisionQuestion = {
  type: "noul",
  instructions:
    "Does `link.description` say why `target` matters to `source`?\n\n" +
    "True: it names what `source` gets from `target` or uses it for, such as \"defines the pricing tiers this proposal quotes\".\n" +
    "False: it only names or labels `target`, such as \"pricing page\" or \"see also\".",
};

/** Asked only when the edge has a description. */
export const DESCRIPTION_SPECIFIC: DecisionQuestion = {
  type: "noul",
  instructions:
    "Is `link.description` about this particular `source` and `target`?\n\n" +
    "True: it mentions something specific to these two, so it would be wrong on a link between two other nodes.\n" +
    "False: it is a phrase that would fit any `link.type` link, such as \"related document\" or \"relevant context\".",
};

/** Asked only when the edge has a description. */
export const DESCRIPTION_CONTRADICTS_TARGET: DecisionQuestion = {
  type: "noul",
  instructions:
    "Does `link.description` state something about `target` that `target.description` or `target.body_excerpt` contradicts?\n\n" +
    "True: the link description says something about the target that the target's own text says is not so, " +
    "such as calling it a retired process when the target describes it as the current process.\n" +
    "False: what the link description says about the target matches the target's text, or the target's text does not address it.",
};
