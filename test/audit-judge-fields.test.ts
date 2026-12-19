import { describe, expect, it } from "vitest";
import type { SpandrelEdge, SpandrelNode } from "../src/compiler/types.js";
import type { DecisionResponse } from "../src/traversal/decision-provider.js";
import { buildEdgeRequest, edgeJudge, type EdgeState } from "../src/audit/judge/edges.js";
import { fieldConfirmsLink, fieldNamesNode, MAX_RECORD_FIELDS, recordFields } from "../src/audit/judge/fields.js";
import { buildNodeRequest, interpretNode } from "../src/audit/judge/nodes.js";
import { EDGE_QUESTION_IDS as EQ } from "../src/audit/judge/questions/edge.js";
import {
  NODE_FIELD_CONTRADICTED_PREFIX as CON,
  NODE_FIELD_OUTDATED_PREFIX as OUT,
} from "../src/audit/judge/questions/node.js";
import { planJudges, runJudges } from "../src/audit/judge/index.js";
import type { JudgeGraph } from "../src/audit/judge/types.js";
import { describeFinding } from "../src/audit/levels.js";

function node(path: string, name: string, frontmatter: Record<string, unknown> = {}, content = ""): SpandrelNode {
  return {
    path, name, description: `${name} page`, nodeType: "leaf", depth: 2, parent: null, children: [],
    content, frontmatter, created: null, updated: null, author: null,
  };
}

function graphOf(nodes: SpandrelNode[], edges: SpandrelEdge[] = []): JudgeGraph {
  return { nodes: new Map(nodes.map((n) => [n.path, n])), edges, linkTypes: new Map() };
}

const jane = node("/people/jane-doe", "Jane Doe");

describe("recordFields", () => {
  it("keeps short values and drops structure, links, URLs, emails and long text", () => {
    const fields = recordFields(
      node("/x", "X", {
        name: "X", description: "d", links: [{ to: "/y" }], author: "/people/jane-doe", updated: "2026-01-01",
        status: "lost", seats: 5, paid: false, due: new Date("2026-05-01T00:00:00Z"), tags: ["a", "b"],
        nested: { a: 1 }, mixed: ["a", { b: 1 }], empty: " ", none: null,
        site: "https://example.com", contact: "jane@example.com", notes: "long ".repeat(60),
      }),
    );
    expect(fields).toEqual([
      { key: "status", value: "lost" },
      { key: "seats", value: "5" },
      { key: "paid", value: "false" },
      { key: "due", value: "2026-05-01" },
      { key: "tags", value: "a, b" },
    ]);
  });

  it("drops a value that only restates the page's own address", () => {
    expect(recordFields(node("/clients/elm", "Elm Cafe", { slug: "elm", status: "lost" }))).toEqual([
      { key: "status", value: "lost" },
    ]);
  });

  it.each<[string, unknown]>([
    ["a date", new Date("2026-05-01T00:00:00Z")],
    ["a date with a time", new Date("2026-05-01T14:30:00Z")],
    ["a date that went through JSON", JSON.parse(JSON.stringify(new Date("2026-05-01T00:00:00Z")))],
    ["a time without fractions", "2026-05-01T14:30:00Z"],
    ["a time zone: the day as written", "2026-05-01T00:30:00+02:00"],
    ["a date that is already short", "2026-05-01"],
  ])("gives the plain date for %s", (_, due) => {
    expect(recordFields(node("/x", "X", { due }))).toEqual([{ key: "due", value: "2026-05-01" }]);
  });

  it("shortens dates in a list, and leaves other text alone", () => {
    const iso = "2026-05-01T00:00:00.000Z";
    const value = (v: unknown) => recordFields(node("/x", "X", { v }))[0].value;
    expect(value([iso, "2026-06-01T00:00:00.000Z"])).toBe("2026-05-01, 2026-06-01");
    expect(value(`moved from ${iso}`)).toBe(`moved from ${iso}`);
    expect(value("2026-99-99T00:00:00Z")).toBe("2026-99-99T00:00:00Z");
  });

  it("caps the number of fields", () => {
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`f${i}`, i]));
    expect(recordFields(node("/x", "X", many))).toHaveLength(MAX_RECORD_FIELDS);
  });
});

describe("fieldNamesNode", () => {
  it.each(["Jane Doe", "jane", "jane-doe", "/people/jane-doe", "Sam Poe, Jane Doe"])("matches %s", (value) => {
    expect(fieldNamesNode({ key: "owner", value }, jane)).toBe(true);
  });
  it.each(["Sam Poe", "Jane Smith", "active", "/people/sam-poe", "—"])("does not match %s", (value) => {
    expect(fieldNamesNode({ key: "owner", value }, jane)).toBe(false);
  });
});

