import { describe, expect, it } from "vitest";
import type { SpandrelEdge, SpandrelNode } from "../src/compiler/types.js";
import type { DecisionResponse } from "../src/traversal/decision-provider.js";
import { buildEdgeRequest, type EdgeState } from "../src/audit/judge/edges.js";
import { fieldConfirmsLink, fieldNamesNode, MAX_RECORD_FIELDS, recordFields } from "../src/audit/judge/fields.js";
import { buildNodeRequest, interpretNode } from "../src/audit/judge/nodes.js";
import { EDGE_QUESTION_IDS as EQ } from "../src/audit/judge/questions/edge.js";
import {
  NODE_FIELD_CONTRADICTED_PREFIX as CON,
  NODE_FIELD_OUTDATED_PREFIX as OUT,
} from "../src/audit/judge/questions/node.js";
import type { JudgeGraph } from "../src/audit/judge/types.js";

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

  it("stays quiet on no and unsettled", () => {
    expect(conflicts({})).toEqual([]);
    expect(conflicts({ [CON + 0]: 0.1, [OUT + 0]: 0.1, [CON + 1]: 0.1, [OUT + 1]: 0.1 })).toEqual([]);
  });
});

describe("edge judge: source frontmatter", () => {
  const edge: SpandrelEdge = { from: "/tools/checker", to: jane.path, type: "link", linkType: "owned-by" };
  const request = (frontmatter: Record<string, unknown>) =>
    buildEdgeRequest(edge, graphOf([node("/tools/checker", "Checker", frontmatter), jane], [edge]))!;

  it("does not ask whether the relationship is contradicted when a field states it", () => {
    const req = request({ owner: "jane", status: "active" });
    expect(Object.keys(req.questions)).toEqual([EQ.targetFitsType]);
    expect((req.state as EdgeState).source.fields).toBeUndefined();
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
