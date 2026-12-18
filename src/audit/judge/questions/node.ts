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
 *   siblings [{name, description}]          — omitted when there are none
 *   children [name]                         — omitted for leaves
 *
 * All questions are Nouls. Each one is a pass/fail property the truth table
 * reads as yes / no / unsettled; a Score's position would add a middle level
 * the table has no use for and tends to get pulled toward it.
 */

import type { DecisionQuestion } from "../../../traversal/decision-provider.js";
import { DEFAULT_NOUL_NO, DEFAULT_NOUL_YES } from "../run.js";

/** Body excerpt budget, in characters. Cut at paragraph boundaries. */
export const NODE_BODY_EXCERPT_CHARS = 1500;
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
  distinctFromSiblings: "distinct_from_siblings",
  agreesWithBody: "agrees_with_body",
  saysWhenToOpen: "says_when_to_open",
} as const;

export type NodeQuestionId = (typeof NODE_QUESTION_IDS)[keyof typeof NODE_QUESTION_IDS];

const noul = (instructions: string): DecisionQuestion => ({ type: "noul", instructions });

/** Asked of every judged node. */
export const NODE_CORE_QUESTIONS: Record<string, DecisionQuestion> = {
  [NODE_QUESTION_IDS.statesClaim]: noul(
    "Does `node.description` make a statement about what this thing is, does, or decides? " +
      "Yes: it asserts something, such as \"Acme's renewal is blocked on the security review\". " +
      "No: it only lists what the node contains, or only names a subject, such as \"Notes about Acme\".",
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
    "Does `node.description` tell a reader what this node is for, or when they would want to open it? " +
      "No: it says what the node covers but gives no hint of the situation or task it serves.",
  ),
};

/** Asked only when the node has siblings in state. */
export const NODE_SIBLING_QUESTIONS: Record<string, DecisionQuestion> = {
  [NODE_QUESTION_IDS.distinctFromSiblings]: noul(
    "Reading only the descriptions, could a reader tell which one is `node.description` and not one of `siblings`? " +
      "No: the description would fit one or more of the siblings about as well as it fits this node.",
  ),
};

/** Asked only when the node has body text. */
export const NODE_BODY_QUESTIONS: Record<string, DecisionQuestion> = {
  [NODE_QUESTION_IDS.agreesWithBody]: noul(
    "Does `node.body_excerpt` agree with `node.description`? " +
      "Yes: the body is about what the description says and nothing in it conflicts. " +
      "No: the body is about something else, or states something the description contradicts. " +
      "When `node.body_excerpt_is_partial` is true the body was cut short; a topic missing from the excerpt is not a conflict.",
  ),
};

/** Subkinds for `[weak_description.judged_<subkind>]` and their messages. */
export const NODE_FINDINGS = {
  contents_list:
    "Description lists what the node contains instead of saying what the thing is or does.",
  topic_label:
    "Description only names a topic; it says nothing about it.",
  no_claim:
    "Description does not make a statement about what the thing is or does.",
  indistinct:
    "Description could fit a sibling node as well as this one; a reader could not pick this node out from its description alone.",
  body_mismatch:
    "Description does not match the body: the body is about something else or contradicts it.",
  no_purpose:
    "Description does not say what the node is for or when a reader should open it.",
} as const;

export type NodeFindingSubkind = keyof typeof NODE_FINDINGS;
