/**
 * Edge judge — impact #1 (edge validity) + #2 (link-description quality).
 *
 * Spec: `specs/2026-12-18-jev-graph-judges.md`, "1. Edge judge".
 *
 * Object: one `link`-type `SpandrelEdge`. Hierarchy and `authored_by` edges
 * are skipped. Every question about one edge goes in one request; question
 * wording and thresholds live in `./questions/edge.ts`.
 *
 * ## Which questions are asked
 *
 * | edge has            | questions                                         |
 * |---------------------|---------------------------------------------------|
 * | type + description  | target_fits_link_type + the three description qs  |
 * | type only           | target_fits_link_type                             |
 * | description only    | the three description questions                   |
 * | neither             | none: skipped (`buildRequest` returns null)       |
 *
 * `relationship_contradicted` is asked alongside target_fits_link_type, with the
 * source's frontmatter fields in state. Neither is asked when one of those
 * fields states the same relationship: the author said it twice.
 *
 * An edge whose source or target node is not in the graph (a broken link,
 * already reported by the compiler) is skipped.
 *
 * ## Truth table (`interpretEdgeAnswers`)
 *
 * Each question maps to at most one warning, independently of the others:
 *
 * | question                       | yes                     | unsettled | no                      |
 * |--------------------------------|-------------------------|-----------|-------------------------|
 * | target_fits_link_type          | —                       | —         | link_mismatch           |
 * | description_says_why           | —                       | —         | judged_no_reason        |
 * | description_specific_to_pair   | —                       | —         | judged_generic          |
 * | description_contradicts_target | judged_contradicts_target | —       | —                       |
 *
 * Questions not asked (or answers missing / of the wrong type) read as
 * unsettled: no warning. Unsettled never warns, because the audit is
 * advisory and an unsettled answer means the state does not decide it.
 */

import type { SpandrelEdge, SpandrelNode, ValidationWarning } from "../../compiler/types.js";
import type { DecisionAnswer, DecisionQuestion, DecisionRequest, DecisionResponse } from "../../traversal/decision-provider.js";
import { INLINE_MENTION_LINK_TYPE, isInlineLink } from "../../links/inline.js";
import { excerptBody } from "./excerpt.js";
import { fieldConfirmsLink, recordFields } from "./fields.js";
import {
  DESCRIPTION_CONTRADICTS_TARGET,
  DESCRIPTION_SAYS_WHY,
  DESCRIPTION_SPECIFIC,
  EDGE_QUESTION_IDS,
  EDGE_THRESHOLDS,
  TARGET_FITS_TYPE,
  TARGET_FITS_UNDEFINED_TYPE,
  RELATIONSHIP_CONTRADICTED,
  type EdgeQuestionId,
} from "./questions/edge.js";
import { readNoul, runJudge, type NoulReading } from "./run.js";
import type { JudgeGraph, JudgeRunOptions, JudgeRunResult, ObjectJudge } from "./types.js";

/** One side of the edge as the model sees it. Empty fields are omitted. */
export interface EdgeEndState {
  path: string;
  name: string;
  description?: string;
  body_excerpt?: string;
}

export interface EdgeState {
  /** `fields`: the source's short frontmatter values, sent only when they can matter. */
  source: EdgeEndState & { fields?: Record<string, string> };
  target: EdgeEndState;
  link: {
    type?: string;
    type_description?: string;
    description?: string;
  };
}

/** Readings of each question; `unsettled` also covers "not asked". */
export type EdgeReadings = Record<EdgeQuestionId, NoulReading>;

function endState(node: SpandrelNode): EdgeEndState {
  const out: EdgeEndState = { path: node.path, name: node.name };
  const description = node.description?.trim();
  if (description) out.description = description;
  const excerpt = excerptBody(node.content ?? "");
  if (excerpt) out.body_excerpt = excerpt;
  return out;
}

function linkDescription(edge: SpandrelEdge): string | undefined {
  const d = edge.description?.trim();
  return d ? d : undefined;
}

export { INLINE_MENTION_LINK_TYPE };

/** State for one edge, or null when the edge is not judged. */
export function buildEdgeState(edge: SpandrelEdge, graph: JudgeGraph): EdgeState | null {
  if (edge.type !== "link") return null;
  const source = graph.nodes.get(edge.from);
  // The author wrote neither its type nor its description: nothing to judge.
  if (isInlineLink(edge, source)) return null;
  const target = graph.nodes.get(edge.to);
  if (!source || !target) return null;

  const link: EdgeState["link"] = {};
  if (edge.linkType) {
    link.type = edge.linkType;
    const typeDescription = graph.linkTypes.get(edge.linkType)?.description?.trim();
    if (typeDescription) link.type_description = typeDescription;
  }
  const description = linkDescription(edge);
  if (description) link.description = description;
  if (!link.type && !link.description) return null;

  return { source: endState(source), target: endState(target), link };
}

export function edgeId(edge: SpandrelEdge): string {
  return `${edge.from} -[${edge.linkType ?? "link"}]-> ${edge.to}`;
}