describe("fieldConfirmsLink", () => {
  const says = (key: string, linkType: string, value = "Jane Doe") => fieldConfirmsLink({ key, value }, linkType, jane);

  it.each([["owner", "owned-by"], ["reviewer", "reviewed-by"], ["depends_on", "depends-on"], ["manager", "managed-by"]])(
    "%s confirms %s",
    (key, type) => expect(says(key, type)).toBe(true),
  );
  it.each([["former_owner", "owned-by"], ["replaced", "depends-on"], ["reviewer", "owned-by"], ["owner", "previously-owned-by"], ["project", "product"]])(
    "%s does not confirm %s",
    (key, type) => expect(says(key, type)).toBe(false),
  );
  // The same words the other way round say the opposite.
  it.each([
    ["owner", "owns"], ["owner", "owner-of"], ["replaced_by", "replaces"], ["blocks", "blocked-by"],
    ["covers", "covered-by"], ["parent", "parent-of"], ["reports", "reports-to"], ["dependents", "depends-on"],
  ])("%s does not confirm %s, nor the reverse", (a, b) => {
    expect(says(a, b)).toBe(false);
    expect(says(b, a)).toBe(false);
  });
  it.each([["owners", "owner"], ["part_of", "part-of"], ["is_owned_by", "owned-by"], ["replaced_by", "replaced-by"], ["has_owner", "owned-by"]])(
    "%s confirms %s",
    (key, type) => expect(says(key, type)).toBe(true),
  );
  it("needs the field to name the target", () => {
    expect(says("owner", "owned-by", "Sam Poe")).toBe(false);
  });
});

describe("node judge: frontmatter vs body", () => {
  const page = node("/clients/elm", "Elm Cafe", { status: "lost", tier: "gold" }, "We are waiting for their reply.");
  const graph = graphOf([page]);
  const answer = (over: Record<string, number>): DecisionResponse => {
    const req = buildNodeRequest(page, graph)!;
    const answers: DecisionResponse["answers"] = {};
    for (const id of Object.keys(req.questions)) answers[id] = { type: "noul", probability: over[id] ?? 0.5 };
    return { answers, latencyMs: 0 };
  };
  const conflicts = (over: Record<string, number>) =>
    interpretNode(page, answer(over), graph).filter((w) => w.type === "content_conflict");

  it("asks two questions per field in the one node request, naming the field", () => {
    const { questions, state } = buildNodeRequest(page, graph)!;
    for (const id of [CON + 0, OUT + 0]) {
      expect(questions[id].instructions).toContain("`status`");
      expect(questions[id].instructions).toContain('"lost"');
    }
    expect(questions[CON + 1].instructions).toContain("`tier`");
    expect(JSON.stringify(state)).not.toContain("gold");
  });

  it("asks nothing about fields when there is no body to compare", () => {
    const bare = node("/clients/elm", "Elm Cafe", { status: "lost" });
    const ids = Object.keys(buildNodeRequest(bare, graphOf([bare]))!.questions);
    expect(ids.some((id) => id.startsWith(CON) || id.startsWith(OUT))).toBe(false);
  });

  it("warns once per page when either question is yes, naming every field", () => {
    expect(conflicts({ [CON + 0]: 0.9 })).toHaveLength(1);
    expect(conflicts({ [OUT + 0]: 0.9 })).toHaveLength(1);
    const both = conflicts({ [CON + 0]: 0.9, [OUT + 0]: 0.9 });
    expect(both).toHaveLength(1);
    expect(both[0].message).toContain('[content_conflict.judged_frontmatter] Frontmatter says status: "lost"');
    const two = conflicts({ [CON + 0]: 0.9, [CON + 1]: 0.9 });
    expect(two).toHaveLength(1);
    expect(two[0].message).toContain('status: "lost", tier: "gold"');
  });

  it("sends more of the body when there are fields to compare", () => {
    const body = ["Opening.", ..."abcdefgh".split("").map((c) => c.repeat(400)), "Deal state: open."].join("\n\n");
    const excerpt = (fm: Record<string, unknown>) => {
      const n = node("/clients/elm", "Elm Cafe", fm, body);
      return (buildNodeRequest(n, graphOf([n]))!.state as { node: { body_excerpt: string } }).node.body_excerpt;
    };
    expect(excerpt({ status: "lost" })).toContain("Deal state: open.");
    expect(excerpt({})).not.toContain("Deal state: open.");
  });

  it("shows people the same plain date the model is sent", () => {
    for (const ends of [new Date("2026-05-01T00:00:00Z"), "2026-05-01T00:00:00.000Z"]) {
      const lease = node("/leases/mill", "Mill lease", { ends }, "The lease now runs to 2027.");
      const g = graphOf([lease]);
      const req = buildNodeRequest(lease, g)!;
      expect(req.questions[CON + 0].instructions).toContain('`ends` as "2026-05-01".');
      expect(JSON.stringify(req)).not.toContain("T00:00");
      const [w] = interpretNode(lease, { answers: { [CON + 0]: { type: "noul", probability: 0.9 } }, latencyMs: 0 }, g);
      expect(w.message).toContain('Frontmatter says ends: "2026-05-01",');
      expect(w.data?.fields).toEqual([{ name: "ends", value: "2026-05-01" }]);
      expect(describeFinding(w).detail).toContain('ends: "2026-05-01"');
    }
  });

  it("stays quiet on no and unsettled", () => {
    expect(conflicts({})).toEqual([]);
    expect(conflicts({ [CON + 0]: 0.1, [OUT + 0]: 0.1, [CON + 1]: 0.1, [OUT + 1]: 0.1 })).toEqual([]);
  });
});

