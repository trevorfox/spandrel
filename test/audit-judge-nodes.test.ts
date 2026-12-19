import { describe, expect, it } from "vitest";
import type { SpandrelNode } from "../src/compiler/types.js";
import type { DecisionProvider, DecisionRequest, DecisionResponse } from "../src/traversal/decision-provider.js";
import type { JudgeGraph } from "../src/audit/judge/types.js";
import {
  buildNodeRequest,
  decideNodeFindings,
  judgeNodes,
  nodeJudge,
  type NodeReadings,
} from "../src/audit/judge/nodes.js";
import {
  NODE_BODY_EXCERPT_CHARS,
  NODE_QUESTION_IDS as Q,
  NODE_SIBLING_QUESTION_PREFIX as SIB,
} from "../src/audit/judge/questions/node.js";
import { excerptWithFlag as excerptAtParagraphs } from "../src/audit/judge/excerpt.js";

// --- fixtures (fictional graph) ---------------------------------------------

function node(p: Partial<SpandrelNode> & { path: string }): SpandrelNode {
  return {
    name: p.path,
    description: `About ${p.path}`,
    nodeType: "leaf",
    depth: p.path.split("/").filter(Boolean).length,
    parent: null,
    children: [],
    content: "",
    frontmatter: {},
    created: null,
    updated: null,
    author: null,
    ...p,
  };
}

function graphOf(nodes: SpandrelNode[]): JudgeGraph {
  return { nodes: new Map(nodes.map((n) => [n.path, n])), edges: [], linkTypes: new Map() };
}

const fixture = graphOf([
  node({
    path: "/",
    name: "Bramblewood Bakery",
    description: "Operating knowledge for a two-shop bakery",
    nodeType: "composite",
    children: ["/recipes"],
  }),
  node({
    path: "/recipes",
    name: "Recipes",
    description: "Recipes the shops bake daily, with the timings bakers follow",
    nodeType: "composite",
    parent: "/",
    children: ["/recipes/sourdough", "/recipes/rye", "/recipes/README", "/recipes/empty"],
    content: "Every recipe here is in production.",
  }),
  node({
    path: "/recipes/sourdough",
    name: "Sourdough",
    description: "The house loaf: a 36-hour cold ferment; open it before changing the starter schedule",
    parent: "/recipes",
    content: "Mix at 6pm.\n\nShape at 8am the day after next.",
  }),
  node({
    path: "/recipes/rye",
    name: "Rye",
    description: "Dense rye loaf baked on Fridays",
    parent: "/recipes",
  }),
  node({
    path: "/recipes/README",
    name: "README",
    description: "Companion notes",
    parent: "/recipes",
    kind: "document",
  }),
  node({ path: "/recipes/empty", name: "Empty", description: "", parent: "/recipes" }),
]);

function noulRes(probs: Record<string, number>): DecisionResponse {
  const answers: DecisionResponse["answers"] = {};
  for (const [k, p] of Object.entries(probs)) answers[k] = { type: "noul", probability: p };
  return { answers, latencyMs: 0 };
}

/** Answer every asked question with `fallback`, overriding some ids. */
function mockProvider(
  fallback: number,
  overrides: Record<string, Record<string, number>> = {},
): DecisionProvider & { calls: DecisionRequest[] } {
  const calls: DecisionRequest[] = [];
  return {
    model: "mock",
    calls,
    async decide(req) {
      calls.push(req);
      const path = (req.state as { node: { path: string } }).node.path;
      const probs: Record<string, number> = {};
      // Sibling and contradiction questions are phrased so "yes" is the bad case; default them to a clear no.
      const badIfYes = (id: string) => id.startsWith(SIB) || id === Q.bodyContradicts;
      for (const id of Object.keys(req.questions))
        probs[id] = overrides[path]?.[id] ?? (badIfYes(id) ? 0.05 : fallback);
      return noulRes(probs);
    },
  };
}

// --- request shape (bundling rule) -----------------------------------------