export function buildEdgeRequest(edge: SpandrelEdge, graph: JudgeGraph): DecisionRequest | null {
  const state = buildEdgeState(edge, graph);
  if (!state) return null;
  const questions: Record<string, DecisionQuestion> = {};
  if (state.link.type) {
    // When a frontmatter field states the same relationship (`owner: jane` on
    // an `owned-by` link to Jane), the author said it twice and code settles it.
    // Asking anyway misreads links and bodies that use the same word in another
    // sense: Jane owns the page about a company, not the company.
    const source = graph.nodes.get(edge.from)!;
    const target = graph.nodes.get(edge.to)!;
    if (!recordFields(source, Infinity).some((f) => fieldConfirmsLink(f, edge.linkType!, target))) {
      questions[EDGE_QUESTION_IDS.targetFitsType] = state.link.type_description ? TARGET_FITS_TYPE : TARGET_FITS_UNDEFINED_TYPE;
      const fields = recordFields(source);
      questions[EDGE_QUESTION_IDS.relationContradicted] = RELATIONSHIP_CONTRADICTED;
      if (fields.length > 0) state.source.fields = Object.fromEntries(fields.map((f) => [f.key, f.value]));
    }
  }
  if (state.link.description) {
    // A link from a page to its own child (a collection listing a member):
    // the reason for the link is membership, and a good description says
    // what the member is.
    const toOwnChild = graph.nodes.get(edge.to)?.parent === edge.from;
    if (!toOwnChild) questions[EDGE_QUESTION_IDS.saysWhy] = DESCRIPTION_SAYS_WHY;
    questions[EDGE_QUESTION_IDS.specific] = DESCRIPTION_SPECIFIC;
    questions[EDGE_QUESTION_IDS.contradicts] = DESCRIPTION_CONTRADICTS_TARGET;
  }
  return Object.keys(questions).length > 0 ? { state, questions } : null;
}

function reading(answers: Record<string, DecisionAnswer>, id: EdgeQuestionId): NoulReading {
  const a = answers[id];
  if (!a || a.type !== "noul") return "unsettled";
  const t = EDGE_THRESHOLDS[id];
  return readNoul(a.probability, t.yes, t.no);
}

export function readEdgeAnswers(res: DecisionResponse): EdgeReadings {
  return {
    [EDGE_QUESTION_IDS.targetFitsType]: reading(res.answers, EDGE_QUESTION_IDS.targetFitsType),
    [EDGE_QUESTION_IDS.relationContradicted]: reading(res.answers, EDGE_QUESTION_IDS.relationContradicted),
    [EDGE_QUESTION_IDS.saysWhy]: reading(res.answers, EDGE_QUESTION_IDS.saysWhy),
    [EDGE_QUESTION_IDS.specific]: reading(res.answers, EDGE_QUESTION_IDS.specific),
    [EDGE_QUESTION_IDS.contradicts]: reading(res.answers, EDGE_QUESTION_IDS.contradicts),
  } as EdgeReadings;
}

/** The truth table. Pure: readings in, warnings out. */
export function interpretEdgeAnswers(
  edge: SpandrelEdge,
  r: EdgeReadings,
  graph: JudgeGraph,
): ValidationWarning[] {
  const target = graph.nodes.get(edge.to);
  const targetLabel = target ? `"${target.name}" (${edge.to})` : edge.to;
  const linkLabel = edge.linkType ? `"${edge.linkType}" link` : "Link";
  const lead = `${linkLabel} to ${targetLabel}`;
  const link = { path: edge.from, relatedPath: edge.to, ...(edge.linkType && { linkType: edge.linkType }) };
  const out: ValidationWarning[] = [];

  if (r[EDGE_QUESTION_IDS.targetFitsType] === "no") {
    out.push({
      ...link,
      type: "link_mismatch",
      subkind: "judged_wrong_kind",
      message: `[link_mismatch.judged_wrong_kind] ${lead}: the target is not the kind of thing a "${edge.linkType}" link points to`,
    });
  }
  if (r[EDGE_QUESTION_IDS.relationContradicted] === "yes") {
    out.push({
      ...link,
      type: "link_mismatch",
      subkind: "judged_contradicted",
      message: `[link_mismatch.judged_contradicted] ${lead}: something in the source or target says this relationship does not hold`,
    });
  }
  if (r[EDGE_QUESTION_IDS.saysWhy] === "no") {
    out.push({
      ...link,
      type: "weak_edge_description",
      subkind: "judged_no_reason",
      message: `[weak_edge_description.judged_no_reason] ${lead}: the description does not say why the target matters to this node`,
    });
  }
  if (r[EDGE_QUESTION_IDS.specific] === "no") {
    out.push({
      ...link,
      type: "weak_edge_description",
      subkind: "judged_generic",
      message: `[weak_edge_description.judged_generic] ${lead}: the description is generic and would fit any link of this type`,
    });
  }
  if (r[EDGE_QUESTION_IDS.contradicts] === "yes") {
    out.push({
      ...link,
      type: "weak_edge_description",
      subkind: "judged_contradicts_target",
      message: `[weak_edge_description.judged_contradicts_target] ${lead}: the description contradicts what the target says about itself`,
    });
  }
  return out;
}

export const edgeJudge: ObjectJudge<SpandrelEdge> = {
  kind: "edge",
  objectId: edgeId,
  buildRequest: buildEdgeRequest,
  interpret(edge, res, graph) {
    return interpretEdgeAnswers(edge, readEdgeAnswers(res), graph);
  },
};

/** Judge every `link` edge in the graph: one Jev request per judged edge. */
export function judgeEdges(graph: JudgeGraph, opts: JudgeRunOptions): Promise<JudgeRunResult> {
  return runJudge(edgeJudge, graph.edges, graph, opts);
}
