/**
 * Node judge — is a node's description any good, and does its frontmatter
 * agree with its body?
 *
 * Spec: `specs/2026-12-18-jev-graph-judges.md` § "2. Node judge".
 * One Jev request per node (the bundling rule); wording and thresholds live in
 * `./questions/node.ts`; the truth table is `interpretNode` below.
 */

import type { SpandrelNode, ValidationWarning } from "../../compiler/types.js";
import type { DecisionQuestion, DecisionRequest, DecisionResponse } from "../../traversal/decision-provider.js";
import { excerptWithFlag } from "./excerpt.js";
import { recordFields } from "./fields.js";
import { readNoul, runJudge, type NoulReading } from "./run.js";
import type { JudgeGraph, JudgeRunOptions, JudgeRunResult, ObjectJudge } from "./types.js";
import {
  NODE_BODY_EXCERPT_CHARS,
  NODE_BODY_QUESTIONS,
  NODE_BODY_WITH_FIELDS_CHARS,
  NODE_CORE_QUESTIONS,
  NODE_FIELD_CONTRADICTED_PREFIX,
  NODE_FIELD_OUTDATED_PREFIX,
  NODE_FINDINGS,
  NODE_MAX_CHILDREN,
  NODE_MAX_SIBLINGS,
  NODE_NOUL_NO,
  NODE_NOUL_YES,
  NODE_QUESTION_IDS as Q,
  NODE_SIBLING_QUESTION_PREFIX,
  fieldQuestions,
  siblingQuestion,
  type NodeFindingSubkind,
} from "./questions/node.js";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export interface NamedDescription {
  name: string;
  description?: string;
}

function named(n: SpandrelNode): NamedDescription {
  const d = n.description.trim();
  return d ? { name: n.name, description: d } : { name: n.name };
}

export interface NodeJudgeState {
  node: {
    path: string;
    name: string;
    description: string;
    body_excerpt?: string;
    /** Present (true) only when the excerpt was cut short. */
    body_excerpt_is_partial?: true;
  };
  /** `description` is omitted when the node has none. */
  parent?: NamedDescription;
  children?: string[];
}

/** Judged nodes: curated nodes with a description to judge. */
export function isJudgeableNode(node: SpandrelNode): boolean {
  return node.kind !== "document" && node.description.trim().length > 0;
}

function isCurated(node: SpandrelNode | undefined): node is SpandrelNode {
  return node !== undefined && node.kind !== "document";
}

/** Curated siblings, sorted by path and capped: the order sibling question ids index into. */
export function siblingsOf(node: SpandrelNode, graph: JudgeGraph): SpandrelNode[] {
  const parent = node.parent ? graph.nodes.get(node.parent) : undefined;
  if (!parent) return [];
  return parent.children
    .filter((p) => p !== node.path)
    .map((p) => graph.nodes.get(p))
    .filter(isCurated)
    .sort((a, b) => a.path.localeCompare(b.path))
    .slice(0, NODE_MAX_SIBLINGS);
}

export function buildNodeState(node: SpandrelNode, graph: JudgeGraph): NodeJudgeState {
  const state: NodeJudgeState = {
    node: { path: node.path, name: node.name, description: node.description },
  };

  const body = node.content.trim();
  if (body.length > 0) {
    const budget = recordFields(node).length > 0 ? NODE_BODY_WITH_FIELDS_CHARS : NODE_BODY_EXCERPT_CHARS;
    const ex = excerptWithFlag(body, budget);
    state.node.body_excerpt = ex.text;
    if (ex.partial) state.node.body_excerpt_is_partial = true;
  }

  const parent = node.parent ? graph.nodes.get(node.parent) : undefined;
  if (parent) state.parent = named(parent);

  if (node.nodeType === "composite") {
    const children = node.children
      .map((p) => graph.nodes.get(p))
      .filter(isCurated)
      .sort((a, b) => a.path.localeCompare(b.path))
      .slice(0, NODE_MAX_CHILDREN)
      .map((c) => c.name);
    if (children.length > 0) state.children = children;
  }

  return state;
}

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

export function buildNodeRequest(node: SpandrelNode, graph: JudgeGraph): DecisionRequest | null {
  if (!isJudgeableNode(node)) return null;
  const state = buildNodeState(node, graph);
  const questions: Record<string, DecisionQuestion> = { ...NODE_CORE_QUESTIONS };
  siblingsOf(node, graph).forEach((sib, i) => {
    questions[NODE_SIBLING_QUESTION_PREFIX + i] = siblingQuestion(named(sib));
  });
  if (state.node.body_excerpt) {
    Object.assign(questions, NODE_BODY_QUESTIONS);
    recordFields(node).forEach((field, i) => {
      const q = fieldQuestions(field);
      questions[NODE_FIELD_CONTRADICTED_PREFIX + i] = q.contradicted;
      questions[NODE_FIELD_OUTDATED_PREFIX + i] = q.outdated;
    });
  }
  return { state, questions };
}

// ---------------------------------------------------------------------------
// Truth table
// ---------------------------------------------------------------------------

/**
 * Readings of every question; `absent` = not asked (no siblings / no body)
 * or no answer came back for it.
 */
