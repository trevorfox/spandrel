/**
 * Age alone says little: an old page can be perfectly right. So age is counted
 * once for the whole graph, and a page gets a finding of its own only when its
 * dates are compared with those of other pages. Everything works from
 * `updated` on the nodes, wherever it came from.
 */
import { describe, expect, it, vi } from "vitest";
import { describeFinding, factsOf, identityOf, mergeFindings, FINDING_TYPES, findingType } from "../src/audit/levels.js";
import { runAuditPass } from "../src/compiler/audit-pass.js";
import { compile } from "../src/compiler/compiler.js";
import { loadLinksConfig } from "../src/links/config.js";
import type { LinkTypeInfo, SpandrelEdge, SpandrelNode, ValidationWarning } from "../src/compiler/types.js";
import { InMemoryGraphStore } from "../src/storage/in-memory-graph-store.js";
import { page, withGraph } from "./finding-fixtures.js";

const NOW = "2026-06-01T00:00:00Z";
const ago = (days: number) => new Date(Date.parse(NOW) - days * 86_400_000).toISOString();

type Link = string | [to: string, type: string | undefined];
interface Page { age?: number | null; links?: Link[]; text?: string[]; kind?: "document"; name?: string }

/** Audit a made-up graph and return its staleness findings. Folders get no date unless one is given. */
async function stale(pages: Record<string, Page>, types: LinkTypeInfo[] = []): Promise<ValidationWarning[]> {
  const all: Record<string, Page> = { "/": {}, ...pages };
  const parentOf = (p: string) => (p === "/" ? null : p.slice(0, p.lastIndexOf("/")) || "/");
  const store = new InMemoryGraphStore();
  const edges: SpandrelEdge[] = [];
  for (const [path, p] of Object.entries(all)) {
    const declared = (p.links ?? []).map((l) => (typeof l === "string" ? { to: l, type: "needs" as string | undefined } : { to: l[0], type: l[1] }));
    const node: SpandrelNode = {
      path, name: p.name ?? path, description: "What this page says and when a baker should open it", nodeType: "leaf",
      depth: path.split("/").filter(Boolean).length, parent: parentOf(path), children: Object.keys(all).filter((c) => parentOf(c) === path),
      content: "flour ".repeat(60), frontmatter: { links: declared }, created: null,
      updated: p.age === undefined || p.age === null ? null : ago(p.age), author: null, ...(p.kind && { kind: p.kind }),
    };
    await store.setNode(node);
    for (const l of declared) edges.push({ from: path, to: l.to, type: "link", ...(l.type && { linkType: l.type }), description: "Why it matters here" });
    for (const to of p.text ?? []) edges.push({ from: path, to, type: "link", linkType: "mentions", description: "flour" });
  }
  await store.replaceEdges(edges);
  await store.replaceLinkTypes(new Map(types.map((t) => [t.stem, t])));
  await runAuditPass(store, NOW);
  return (await store.getWarnings()).filter((w) => w.type === "staleness");
}
const of = (ws: ValidationWarning[], subkind: string) => ws.filter((w) => w.subkind === subkind);
const behind = async (pages: Record<string, Page>, types?: LinkTypeInfo[]) => of(await stale(pages, types), "linked_newer");
const pathsOf = (ws: ValidationWarning[]) => ws.map((w) => w.path).sort();

describe("age alone", () => {
  it("is counted once, on the root page", async () => {
    const ws = await stale({ "/a": { age: 200 }, "/b": { age: 300 }, "/c": { age: 180 }, "/d": { age: 5 } });
    expect(ws).toEqual([
      {
        path: "/", type: "staleness", subkind: "graph_age", data: { pageCount: 2, pageTotal: 4, days: 180 },
        message: "[staleness.graph_age] 2 of 4 pages were not updated in 180 days (subkind: graph_age)",
      },
    ]);
    expect(describeFinding(ws[0])).toEqual({ title: "Share of old pages", detail: "2 of 4 pages were not updated in 180 days." });
  });

  it("counts only pages with a date, and no companion files", async () => {
    const [w] = await stale({ "/a": { age: 200 }, "/b": {}, "/README": { age: 900, kind: "document" } });
    expect(w.data).toEqual({ pageCount: 1, pageTotal: 1, days: 180 });
    expect(describeFinding(w).detail).toBe("1 of 1 page was not updated in 180 days.");
  });

  it("says nothing about a graph without old pages, or without dates", async () => {
    expect(await stale({ "/a": { age: 3 }, "/b": { age: 180 } })).toEqual([]);
    expect(await stale({ "/a": { links: ["/b"] }, "/b": { age: 3 }, "/c": { age: 3, links: ["/a"] } })).toEqual([]);
  });

  it("keeps the rules that compare", async () => {
    const around = { "/x/b": { age: 3 }, "/x/c": { age: 3 }, "/x/d": { age: 3 } };
    expect(pathsOf(of(await stale({ "/x": { age: 3 }, "/x/a": { age: 400 }, ...around }), "differential"))).toEqual(["/x/a"]);
    const hub = Object.fromEntries([1, 2, 3, 4, 5].map((i) => [`/p${i}`, { age: 390, links: ["/hub"] }]));
    expect(pathsOf(of(await stale({ "/hub": { age: 400 }, ...hub }), "high_fanin"))).toEqual(["/hub"]);
  });
});

