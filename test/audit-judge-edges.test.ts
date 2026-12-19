import { describe, expect, it } from "vitest";
import type { LinkTypeInfo, SpandrelEdge, SpandrelNode } from "../src/compiler/types.js";
import type { DecisionProvider, DecisionRequest, DecisionResponse } from "../src/traversal/decision-provider.js";
import {
  buildEdgeRequest,
  edgeJudge,
  interpretEdgeAnswers,
  judgeEdges,
  readEdgeAnswers,
  type EdgeReadings,
  type EdgeState,
} from "../src/audit/judge/edges.js";
import { EXCERPT_CHAR_BUDGET, EXCERPT_ELLIPSIS, excerptBody } from "../src/audit/judge/excerpt.js";
import { EDGE_QUESTION_IDS as Q } from "../src/audit/judge/questions/edge.js";
import type { JudgeGraph } from "../src/audit/judge/types.js";

function node(path: string, name: string, description: string, content = ""): SpandrelNode {
  return {
    path,
    name,
    description,
    nodeType: "leaf",
    depth: path.split("/").length - 1,
    parent: "/",
    children: [],
    content,
    frontmatter: {},
    created: null,
    updated: null,
    author: null,
  };
}

const ACME = node("/clients/acme-widgets", "Acme Widgets", "Mid-size widget maker on the Growth plan", "Acme renewed in March.\n\nThey use the reporting add-on.");
const TEAM = node("/teams/blue-squad", "Blue Squad", "Account team for manufacturing clients");
const NOTE = node("/notes/standup-0412", "Standup 4/12", "Notes from a daily standup");

function graph(edges: SpandrelEdge[], linkTypes: LinkTypeInfo[] = [{ stem: "owned-by", description: "The team accountable for this thing" }]): JudgeGraph {
  return {
    nodes: new Map([ACME, TEAM, NOTE].map((n) => [n.path, n])),
    edges,
    linkTypes: new Map(linkTypes.map((t) => [t.stem, t])),
  };
}

const typedDescribed: SpandrelEdge = {
  from: ACME.path,
  to: TEAM.path,
  type: "link",
  linkType: "owned-by",
  description: "Blue Squad runs Acme's renewals and QBRs",
};
const typedOnly: SpandrelEdge = { from: ACME.path, to: NOTE.path, type: "link", linkType: "owned-by" };
const describedOnly: SpandrelEdge = { from: ACME.path, to: NOTE.path, type: "link", description: "related notes" };

const ALL = [Q.targetFitsType, Q.relationContradicted, Q.saysWhy, Q.specific, Q.contradicts];

function noulResponse(probs: Partial<Record<string, number>>): DecisionResponse {
  const answers: DecisionResponse["answers"] = {};
  for (const [k, p] of Object.entries(probs)) answers[k] = { type: "noul", probability: p! };
  return { answers, latencyMs: 1 };
}

function readings(over: Partial<EdgeReadings>): EdgeReadings {
  return {
    [Q.targetFitsType]: "unsettled",
    [Q.relationContradicted]: "unsettled",
    [Q.saysWhy]: "unsettled",
    [Q.specific]: "unsettled",
    [Q.contradicts]: "unsettled",
    ...over,
  } as EdgeReadings;
}

describe("excerptBody", () => {
  it("returns short bodies whole and empty bodies as empty", () => {
    expect(excerptBody("One.\n\nTwo.")).toBe("One.\n\nTwo.");
    expect(excerptBody("   \n\n  ")).toBe("");
  });

  it("cuts at a paragraph boundary under the budget and marks the cut", () => {
    const body = ["a".repeat(40), "b".repeat(40), "c".repeat(40)].join("\n\n");
    const out = excerptBody(body, 90);
    expect(out).toBe(`${"a".repeat(40)}\n\n${"b".repeat(40)}\n\n${EXCERPT_ELLIPSIS}`);
  });

  it("cuts a single over-budget paragraph at a word boundary", () => {
    const body = Array.from({ length: 400 }, (_, i) => `word${i}`).join(" ");
    const out = excerptBody(body);
    expect(out.length).toBeLessThanOrEqual(EXCERPT_CHAR_BUDGET);
    expect(out.endsWith(EXCERPT_ELLIPSIS)).toBe(true);
    expect(body.startsWith(out.slice(0, -EXCERPT_ELLIPSIS.length))).toBe(true);
    expect(out.slice(0, -EXCERPT_ELLIPSIS.length).endsWith(" ")).toBe(false);
  });
});