describe("nodeJudge request shape", () => {
  it("puts every question about a node in one request", () => {
    const req = buildNodeRequest(fixture.nodes.get("/recipes/sourdough")!, fixture)!;
    expect(Object.keys(req.questions).sort()).toEqual(
      [Q.statesClaim, Q.listsContents, Q.topicLabel, Q.saysWhenToOpen, Q.bodyContradicts, Q.bodyAbout, `${SIB}0`, `${SIB}1`].sort(),
    );
    for (const q of Object.values(req.questions)) expect(q.type).toBe("noul");
    // One question per sibling, naming the sibling (sorted by path: Empty, Rye).
    expect((req.questions[`${SIB}0`] as { instructions: string }).instructions).toContain('"Empty"');
    expect((req.questions[`${SIB}1`] as { instructions: string }).instructions).toContain(
      '"Rye", whose own description is "Dense rye loaf baked on Fridays"',
    );
  });

  it("builds state with node and parent, no sibling list, and no empty fields", () => {
    const req = buildNodeRequest(fixture.nodes.get("/recipes/sourdough")!, fixture)!;
    expect(req.state).toEqual({
      node: {
        path: "/recipes/sourdough",
        name: "Sourdough",
        description: "The house loaf: a 36-hour cold ferment; open it before changing the starter schedule",
        body_excerpt: "Mix at 6pm.\n\nShape at 8am the day after next.",
      },
      parent: { name: "Recipes", description: "Recipes the shops bake daily, with the timings bakers follow" },
    });
  });

  it("includes child names for composites and omits siblings and body questions when absent", () => {
    const root = buildNodeRequest(fixture.nodes.get("/")!, fixture)!;
    expect(root.state).toEqual({
      node: { path: "/", name: "Bramblewood Bakery", description: "Operating knowledge for a two-shop bakery" },
      children: ["Recipes"],
    });
    expect(Object.keys(root.questions).some((id) => id.startsWith(SIB))).toBe(false);
    expect(Object.keys(root.questions)).not.toContain(Q.bodyContradicts);
    expect(Object.keys(root.questions)).not.toContain(Q.bodyAbout);

    const recipes = buildNodeRequest(fixture.nodes.get("/recipes")!, fixture)!;
    expect((recipes.state as { children: string[] }).children).toEqual(["Empty", "Rye", "Sourdough"]);
    expect(recipes.state).not.toHaveProperty("siblings");
  });

  it("skips documents and nodes without a description", () => {
    expect(buildNodeRequest(fixture.nodes.get("/recipes/README")!, fixture)).toBeNull();
    expect(buildNodeRequest(fixture.nodes.get("/recipes/empty")!, fixture)).toBeNull();
  });

  it("uses the node path as object id", () => {
    expect(nodeJudge.objectId(fixture.nodes.get("/recipes/rye")!)).toBe("/recipes/rye");
  });
});

// --- body excerpt -----------------------------------------------------------

