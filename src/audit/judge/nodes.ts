/**
 * Node judge — is a node's description any good?
 *
 * Spec: `specs/2026-12-18-jev-graph-judges.md` § "2. Node judge".
 * One Jev request per node (the bundling rule); wording and thresholds live in
 * `./questions/node.ts`; the truth table is `interpretNode` below.
 */

import type { SpandrelNode, ValidationWarning } from "../../compiler/types.js";
import type { DecisionQuestion, DecisionRequest, DecisionResponse } from "../../traversal/decision-provider.js";
import { readNoul, runJudge, type NoulReading } from "./run.js";
import type { JudgeGraph, JudgeRunOptions, JudgeRunResult, ObjectJudge } from "./types.js";
import {
  NODE_BODY_EXCERPT_CHARS,
  NODE_BODY_QUESTIONS,
  NODE_CORE_QUESTIONS,
  NODE_FINDINGS,
  NODE_MAX_CHILDREN,
  NODE_MAX_SIBLINGS,
  NODE_NOUL_NO,
  NODE_NOUL_YES,
  NODE_QUESTION_IDS as Q,
  NODE_SIBLING_QUESTIONS,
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
  siblings?: NamedDescription[];
  children?: string[];
}

/** Judged nodes: curated nodes with a description to judge. */
export function isJudgeableNode(node: SpandrelNode): boolean {
  return node.kind !== "document" && node.description.trim().length > 0;
}

function isCurated(node: SpandrelNode | undefined): node is SpandrelNode {
  return node !== undefined && node.kind !== "document";
}

/**
 * Cut `text` at paragraph boundaries so the result fits in `budget`
 * characters. When even the first paragraph is over budget, cut it at the
 * last sentence end (or word break) inside the budget. Local to this judge;
 * a shared `excerpt.ts` will replace it at merge.
 */
export function excerptAtParagraphs(text: string, budget: number): { text: string; partial: boolean } {
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const kept: string[] = [];
  let used = 0;
  for (const p of paragraphs) {
    const cost = (kept.length > 0 ? 2 : 0) + p.length;
    if (used + cost > budget) break;
    kept.push(p);
    used += cost;
  }
  if (kept.length === paragraphs.length) return { text: kept.join("\n\n"), partial: false };
  if (kept.length > 0) return { text: kept.join("\n\n"), partial: true };

  // First paragraph alone is over budget.
  const head = paragraphs[0].slice(0, budget);
  const sentenceEnd = Math.max(head.lastIndexOf(". "), head.lastIndexOf(".\n"));
  if (sentenceEnd > budget / 2) return { text: head.slice(0, sentenceEnd + 1), partial: true };
  const wordEnd = head.lastIndexOf(" ");
  return { text: wordEnd > 0 ? head.slice(0, wordEnd) : head, partial: true };
}

export function buildNodeState(node: SpandrelNode, graph: JudgeGraph): NodeJudgeState {
  const state: NodeJudgeState = {
    node: { path: node.path, name: node.name, description: node.description },
  };

  const body = node.content.trim();
  if (body.length > 0) {
    const ex = excerptAtParagraphs(body, NODE_BODY_EXCERPT_CHARS);
    state.node.body_excerpt = ex.text;
    if (ex.partial) state.node.body_excerpt_is_partial = true;
  }

  const parent = node.parent ? graph.nodes.get(node.parent) : undefined;
  if (parent) {
    state.parent = named(parent);
    const siblings = parent.children
      .filter((p) => p !== node.path)
      .map((p) => graph.nodes.get(p))
      .filter(isCurated)
      .sort((a, b) => a.path.localeCompare(b.path))
      .slice(0, NODE_MAX_SIBLINGS)
      .map(named);
    if (siblings.length > 0) state.siblings = siblings;
  }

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
  if (state.siblings) Object.assign(questions, NODE_SIBLING_QUESTIONS);
  if (state.node.body_excerpt) Object.assign(questions, NODE_BODY_QUESTIONS);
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
  "statesClaim" | "listsContents" | "topicLabel" | "distinctFromSiblings" | "agreesWithBody" | "saysWhenToOpen",
  NoulReading | "absent"
>;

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
 * | distinct_from_siblings = no → indistinct   | otherwise —            |
 * | agrees_with_body       = no → body_mismatch| otherwise —            |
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
  if (r.distinctFromSiblings === "no") out.push("indistinct");
  if (r.agreesWithBody === "no") out.push("body_mismatch");
  if (r.saysWhenToOpen === "no") out.push("no_purpose");
  return out;
}

function reading(res: DecisionResponse, id: string): NoulReading | "absent" {
  const a = res.answers[id];
  if (!a || a.type !== "noul") return "absent";
  return readNoul(a.probability, NODE_NOUL_YES, NODE_NOUL_NO);
}

export function interpretNode(node: SpandrelNode, res: DecisionResponse): ValidationWarning[] {
  const readings: NodeReadings = {
    statesClaim: reading(res, Q.statesClaim),
    listsContents: reading(res, Q.listsContents),
    topicLabel: reading(res, Q.topicLabel),
    distinctFromSiblings: reading(res, Q.distinctFromSiblings),
    agreesWithBody: reading(res, Q.agreesWithBody),
    saysWhenToOpen: reading(res, Q.saysWhenToOpen),
  };
  return decideNodeFindings(readings).map((sub) => ({
    path: node.path,
    type: "weak_description" as const,
    message: `[weak_description.judged_${sub}] ${NODE_FINDINGS[sub]}`,
  }));
}

// ---------------------------------------------------------------------------
// Judge + runner
// ---------------------------------------------------------------------------

export const nodeJudge: ObjectJudge<SpandrelNode> = {
  kind: "node",
  objectId: (node) => node.path,
  buildRequest: (node, graph) => buildNodeRequest(node, graph),
  interpret: (node, res) => interpretNode(node, res),
};

/** Judge every curated node (`kind !== "document"`) with a description. */
export function judgeNodes(graph: JudgeGraph, opts: JudgeRunOptions): Promise<JudgeRunResult> {
  const nodes = [...graph.nodes.values()]
    .filter(isJudgeableNode)
    .sort((a, b) => a.path.localeCompare(b.path));
  return runJudge(nodeJudge, nodes, graph, opts);
}
