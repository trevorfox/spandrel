/**
 * The compiler gives a link in a page's text the type `mentions` and uses the
 * words of the link as its description. The author wrote neither, so no rule
 * may fault them for it. The same link declared in frontmatter is theirs.
 */
import { describe, expect, it } from "vitest";
import { edgeJudge } from "../src/audit/judge/edges.js";
import { compile } from "../src/compiler/compiler.js";
import { runAuditPass } from "../src/compiler/audit-pass.js";
import { page, withGraph } from "./finding-fixtures.js";

const NOW = "2026-06-01T00:00:00.000Z";
const FLOUR = page("name: Flour\ndescription: Which flour goes in which bread and why");

/** Compile a bakery whose `/bread` page is `bread`, and run every offline rule. */
const audit = (bread: string, extra: Record<string, string> = {}) =>
  withGraph({ "index.md": page("name: Bakery\ndescription: A bakery and what it bakes", "bread flour"), "bread.md": bread, "flour.md": FLOUR, ...extra }, async (dir) => {
    const store = await compile(dir);
    await runAuditPass(store, NOW);
    const nodes = new Map((await store.getAllNodes()).map((n) => [n.path, n]));
    const edges = await store.getEdges();
    const graph = { nodes, edges, linkTypes: new Map() };
    const judged = edges.filter((e) => e.from === "/bread" && edgeJudge.buildRequest(e, graph) !== null);
    const about = (type: string) => store.getWarnings().then((ws) => ws.filter((w) => w.path === "/bread" && w.type === type));
    return {
      judged: judged.length,
      weak: (await about("weak_edge_description")).map((w) => w.subkind),
      types: [...(await about("unknown_link_type")), ...(await about("underused_link_type"))].map((w) => w.linkType),
      broken: (await about("broken_link")).map((w) => w.relatedPath),
    };
  });

const bread = (links: string, body: string) => page(`name: Bread\ndescription: The loaves we bake every morning${links && `\nlinks:\n${links}`}`, body);
const declared = (description?: string) => `  - { to: /flour, type: mentions${description ? `, description: ${description}` : ""} }`;

describe("links in a page's text", () => {
  it.each([
    ["the name of the page", "We use good [Flour](/flour)."],
    ["no words at all", "We use good flour. [](/flour)"],
    ["under a heading", "## Contents\n\n- [flour](/flour)"],
  ])("are not judged on their description: %s", async (_, body) => {
    expect(await audit(bread("", body))).toMatchObject({ weak: [], judged: 0 });
  });

  it("are still reported when they lead nowhere", async () => {
    expect((await audit(bread("", "See [Yeast](/yeast)."))).broken).toEqual(["/yeast"]);
  });

  it("do not make their type unknown or underused", async () => {
    const config = { "_links/config.yaml": "enforce: true\nmin_uses: 3\ntypes: {}\n" };
    expect((await audit(bread("", "We use [Flour](/flour)."), config)).types).toEqual([]);
    const typed = await audit(bread("  - { to: /flour, type: needs, description: The base of every loaf }", "Bread."), config);
    expect(typed.types).toEqual(["needs", "needs"]);
  });
});

describe("links declared with type `mentions`", () => {
  it("are judged like any other declared link", async () => {
    expect(await audit(bread(declared("flour"), "Bread."))).toMatchObject({ weak: ["tautologous"], judged: 1 });
    expect(await audit(bread(declared(), "Bread."))).toMatchObject({ weak: ["missing"], judged: 1 });
    expect(await audit(bread(declared("Why rye needs a longer rest"), "Bread."))).toMatchObject({ weak: [], judged: 1 });
  });

  it("are told apart from a link in the text to the same page", async () => {
    expect(await audit(bread(declared("Why rye needs a longer rest"), "We use [Flour](/flour)."))).toMatchObject({ weak: [], judged: 1 });
    expect(await audit(bread(declared(), "We use [Flour](/flour)."))).toMatchObject({ weak: ["missing"], judged: 1 });
  });
});