describe("excerptAtParagraphs", () => {
  it("returns short bodies whole", () => {
    expect(excerptAtParagraphs("One.\n\nTwo.", 100)).toEqual({ text: "One.\n\nTwo.", partial: false });
  });

  it("cuts at a paragraph boundary under the budget", () => {
    const text = ["a".repeat(40), "b".repeat(40), "c".repeat(40)].join("\n\n");
    const ex = excerptAtParagraphs(text, 90);
    expect(ex).toEqual({ text: `${"a".repeat(40)}\n\n${"b".repeat(40)}`, partial: true });
  });

  it("cuts an oversized first paragraph at a sentence end", () => {
    const text = "First sentence is here. " + "word ".repeat(100);
    const ex = excerptAtParagraphs(text, 40);
    expect(ex.partial).toBe(true);
    expect(ex.text).toBe("First sentence is here.");
  });

  it("marks long bodies partial in state and keeps them within budget", () => {
    const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} `.repeat(10).trim()).join("\n\n");
    const g = graphOf([node({ path: "/x", content: long })]);
    const state = buildNodeRequest(g.nodes.get("/x")!, g)!.state as {
      node: { body_excerpt: string; body_excerpt_is_partial?: boolean };
    };
    expect(state.node.body_excerpt.length).toBeLessThanOrEqual(NODE_BODY_EXCERPT_CHARS);
    expect(state.node.body_excerpt_is_partial).toBe(true);
    expect(state.node.body_excerpt.endsWith("\n")).toBe(false);
  });
});

// --- truth table ------------------------------------------------------------

const allYes: NodeReadings = {
  statesClaim: "yes",
  listsContents: "no",
  topicLabel: "no",
  bodyContradicts: "no",
  bodyAbout: "yes",
  saysWhenToOpen: "yes",
  confusableSiblings: [],
};

describe("decideNodeFindings truth table", () => {
  it("a good description gets no findings", () => {
    expect(decideNodeFindings(allYes)).toEqual([]);
  });

  it.each([
    [{ statesClaim: "no", listsContents: "yes", topicLabel: "yes" }, ["contents_list"]],
    [{ statesClaim: "no", listsContents: "yes", topicLabel: "no" }, ["contents_list"]],
    [{ statesClaim: "no", listsContents: "no", topicLabel: "yes" }, ["topic_label"]],
    [{ statesClaim: "no", listsContents: "unsettled", topicLabel: "yes" }, ["topic_label"]],
    [{ statesClaim: "no", listsContents: "no", topicLabel: "no" }, ["no_claim"]],
    [{ statesClaim: "no", listsContents: "unsettled", topicLabel: "unsettled" }, ["no_claim"]],
    [{ statesClaim: "unsettled", listsContents: "yes", topicLabel: "yes" }, []],
    [{ statesClaim: "yes", listsContents: "yes", topicLabel: "yes" }, []],
    [{ statesClaim: "absent", listsContents: "yes", topicLabel: "yes" }, []],
  ] as const)("claim row %o → %o", (partial, expected) => {
    expect(decideNodeFindings({ ...allYes, ...partial })).toEqual(expected);
  });

  it.each([
    ["bodyAbout", "body_mismatch"],
    ["saysWhenToOpen", "no_purpose"],
  ] as const)("%s: no warns %s; unsettled and absent do not", (key, sub) => {
    expect(decideNodeFindings({ ...allYes, [key]: "no" })).toEqual([sub]);
    expect(decideNodeFindings({ ...allYes, [key]: "unsettled" })).toEqual([]);
    expect(decideNodeFindings({ ...allYes, [key]: "absent" })).toEqual([]);
  });

  it("body_contradicts_description: yes warns body_mismatch; unsettled and absent do not", () => {
    expect(decideNodeFindings({ ...allYes, bodyContradicts: "yes" })).toEqual(["body_mismatch"]);
    expect(decideNodeFindings({ ...allYes, bodyContradicts: "unsettled" })).toEqual([]);
    expect(decideNodeFindings({ ...allYes, bodyContradicts: "absent" })).toEqual([]);
  });

  it("both body rows failing still warn body_mismatch once", () => {
    expect(decideNodeFindings({ ...allYes, bodyContradicts: "yes", bodyAbout: "no" })).toEqual(["body_mismatch"]);
  });

  it("any confusable sibling warns indistinct", () => {
    expect(decideNodeFindings({ ...allYes, confusableSiblings: ["Rye"] })).toEqual(["indistinct"]);
  });

  it("independent rows combine", () => {
    expect(
      decideNodeFindings({
        statesClaim: "no",
        listsContents: "yes",
        topicLabel: "no",
        bodyContradicts: "yes",
        bodyAbout: "no",
        saysWhenToOpen: "no",
        confusableSiblings: ["Rye"],
      }),
    ).toEqual(["contents_list", "indistinct", "body_mismatch", "no_purpose"]);
  });
});

describe("nodeJudge.interpret", () => {
  const n = fixture.nodes.get("/recipes/sourdough")!;

  it("emits weak_description with a judged_<subkind> tag on the node path", () => {
    const res = noulRes({
      [Q.statesClaim]: 0.1,
      [Q.listsContents]: 0.9,
      [Q.topicLabel]: 0.2,
      [Q.saysWhenToOpen]: 0.9,
      [`${SIB}0`]: 0.1,
      [`${SIB}1`]: 0.1,
      [Q.bodyContradicts]: 0.1,
      [Q.bodyAbout]: 0.9,
    });
    const ws = nodeJudge.interpret(n, res, fixture);
    expect(ws).toHaveLength(1);
    expect(ws[0].path).toBe("/recipes/sourdough");
    expect(ws[0].type).toBe("weak_description");
    expect(ws[0].message).toMatch(/^\[weak_description\.judged_contents_list\] \S/);
  });

  it("reads the unsettled band as no warning", () => {
    const res = noulRes({
      [Q.statesClaim]: 0.5,
      [Q.listsContents]: 0.5,
      [Q.topicLabel]: 0.5,
      [Q.saysWhenToOpen]: 0.5,
      [`${SIB}0`]: 0.5,
      [`${SIB}1`]: 0.5,
      [Q.bodyContradicts]: 0.5,
      [Q.bodyAbout]: 0.5,
    });
    expect(nodeJudge.interpret(n, res, fixture)).toEqual([]);
  });
});

// --- runner ------------------------------------------------------------------

describe("judgeNodes", () => {
  it("sends exactly one request per judgeable node, each with all its questions", async () => {
    const provider = mockProvider(0.9, {
      // Rye's siblings by path: Empty (0), Sourdough (1).
      "/recipes/rye": { [Q.saysWhenToOpen]: 0.1, [`${SIB}1`]: 0.95 },
    });
    const seen: string[] = [];
    const result = await judgeNodes(fixture, { provider, onRequest: (_k, id) => seen.push(id) });

    expect(seen.sort()).toEqual(["/", "/recipes", "/recipes/rye", "/recipes/sourdough"]);
    expect(provider.calls).toHaveLength(4);
    expect(result.requests).toBe(4);
    for (const req of provider.calls) {
      const path = (req.state as { node: { path: string } }).node.path;
      expect(req).toEqual(buildNodeRequest(fixture.nodes.get(path)!, fixture));
    }
    expect(result.failures).toEqual([]);
    expect(result.warnings.map((w) => w.message.split("]")[0] + "]")).toEqual([
      "[weak_description.judged_indistinct]",
      "[weak_description.judged_no_purpose]",
    ]);
    expect(result.warnings.every((w) => w.path === "/recipes/rye")).toBe(true);
    expect(result.warnings[0].message).toContain('Confusable with: "Sourdough"');
  });

  it("reports a failed call as a failure, not as a finding", async () => {
    const provider: DecisionProvider = {
      model: "mock",
      async decide(req) {
        if ((req.state as { node: { path: string } }).node.path === "/recipes/rye") throw new Error("boom");
        return noulRes(Object.fromEntries(Object.keys(req.questions).map((k) => [k, k.startsWith(SIB) || k === Q.bodyContradicts ? 0.05 : 0.9])));
      },
    };
    const result = await judgeNodes(fixture, { provider });
    expect(result.failures).toEqual([{ judge: "node", objectId: "/recipes/rye", error: "boom" }]);
    expect(result.warnings).toEqual([]);
  });
});