describe("edge judge: source frontmatter", () => {
  const edge: SpandrelEdge = { from: "/tools/checker", to: jane.path, type: "link", linkType: "owned-by" };
  const request = (frontmatter: Record<string, unknown>) =>
    edgeJudge.buildRequest(edge, graphOf([node("/tools/checker", "Checker", frontmatter), jane], [edge]))!;

  it("asks nothing about the relationship when a field states it", () => {
    expect(request({ owner: "jane", status: "active" })).toBeNull();
    const described = { ...edge, description: "Jane answers questions about the checker" };
    const req = buildEdgeRequest(described, graphOf([node("/tools/checker", "Checker", { owner: "jane" }), jane]))!;
    expect(Object.keys(req.questions).sort()).toEqual([EQ.contradicts, EQ.saysWhy, EQ.specific].sort());
    expect((req.state as EdgeState).source.fields).toBeUndefined();
  });

  it("finds the confirming field wherever it is on the page", () => {
    const many = Object.fromEntries(Array.from({ length: MAX_RECORD_FIELDS }, (_, i) => [`f${i}`, i]));
    expect(request({ ...many, owner: "jane" })).toBeNull();
  });

  it("still asks when a field says the opposite relationship", () => {
    const owns = { ...edge, linkType: "owns" };
    const req = buildEdgeRequest(owns, graphOf([node("/tools/checker", "Checker", { owner: "jane" }), jane]))!;
    expect(Object.keys(req.questions)).toEqual([EQ.targetFitsType, EQ.relationContradicted]);
  });

  it("does not call a link to the person who looks after a record the wrong kind", async () => {
    // A page about an outside company. A model that reads the link as "Jane
    // owns the company" says no to every question about the link's kind.
    const g = (frontmatter: Record<string, unknown>) =>
      graphOf([node("/suppliers/mill", "North Mill", frontmatter, "A flour mill in the next valley."), jane], [{ ...edge, from: "/suppliers/mill" }]);
    const run = async (graph: JudgeGraph) => {
      const plan = planJudges(graph, ["edges"]);
      const provider = {
        decide: async (req: { questions: object }) => ({
          answers: Object.fromEntries(Object.keys(req.questions).map((id) => [id, { type: "noul" as const, probability: 0.1 }])),
          latencyMs: 0,
        }),
      };
      const result = await runJudges(graph, plan, { provider: provider as never });
      expect(result.requests).toBe(plan.requests.edges);
      return { requests: result.requests, found: result.warnings.map((w) => w.subkind) };
    };
    expect(await run(g({ owner: "jane" }))).toEqual({ requests: 0, found: [] });
    expect(await run(g({ status: "active" }))).toEqual({ requests: 1, found: ["judged_wrong_kind"] });
  });

  it("still asks when a field names the target but says something else", () => {
    const req = request({ former_owner: "Jane Doe" });
    expect(Object.keys(req.questions)).toContain(EQ.relationContradicted);
    expect((req.state as EdgeState).source.fields).toEqual({ former_owner: "Jane Doe" });
  });

  it("sends the fields with the question when none of them states the relationship", () => {
    const req = request({ owner: "Sam Poe" });
    expect(Object.keys(req.questions)).toContain(EQ.relationContradicted);
    expect((req.state as EdgeState).source.fields).toEqual({ owner: "Sam Poe" });
  });

  it("sends no empty fields object", () => {
    expect("fields" in (request({}).state as EdgeState).source).toBe(false);
  });
});