describe("a linked page changed after this one did", () => {
  it("names the newest one and counts the others", async () => {
    const [w, ...rest] = await behind({
      "/menu": { age: 100, links: ["/flour", "/pricing", "/oven", "/rent"] },
      "/flour": { age: 60 }, "/pricing": { age: 55, name: "Pricing" }, "/oven": { age: 90 }, "/rent": { age: 200 },
    });
    expect(rest).toEqual([]);
    expect(w).toEqual({
      path: "/menu", type: "staleness", subkind: "linked_newer", relatedPath: "/pricing", linkType: "needs",
      data: { days: 45, relatedName: "Pricing", others: 1 },
      message: '[staleness.linked_newer] "needs" link to "Pricing" (/pricing): that page was updated 45 days after this one, and 1 other linked page was too (subkind: linked_newer)',
    });
    expect(describeFinding(w).detail).toBe("Pricing changed 45 days after this page did. 1 other linked page also changed later.");
    expect(FINDING_TYPES[findingType(w)].level).toBe("polish");
  });

  it("leaves the others out when there are none", async () => {
    const [w] = await behind({ "/menu": { age: 100, links: ["/pricing", ["/pricing#tiers", "uses"]] }, "/pricing": { age: 10, name: "Pricing" } });
    expect(w.data).toEqual({ days: 90, relatedName: "Pricing" });
    expect(describeFinding(w).detail).toBe("Pricing changed 90 days after this page did.");
    expect(w.message).toBe('[staleness.linked_newer] "needs" link to "Pricing" (/pricing): that page was updated 90 days after this one (subkind: linked_newer)');
  });

  it("starts at 30 days", async () => {
    const gap = (days: number) => behind({ "/a": { age: 50, links: ["/b"] }, "/b": { age: 50 - days } });
    expect(await gap(29)).toEqual([]);
    expect(await gap(30)).toHaveLength(1);
  });

  it("needs both dates", async () => {
    expect(await behind({ "/a": { links: ["/b"] }, "/b": { age: 1 } })).toEqual([]);
    expect(await behind({ "/a": { age: 90, links: ["/b", "/gone"] }, "/b": {} })).toEqual([]);
  });

  it("passes over links in the text, the page itself, its parent, its children and companion files", async () => {
    expect(await behind({
      "/a": { age: 300, text: ["/new"], links: ["/a", "/a/child", "/"] }, "/": { age: 1 }, "/a/child": { age: 1, links: ["/a"] },
      "/new": { age: 1 }, "/README": { age: 300, kind: "document", links: ["/new"] },
    })).toEqual([]);
  });

  it("does not report every page that links to a common one", async () => {
    const linking = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`/p${i}`, { age: 100, links: ["/glossary"] }]));
    expect(await behind({ "/glossary": { age: 1 }, ...linking(5) })).toHaveLength(5);
    expect(await behind({ "/glossary": { age: 1 }, ...linking(6) })).toEqual([]);
    // Its own news still counts for a page that also links elsewhere.
    const more = await behind({ "/glossary": { age: 1 }, "/pricing": { age: 5 }, ...linking(6), "/menu": { age: 100, links: ["/glossary", "/pricing"] } });
    expect(more.map((w) => [w.path, w.relatedPath, w.data?.others])).toEqual([["/menu", "/pricing", undefined]]);
  });

  it("does not repeat what the page's surroundings already say", async () => {
    const ws = await stale({ "/x": { age: 3 }, "/x/a": { age: 400, links: ["/b"] }, "/x/b": { age: 3 }, "/x/c": { age: 3 }, "/b": { age: 3 } });
    expect(ws.filter((w) => w.path === "/x/a").map((w) => w.subkind)).toEqual(["differential"]);
  });
});