describe("edge judge — request shape (one request per edge)", () => {
  it("bundles validity and all description questions in one request", () => {
    const req = buildEdgeRequest(typedDescribed, graph([typedDescribed]))!;
    expect(Object.keys(req.questions).sort()).toEqual([...ALL].sort());
    for (const q of Object.values(req.questions)) expect(q.type).toBe("noul");
    const state = req.state as EdgeState;
    expect(state.source).toMatchObject({ path: ACME.path, name: "Acme Widgets", description: ACME.description });
    expect(state.source.body_excerpt).toContain("reporting add-on");
    expect(state.target).toEqual({ path: TEAM.path, name: "Blue Squad", description: TEAM.description });
    expect(state.link).toEqual({
      type: "owned-by",
      type_description: "The team accountable for this thing",
      description: typedDescribed.description,
    });
  });

  it("still asks validity when the edge has no description", () => {
    const req = buildEdgeRequest(typedOnly, graph([typedOnly]))!;
    expect(Object.keys(req.questions)).toEqual([Q.targetFitsType, Q.relationContradicted]);
    expect((req.state as EdgeState).link).toEqual({ type: "owned-by", type_description: "The team accountable for this thing" });
  });

  it("asks whether the link reads as a relationship, not whether the target is what the type names", () => {
    // `tests`, `guides` and `documents` read as nouns too: asked what the type
    // "names", the model expects a page of tests, not the thing tested.
    const q = buildEdgeRequest(typedOnly, graph([typedOnly], []))!.questions[Q.targetFitsType];
    if (q.type !== "noul") throw new Error("expected noul");
    const text = JSON.stringify(q);
    expect(text).toContain("as the subject");
    expect(text).not.toMatch(/link type names|link points to/);
  });

  it("accepts any common sense of a type nobody defined, and holds a defined one to its definition", () => {
    const ask = (types?: []) => JSON.stringify(buildEdgeRequest(typedOnly, types ? graph([typedOnly], types) : graph([typedOnly]))!.questions[Q.targetFitsType]);
    expect(ask([])).toMatch(/no definition.*one common sense.*about the page itself/);
    expect(ask([])).toContain("as the subject");
    expect(ask()).not.toMatch(/no definition|common sense/);
  });

  it("omits type_description when the link type is not declared", () => {
    const req = buildEdgeRequest(typedOnly, graph([typedOnly], []))!;
    expect((req.state as EdgeState).link).toEqual({ type: "owned-by" });
  });

  it("asks only description questions for an untyped described link", () => {
    const req = buildEdgeRequest(describedOnly, graph([describedOnly]))!;
    expect(Object.keys(req.questions).sort()).toEqual([Q.saysWhy, Q.specific, Q.contradicts].sort());
  });

  it("does not ask why a page links to its own child; still asks the other description questions", () => {
    const clients = node("/clients", "Clients", "Every client account");
    const g = graph([]);
    g.nodes.set(clients.path, clients);
    g.nodes.set(ACME.path, { ...ACME, parent: "/clients" });
    const req = buildEdgeRequest(
      { from: "/clients", to: ACME.path, type: "link", linkType: "owned-by", description: "Widget maker on the Growth plan" },
      g,
    )!;
    expect(Object.keys(req.questions).sort()).toEqual(
      [Q.targetFitsType, Q.relationContradicted, Q.specific, Q.contradicts].sort(),
    );
  });

  it("skips hierarchy, authored_by, bare and broken edges", () => {
    const g = graph([]);
    expect(buildEdgeRequest({ from: "/", to: ACME.path, type: "hierarchy" }, g)).toBeNull();
    expect(buildEdgeRequest({ from: ACME.path, to: TEAM.path, type: "authored_by" }, g)).toBeNull();
    expect(buildEdgeRequest({ from: ACME.path, to: TEAM.path, type: "link" }, g)).toBeNull();
    expect(buildEdgeRequest({ from: ACME.path, to: "/missing", type: "link", linkType: "owned-by" }, g)).toBeNull();
    // Inline body links: the compiler sets the type and uses the anchor text as the description.
    expect(buildEdgeRequest({ from: ACME.path, to: TEAM.path, type: "link", linkType: "mentions", description: "the team" }, g)).toBeNull();
  });
});