export type NodeReadings = Record<
  "statesClaim" | "listsContents" | "topicLabel" | "bodyContradicts" | "bodyAbout" | "saysWhenToOpen",
  NoulReading | "absent"
> & {
  /** Names of siblings whose fits-sibling question read "yes". */
  confusableSiblings: string[];
};

/**
 * The truth table. Each row is independent, so a node can earn several
 * findings. Only a settled "no" warns; "yes", "unsettled" and "absent" never
 * do (an unsettled answer means the state does not settle the question,
 * which is not evidence of a weak description).
 *
 * | states_claim | lists_contents | topic_label | → finding            |
 * |--------------|----------------|-------------|----------------------|
 * | no           | yes            | any         | contents_list        |
 * | no           | not yes        | yes         | topic_label          |
 * | no           | not yes        | not yes     | no_claim             |
 * | yes/unsettled/absent | any    | any         | —                    |
 *
 * | any fits_sibling_<i>   = yes → indistinct (names those siblings) |
 * | body_contradicts_description = yes, or      |                        |
 * | body_about_description       = no  → body_mismatch | otherwise —   |
 * | says_when_to_open      = no → no_purpose   | otherwise —            |
 *
 * lists_contents and topic_label are speculative: they never warn on their
 * own, they only name how a claimless description falls short.
 */
export function decideNodeFindings(r: NodeReadings): NodeFindingSubkind[] {
  const out: NodeFindingSubkind[] = [];
  if (r.statesClaim === "no") {
    if (r.listsContents === "yes") out.push("contents_list");
    else if (r.topicLabel === "yes") out.push("topic_label");
    else out.push("no_claim");
  }
  if (r.confusableSiblings.length > 0) out.push("indistinct");
  if (r.bodyContradicts === "yes" || r.bodyAbout === "no") out.push("body_mismatch");
  if (r.saysWhenToOpen === "no") out.push("no_purpose");
  return out;
}

function reading(res: DecisionResponse, id: string): NoulReading | "absent" {
  const a = res.answers[id];
  if (!a || a.type !== "noul") return "absent";
  return readNoul(a.probability, NODE_NOUL_YES, NODE_NOUL_NO);
}

/**
 * One `content_conflict` per node, naming every frontmatter field the body
 * disagrees with. Either field question reading "yes" is enough.
 */
function fieldFindings(node: SpandrelNode, res: DecisionResponse): ValidationWarning[] {
  const stale = recordFields(node).filter(
    (_, i) =>
      reading(res, NODE_FIELD_CONTRADICTED_PREFIX + i) === "yes" ||
      reading(res, NODE_FIELD_OUTDATED_PREFIX + i) === "yes",
  );
  if (stale.length === 0) return [];
  const said = stale.map((f) => `${f.key}: ${JSON.stringify(f.value)}`).join(", ");
  return [
    {
      path: node.path,
      type: "content_conflict",
      subkind: "judged_frontmatter",
      data: { fields: stale.map((f) => ({ name: f.key, value: f.value })) },
      message: `[content_conflict.judged_frontmatter] Frontmatter says ${said}, but the body says otherwise; one of them is out of date.`,
    },
  ];
}

export function interpretNode(node: SpandrelNode, res: DecisionResponse, graph: JudgeGraph): ValidationWarning[] {
  const confusableSiblings = siblingsOf(node, graph)
    .filter((_, i) => reading(res, NODE_SIBLING_QUESTION_PREFIX + i) === "yes")
    .map((sib) => sib.name);
  const readings: NodeReadings = {
    statesClaim: reading(res, Q.statesClaim),
    listsContents: reading(res, Q.listsContents),
    topicLabel: reading(res, Q.topicLabel),
    bodyContradicts: reading(res, Q.bodyContradicts),
    bodyAbout: reading(res, Q.bodyAbout),
    saysWhenToOpen: reading(res, Q.saysWhenToOpen),
    confusableSiblings,
  };
  const descriptionFindings = decideNodeFindings(readings).map((sub) => {
    const extra =
      sub === "indistinct" ? ` Confusable with: ${confusableSiblings.map((n) => `"${n}"`).join(", ")}.` : "";
    return {
      path: node.path,
      type: "weak_description" as const,
      subkind: `judged_${sub}` as const,
      ...(sub === "indistinct" && { data: { similarTo: confusableSiblings } }),
      message: `[weak_description.judged_${sub}] ${NODE_FINDINGS[sub]}${extra}`,
    };
  });
  return [...descriptionFindings, ...fieldFindings(node, res)];
}

// ---------------------------------------------------------------------------
// Judge + runner
// ---------------------------------------------------------------------------

export const nodeJudge: ObjectJudge<SpandrelNode> = {
  kind: "node",
  objectId: (node) => node.path,
  buildRequest: (node, graph) => buildNodeRequest(node, graph),
  interpret: (node, res, graph) => interpretNode(node, res, graph),
};

/** Judge every curated node (`kind !== "document"`) with a description. */
export function judgeNodes(graph: JudgeGraph, opts: JudgeRunOptions): Promise<JudgeRunResult> {
  const nodes = [...graph.nodes.values()]
    .filter(isJudgeableNode)
    .sort((a, b) => a.path.localeCompare(b.path));
  return runJudge(nodeJudge, nodes, graph, opts);
}