describe("link types whose target may change freely", () => {
  const graph = (type: string | undefined) => ({ "/a": { age: 100, links: [["/b", type] as [string, string | undefined]] }, "/b": { age: 1 } });

  it.each(["owned-by", "owned_by", "authored-by", "authored_by", "supersedes"])("%s by default", async (type) => {
    expect(await behind(graph(type))).toEqual([]);
  });

  it("and no other, also without a type", async () => {
    for (const type of ["depends-on", "led-by", undefined]) expect(await behind(graph(type))).toHaveLength(1);
  });

  it("unless the graph says otherwise, either way", async () => {
    expect(await behind(graph("led-by"), [{ stem: "led-by", followChanges: false }])).toEqual([]);
    expect(await behind(graph("owned-by"), [{ stem: "owned-by", followChanges: true }])).toHaveLength(1);
    expect(await behind(graph("owned-by"), [{ stem: "owned-by" }])).toEqual([]);
  });

  it("do not make their target a common page", async () => {
    const owned = Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [`/p${i}`, { age: 1, links: [["/jane", "owned-by"] as [string, string]] }]));
    expect(pathsOf(await behind({ ...owned, "/jane": { age: 1 }, "/menu": { age: 100, links: ["/jane"] } }))).toEqual(["/menu"]);
  });

  it("are set with follow_changes in _links/config.yaml", async () => {
    const config = "types:\n  led-by: { follow_changes: false }\n  owned-by: { follow_changes: true }\n  needs: { description: Needed }\n  odd: { follow_changes: maybe }\n";
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await withGraph({ "_links/config.yaml": config, "index.md": page("name: Bakery\ndescription: A bakery") }, async (dir) => {
        const types = await (await compile(dir)).getLinkTypes();
        expect(types.get("led-by")).toEqual({ stem: "led-by", followChanges: false });
        expect(types.get("owned-by")?.followChanges).toBe(true);
        expect(types.get("needs")).toEqual({ stem: "needs", description: "Needed" });
        expect(types.get("odd")).toEqual({ stem: "odd" });
        expect(error.mock.calls.flat().join("\n")).toMatch(/follow_changes.*"odd".*true or false/);
        expect(loadLinksConfig(dir).types.get("led-by")?.followChanges).toBe(false);
      });
    } finally {
      error.mockRestore();
    }
  });
});

describe("identity", () => {
  const finding = async (pricing: number, flour: number) =>
    (await behind({ "/menu": { age: 100, links: ["/pricing", "/flour"] }, "/pricing": { age: pricing }, "/flour": { age: flour } }))[0];

  it("stays the same when dates move and another page is the newest", async () => {
    const [first, later] = [await finding(50, 60), await finding(50, 2)];
    expect([first.relatedPath, later.relatedPath]).toEqual(["/pricing", "/flour"]);
    expect(identityOf(later)).toBe(identityOf(first));
    expect(identityOf(first)).toBe('["stale","/menu",null,"staleness","linked_newer"]');
    const share = (n: number): ValidationWarning => ({ path: "/", type: "staleness", subkind: "graph_age", data: { pageCount: n }, message: "" });
    expect(identityOf(share(2))).toBe(identityOf(share(3)));
  });

  it("is not that of the older rules, whose stored identity is unchanged", async () => {
    const old = (subkind: "absolute" | "differential" | "high_fanin") => ({ path: "/menu", type: "staleness", subkind, message: "" }) as const;
    for (const s of ["absolute", "differential", "high_fanin"] as const) expect(identityOf(old(s))).toBe('["stale","/menu",null]');
    expect(mergeFindings([old("high_fanin"), await finding(50, 60)])).toHaveLength(2);
  });

  it("names both pages in the headline, and reads the same from the message alone", async () => {
    const w = await finding(50, 60);
    expect(mergeFindings([w])[0].headline).toBe("{a}: linked page {b} changed later");
    const { relatedPath, data } = factsOf({ path: w.path, type: w.type, message: w.message });
    expect({ relatedPath, data }).toEqual({ relatedPath: "/pricing", data: { days: 50, relatedName: "/pricing", others: 1 } });
  });
});