describe("edge judge — truth table", () => {
  const g = graph([typedDescribed]);

  it("no warnings when everything is unsettled", () => {
    expect(interpretEdgeAnswers(typedDescribed, readings({}), g)).toEqual([]);
  });

  it("no warnings for a good edge", () => {
    const r = readings({
      [Q.targetFitsType]: "yes",
      [Q.relationContradicted]: "no",
      [Q.saysWhy]: "yes",
      [Q.specific]: "yes",
      [Q.contradicts]: "no",
    });
    expect(interpretEdgeAnswers(typedDescribed, r, g)).toEqual([]);
  });

  it("target_fits_link_type no → link_mismatch on the source path, naming the target", () => {
    const [w, ...rest] = interpretEdgeAnswers(typedDescribed, readings({ [Q.targetFitsType]: "no" }), g);
    expect(rest).toEqual([]);
    expect(w.type).toBe("link_mismatch");
    expect(w.path).toBe(ACME.path);
    expect(w.message).toContain("[link_mismatch.judged_wrong_kind]");
    expect(w.message).toContain("Blue Squad");
    expect(w.message).toContain(TEAM.path);
  });

  const qualityCases: Array<[string, Partial<EdgeReadings>, string]> = [
    ["description_says_why no", { [Q.saysWhy]: "no" }, "judged_no_reason"],
    ["description_specific_to_pair no", { [Q.specific]: "no" }, "judged_generic"],
    ["description_contradicts_target yes", { [Q.contradicts]: "yes" }, "judged_contradicts_target"],
  ];
  for (const [label, over, subkind] of qualityCases) {
    it(`${label} → weak_edge_description.${subkind}`, () => {
      const ws = interpretEdgeAnswers(typedDescribed, readings(over), g);
      expect(ws).toHaveLength(1);
      expect(ws[0].type).toBe("weak_edge_description");
      expect(ws[0].path).toBe(ACME.path);
      expect(ws[0].message).toContain(`[weak_edge_description.${subkind}]`);
      expect(ws[0].message).toContain("Blue Squad");
    });
  }

  it("each failure reports independently", () => {
    const r = readings({
      [Q.targetFitsType]: "no",
      [Q.relationContradicted]: "yes",
      [Q.saysWhy]: "no",
      [Q.specific]: "no",
      [Q.contradicts]: "yes",
    });
    const types = interpretEdgeAnswers(typedDescribed, r, g).map((w) => w.message.match(/^\[([^\]]+)\]/)![1]);
    expect(types).toEqual([
      "link_mismatch.judged_wrong_kind",
      "link_mismatch.judged_contradicted",
      "weak_edge_description.judged_no_reason",
      "weak_edge_description.judged_generic",
      "weak_edge_description.judged_contradicts_target",
    ]);
  });

  it("the opposite pole of each question never warns", () => {
    const r = readings({ [Q.targetFitsType]: "yes", [Q.saysWhy]: "yes", [Q.specific]: "yes", [Q.contradicts]: "no" });
    expect(interpretEdgeAnswers(typedDescribed, r, g)).toEqual([]);
  });

  it("reads probabilities through the yes/no thresholds, missing answers as unsettled", () => {
    expect(readEdgeAnswers(noulResponse({ [Q.targetFitsType]: 0.1, [Q.saysWhy]: 0.5, [Q.contradicts]: 0.9 }))).toEqual({
      [Q.targetFitsType]: "no",
      [Q.relationContradicted]: "unsettled",
      [Q.saysWhy]: "unsettled",
      [Q.specific]: "unsettled",
      [Q.contradicts]: "yes",
    });
  });
});

describe("judgeEdges", () => {
  function mockProvider(answer: (req: DecisionRequest) => DecisionResponse | Error) {
    const calls: DecisionRequest[] = [];
    const provider: DecisionProvider = {
      model: "mock",
      async decide(req) {
        calls.push(req);
        const out = answer(req);
        if (out instanceof Error) throw out;
        return out;
      },
    };
    return { provider, calls };
  }

  const hierarchy: SpandrelEdge = { from: "/", to: ACME.path, type: "hierarchy" };
  const authored: SpandrelEdge = { from: ACME.path, to: TEAM.path, type: "authored_by" };

  it("sends one request per judged edge and turns answers into warnings", async () => {
    const g = graph([hierarchy, authored, typedDescribed, typedOnly]);
    const { provider, calls } = mockProvider((req) => {
      const target = (req.state as EdgeState).target.path;
      const p = target === NOTE.path ? 0.05 : 0.95;
      const probs: Record<string, number> = {};
      // Contradiction questions are phrased so "yes" is the bad case.
      for (const id of Object.keys(req.questions))
        probs[id] = id === Q.contradicts || id === Q.relationContradicted ? 0.05 : p;
      return { ...noulResponse(probs), inputTokens: 100 };
    });
    const seen: string[] = [];
    const res = await judgeEdges(g, { provider, onRequest: (_k, id) => seen.push(id) });

    expect(calls).toHaveLength(2);
    expect(res.requests).toBe(2);
    expect(res.inputTokens).toBe(200);
    expect(res.failures).toEqual([]);
    const byTarget = new Map(calls.map((c) => [(c.state as EdgeState).target.path, Object.keys(c.questions).sort()]));
    expect(byTarget.get(TEAM.path)).toEqual([...ALL].sort());
    expect(byTarget.get(NOTE.path)).toEqual([Q.relationContradicted, Q.targetFitsType].sort());
    expect(seen.sort()).toEqual([
      "/clients/acme-widgets -[owned-by]-> /notes/standup-0412",
      "/clients/acme-widgets -[owned-by]-> /teams/blue-squad",
    ]);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toMatchObject({ path: ACME.path, type: "link_mismatch" });
    expect(res.warnings[0].message).toContain("Standup 4/12");
  });

  it("reports a failed call as a failure, not a warning", async () => {
    const g = graph([typedOnly]);
    const { provider } = mockProvider(() => new Error("boom"));
    const res = await judgeEdges(g, { provider });
    expect(res.warnings).toEqual([]);
    expect(res.failures).toEqual([{ judge: "edge", objectId: edgeJudge.objectId(typedOnly), error: "boom" }]);
  });
});
