/**
 * Node judge — every question, threshold and state budget, in one place.
 *
 * Spec: `specs/2026-12-18-jev-graph-judges.md` § "2. Node judge".
 * The judge (`../nodes.ts`) builds state and reads answers; it holds no
 * wording. The truth table lives in `nodes.ts#interpretNode`.
 *
 * State the questions refer to (paths in backticks):
 *   node     {path, name, description, body_excerpt, body_excerpt_is_partial?}
 *   parent   {name, description}            — omitted for the root
 *   (siblings are named inside their own per-sibling questions, not in state)
 *   children [name]                         — omitted for leaves
 *   (frontmatter fields are likewise named inside their own questions)
 *
 * All questions are Nouls. Each one is a pass/fail property the truth table
 * reads as yes / no / unsettled; a Score's position would add a middle level
 * the table has no use for and tends to get pulled toward it.
 */

import type { DecisionQuestion } from "../../../traversal/decision-provider.js";
import { DEFAULT_NOUL_NO, DEFAULT_NOUL_YES } from "../run.js";

/** Body excerpt budget, in characters. Cut at paragraph boundaries. */
export const NODE_BODY_EXCERPT_CHARS = 1500;
/**
 * Budget when the node has frontmatter fields to compare: the paragraph that
 * disagrees with a field is often well down the page, and a fact the model
 * never saw cannot be flagged.
 */
export const NODE_BODY_WITH_FIELDS_CHARS = 8000;
/** Most siblings sent in state (sorted by path, so the cut is stable). */
export const NODE_MAX_SIBLINGS = 30;
/** Most child names sent in state. */
export const NODE_MAX_CHILDREN = 40;

/** Noul thresholds for every node question (shared defaults from run.ts). */
export const NODE_NOUL_YES = DEFAULT_NOUL_YES;
export const NODE_NOUL_NO = DEFAULT_NOUL_NO;

export const NODE_QUESTION_IDS = {
  statesClaim: "states_claim",
  listsContents: "lists_contents",
  topicLabel: "topic_label",
  bodyContradicts: "body_contradicts_description",
  bodyAbout: "body_about_description",
  saysWhenToOpen: "says_when_to_open",
} as const;

/**
 * One question per sibling, id = prefix + index into the judge's
 * deterministic sibling list (sorted by path, capped at NODE_MAX_SIBLINGS).
 * Each item gets its own question rather than a lookup into a shared list,
 * so the answer names the sibling the description is confused with.
 */
export const NODE_SIBLING_QUESTION_PREFIX = "fits_sibling_";

export type NodeQuestionId = (typeof NODE_QUESTION_IDS)[keyof typeof NODE_QUESTION_IDS];

const noul = (instructions: string, criteria?: { true: string; false: string }): DecisionQuestion =>
  criteria ? { type: "noul", instructions, criteria } : { type: "noul", instructions };

/** Asked of every judged node. */
export const NODE_CORE_QUESTIONS: Record<string, DecisionQuestion> = {
  [NODE_QUESTION_IDS.statesClaim]: noul(
    "Does `node.description` make a statement about what this thing is, does, or decides?",
    {
      true: "It asserts something about the thing, such as \"Acme's renewal is blocked on the security review\".",
      false: "It only lists what the node contains, or only names a subject, such as \"Notes about Acme\".",
    },
  ),
  // Speculative diagnostics: read only when states_claim is "no", to say
  // which way the description falls short.
  [NODE_QUESTION_IDS.listsContents]: noul(
    "Is `node.description` mainly a list of the sections, topics or child pages the node contains?",
  ),
  [NODE_QUESTION_IDS.topicLabel]: noul(
    "Is `node.description` only a short label naming a subject, with nothing said about that subject?",
  ),
  [NODE_QUESTION_IDS.saysWhenToOpen]: noul(
    "Does `node.description` tell a reader what this node is for, or when they would want to open it?",
    {
      true: "It names the task, decision or situation the node serves, or who should read it.",
      false: "It says what the node covers but gives no hint of the situation or task it serves.",
    },
  ),
};

/** Asked once per sibling; the sibling is named in the question itself. */
export function siblingQuestion(sibling: { name: string; description?: string }): DecisionQuestion {
  const desc = sibling.description ? `, whose own description is "${sibling.description}"` : "";
  return noul(
    `Would \`node.description\` describe the sibling page "${sibling.name}"${desc} about as well as it describes \`node\`?`,
    {
      true: "A reader given only this description could not tell whether it belongs to this node or to that sibling.",
      false: "Something in the description clearly points to this node and not to that sibling.",
    },
  );
}

/** Asked only when the node has body text. */
export const NODE_BODY_QUESTIONS: Record<string, DecisionQuestion> = {
  // Two judgments, two questions: one combined "agrees?" question left a
  // plain contradiction unsettled (p=0.39) in the first live test.
  [NODE_QUESTION_IDS.bodyContradicts]: noul(
    "Does `node.body_excerpt` say something that contradicts `node.description`?",
    {
      true: "The body states something about the thing that cannot be true if the description is, such as a different purpose, input or direction.",
      false: "Everything the description says is supported by the body or is not addressed in it.",
    },
  ),
  [NODE_QUESTION_IDS.bodyAbout]: noul(
    "Is `node.body_excerpt` about the thing `node.description` describes?",
    {
      true: "The body explains the same thing the description summarizes, even if it covers more.",
      false: "The body explains a different thing than the one the description names, such as a description of a billing service above a page about a login screen.",
    },
  ),
};

export const NODE_FIELD_CONTRADICTED_PREFIX = "field_contradicted_";
export const NODE_FIELD_OUTDATED_PREFIX = "field_outdated_";

/**
 * Asked once per frontmatter field, when the node has body text. The field is
 * named in the question, so it cannot sway the description questions.
 *
 * Two judgments: `contradicted` catches a different owner, price or date;
 * `outdated` catches a stage the body has moved past without naming it
 * ("lost" above "we are waiting for their reply"), which `contradicted`
 * alone misses.
 */
export function fieldQuestions(field: { key: string; value: string }): {
  contradicted: DecisionQuestion;
  outdated: DecisionQuestion;
} {
  const record = `The team that keeps this page records its \`${field.key}\` as ${JSON.stringify(field.value)}.`;
  return {
    contradicted: noul(`${record} Does \`node.body_excerpt\` say something that contradicts that record?`, {
      true: "The body says the current value is something else, in the same sense the team uses the field.",
      false:
        "The body agrees, does not address it, only mentions an earlier value or a proposal, " +
        "or uses the field's word about something other than this record.",
    }),
    outdated: noul(
      `${record} Does \`node.body_excerpt\` describe something as still going on that would have ended if that record were right, or as ended that would still be going on?`,
      {
        true: "For example, the record says cancelled and the body says the team is getting ready for the kickoff.",
        false: "The activity the body describes fits the record, or the record is not about a stage or state.",
      },
    ),
  };
}

/** Subkinds for `[weak_description.judged_<subkind>]` and their messages. */
export const NODE_FINDINGS = {
  contents_list:
    "Description lists what the node contains instead of saying what the thing is or does.",
  topic_label:
    "Description only names a topic; it says nothing about it.",
  no_claim:
    "Description does not make a statement about what the thing is or does.",
  indistinct:
    "Description would fit a sibling as well as this node; a reader could not pick this node out from its description alone.",
  body_mismatch:
    "Description does not match the body: the body is about something else or contradicts it.",
  no_purpose:
    "Description does not say what the node is for or when a reader should open it.",
} as const;

export type NodeFindingSubkind = keyof typeof NODE_FINDINGS;
