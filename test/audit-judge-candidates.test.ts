/**
 * Candidate-pair generators for the pair judge (`src/audit/judge/candidates.ts`).
 *
 * Pure-function tests over hand-built graphs: no compile, no Jev, no provider.
 */
import { describe, expect, it } from "vitest";
import type { SpandrelEdge, SpandrelNode } from "../src/compiler/types.js";
import {
  collectionOf,
  embeddingCandidatePairs,
  mergeCandidatePairs,
  onSameBranch,
  stripNoise,
  tfidfCandidatePairs,
  tokenize,
  type CandidateGraph,
} from "../src/audit/judge/candidates.js";
import type { CandidatePair } from "../src/audit/judge/types.js";
import type { MissingLinkCandidate } from "../src/audit/missing-links.js";

function node(path: string, name: string, description: string, content = "", extra: Partial<SpandrelNode> = {}): SpandrelNode {
  const segs = path.split("/").filter(Boolean);
  return {
    path,
    name,
    description,
    nodeType: "leaf",
    depth: segs.length,
    parent: segs.length ? "/" + segs.slice(0, -1).join("/") : null,
    children: [],
    content,
    frontmatter: {},
    created: null,
    updated: null,
    author: null,
    ...extra,
  };
}

function graph(nodes: SpandrelNode[], edges: SpandrelEdge[] = []): CandidateGraph {
  return { nodes: new Map(nodes.map((n) => [n.path, n])), edges };
}

function scoreOf(pairs: CandidatePair[], x: string, y: string): number | undefined {
  const [a, b] = x < y ? [x, y] : [y, x];
  return pairs.find((p) => p.a === a && p.b === b)?.sources.find((s) => s.generator === "tfidf")?.score;
}

/**
 * Fictional retailer graph. `/products` is a collection whose members all share
 * the collection's vocabulary (subscription, plan, billing, tier, monthly). Two
 * nodes in different collections share the rare proper noun "Quillfeather"
 * and the price "149". Two other nodes share only generic topic words
 * (customer, team, process, support) that appear all over the graph.
 */
function retailerGraph(): SpandrelNode[] {
  const productVocab =
    "Every subscription plan includes monthly billing, a usage tier and an upgrade path. Billing runs monthly per tier.";
  const generic = "The customer team follows a support process and keeps the customer informed.";
  return [
    node("/products", "Products", "Subscription plans we sell, by tier and billing.", productVocab),
    node("/products/basic-plan", "Basic plan", "Entry subscription tier with monthly billing.", productVocab),
    node("/products/team-plan", "Team plan", "Subscription tier for small teams, billed monthly.", productVocab),
    node("/products/scale-plan", "Scale plan", "Highest subscription tier with annual billing option.", productVocab),
    node(
      "/products/quillfeather",
      "Quillfeather add-on",
      "Quillfeather is the 149-dollar handwriting add-on for any subscription plan.",
      productVocab + " Quillfeather costs 149 per seat.",
    ),
    node("/support", "Support", "How the customer support team works.", generic),
    node(
      "/support/quillfeather-refunds",
      "Quillfeather refunds",
      "Refund rules for Quillfeather purchases at the 149 price.",
      generic + " Refunds for Quillfeather are issued within 14 days of the 149 charge.",
    ),
    node("/support/escalations", "Escalations", "When the support team escalates a customer issue.", generic + " Escalation is a support process step."),
    node("/support/onboarding", "Customer onboarding", "The customer onboarding process the team runs.", generic + " Onboarding is a customer process."),
    node("/people", "People", "Who works here and what each team does.", generic),
    node("/people/ines-varga", "Ines Varga", "Runs the customer support team and its process.", generic),
    node("/people/tobin-marsh", "Tobin Marsh", "Leads the sales team and its customer process.", generic),
    node("/guides/handbook", "Handbook", "General guide to how every team supports a customer.", generic + " The team supports the customer process."),
  ];
}

describe("tokenize", () => {
  it("lowercases, drops stopwords, keeps numbers and hyphenated / dotted terms whole", () => {
    const toks = tokenize("The Acme-Widget v2.1 costs $4.99 and ships 24/7 to the US.");
    expect(toks).toEqual(["acme-widget", "v2.1", "costs", "4.99", "ships", "24/7"]);
  });

  it("strips frontmatter-like blocks, comments, URLs and link targets but keeps link text", () => {
    const text = "---\nname: Ghost\ndescription: hidden\n---\nSee [Lantern Works](https://example.com/lantern) <!-- note --> at https://example.com/x";
    expect(stripNoise(text)).not.toContain("hidden");
    expect(tokenize(text)).toEqual(["see", "lantern", "works"]);
  });

  it("collectionOf is the top-level path segment", () => {
    expect(collectionOf("/clients/acme/notes")).toBe("clients");
    expect(collectionOf("/clients")).toBe("clients");
    expect(collectionOf("/")).toBe("");
  });
});

describe("tfidfCandidatePairs", () => {
  it("surfaces a cross-collection pair sharing a rare proper noun and number above a generic-topic pair", () => {
    const pairs = tfidfCandidatePairs(graph(retailerGraph()), { minScore: 0 });
    const rare = scoreOf(pairs, "/products/quillfeather", "/support/quillfeather-refunds");
    const generic = scoreOf(pairs, "/support/escalations", "/support/onboarding");
    expect(rare).toBeDefined();
    // The generic pair may or may not be among the top-k; if it is, the rare pair beats it.
    expect(rare!).toBeGreaterThan(generic ?? 0);
    // And with the default threshold the rare pair survives.
    const defaults = tfidfCandidatePairs(graph(retailerGraph()));
    expect(scoreOf(defaults, "/products/quillfeather", "/support/quillfeather-refunds")).toBeDefined();
  });

  it("the rare pair is Quillfeather's best neighbour despite its shared collection vocabulary", () => {
    const pairs = tfidfCandidatePairs(graph(retailerGraph()), { minScore: 0, k: 20 });
    const q = "/products/quillfeather";
    const mine = pairs.filter((p) => p.a === q || p.b === q).sort((x, y) => y.sources[0].score - x.sources[0].score);
    const top = mine[0];
    expect([top.a, top.b]).toContain("/support/quillfeather-refunds");
  });

  it("down-weights collection-common terms so siblings do not dominate", () => {
    const g = graph(retailerGraph());
    const on = tfidfCandidatePairs(g, { minScore: 0, k: 20 });
    const off = tfidfCandidatePairs(g, { minScore: 0, k: 20, collectionPenalty: 0 });
    const siblings: Array<[string, string]> = [
      ["/products/basic-plan", "/products/team-plan"],
      ["/products/basic-plan", "/products/scale-plan"],
      ["/products/quillfeather", "/products/team-plan"],
    ];
    for (const [x, y] of siblings) {
      expect(scoreOf(on, x, y) ?? 0).toBeLessThan(scoreOf(off, x, y)!);
    }
    // Without the penalty, a product sibling outranks the rare cross-collection pair;
    // with it, the rare pair wins.
    const rareOn = scoreOf(on, "/products/quillfeather", "/support/quillfeather-refunds")!;
    const rareOff = scoreOf(off, "/products/quillfeather", "/support/quillfeather-refunds")!;
    const bestSiblingOff = Math.max(...siblings.map(([x, y]) => scoreOf(off, x, y)!));
    const bestSiblingOn = Math.max(...siblings.map(([x, y]) => scoreOf(on, x, y) ?? 0));
    expect(bestSiblingOff).toBeGreaterThan(rareOff);
    expect(rareOn).toBeGreaterThan(bestSiblingOn);
  });

  it("returns unordered pairs a < b with one tfidf source and a score in (0, 1]", () => {
    const pairs = tfidfCandidatePairs(graph(retailerGraph()), { minScore: 0 });
    expect(pairs.length).toBeGreaterThan(0);
    for (const p of pairs) {
      expect(p.a < p.b).toBe(true);
      expect(p.sources).toHaveLength(1);
      expect(p.sources[0].generator).toBe("tfidf");
      expect(p.sources[0].score).toBeGreaterThan(0);
      expect(p.sources[0].score).toBeLessThanOrEqual(1);
    }
    const keys = pairs.map((p) => `${p.a} ${p.b}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual([...keys].sort());
  });

  it("marks linked for a link edge in either direction and for ancestor/descendant pairs; other edge types do not count", () => {
    const nodes = [
      node("/x", "Harbor lantern", "The harbor lantern spec."),
      node("/x/y", "Harbor lantern parts", "Parts list for the harbor lantern."),
      node("/z", "Harbor lantern review", "Review of the harbor lantern."),
      node("/w", "Lantern maker", "Who builds the harbor lantern."),
    ];
    const edges: SpandrelEdge[] = [
      { from: "/z", to: "/x", type: "link", linkType: "about" },
      { from: "/x", to: "/x/y", type: "hierarchy" },
      { from: "/x/y", to: "/w", type: "authored_by" },
    ];
    const pairs = tfidfCandidatePairs(graph(nodes, edges), { minScore: 0, k: 10 });
    expect(pairs).toHaveLength(6);
    const linked = pairs.filter((p) => p.linked).map((p) => `${p.a} ${p.b}`);
    expect(linked).toEqual(["/x /x/y", "/x /z"]);
  });

  it("onSameBranch: ancestors at any depth, root included; not siblings or prefixes of a name", () => {
    expect(onSameBranch("/a/b/c", "/a")).toBe(true);
    expect(onSameBranch("/a", "/a/b/c")).toBe(true);
    expect(onSameBranch("/a/b", "/")).toBe(true);
    expect(onSameBranch("/a/b", "/a/c")).toBe(false);
    expect(onSameBranch("/ab", "/a")).toBe(false);
    expect(onSameBranch("/a", "/a")).toBe(false);
  });

  it("caps neighbours per node at k and drops pairs below minScore", () => {
    const g = graph(retailerGraph());
    const all = tfidfCandidatePairs(g, { minScore: 0, k: 100 });
    const k1 = tfidfCandidatePairs(g, { minScore: 0, k: 1 });
    // Every node contributes at most one pair; mutual best pairs collapse.
    expect(k1.length).toBeLessThanOrEqual(g.nodes.size);
    expect(k1.length).toBeLessThan(all.length);
    const high = tfidfCandidatePairs(g, { minScore: 0.3, k: 100 });
    expect(high.every((p) => p.sources[0].score >= 0.3)).toBe(true);
    expect(tfidfCandidatePairs(g, { k: 0 })).toEqual([]);
  });

  it("excludes document nodes", () => {
    const nodes = [
      ...retailerGraph(),
      node("/products/README", "Quillfeather notes", "Quillfeather 149 Quillfeather 149.", "Quillfeather 149", { kind: "document" }),
    ];
    const pairs = tfidfCandidatePairs(graph(nodes), { minScore: 0, k: 100 });
    expect(pairs.some((p) => p.a === "/products/README" || p.b === "/products/README")).toBe(false);
  });

  it("is deterministic regardless of node insertion order", () => {
    const nodes = retailerGraph();
    const a = tfidfCandidatePairs(graph(nodes), { minScore: 0 });
    const b = tfidfCandidatePairs(graph([...nodes].reverse()), { minScore: 0 });
    expect(b).toEqual(a);
  });

  it("handles ~1,000 nodes well under a second", () => {
    // Deterministic pseudo-random vocabulary with a Zipf-like skew.
    let seed = 42;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const vocab = Array.from({ length: 5000 }, (_, i) => `term${i}`);
    const pick = () => vocab[Math.floor(Math.pow(rand(), 2.5) * vocab.length)];
    const words = (n: number) => Array.from({ length: n }, pick).join(" ");
    const nodes: SpandrelNode[] = [];
    for (let i = 0; i < 1000; i++) {
      nodes.push(node(`/col${i % 12}/n${i}`, words(3), words(15), words(250)));
    }
    const t0 = performance.now();
    const pairs = tfidfCandidatePairs(graph(nodes));
    const ms = performance.now() - t0;
    expect(pairs.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(1000);
  });
});

describe("embeddingCandidatePairs", () => {
  const g = graph(
    [
      node("/a", "A", "a"),
      node("/b", "B", "b"),
      node("/c", "C", "c"),
      node("/d", "D", "d", "", { kind: "document" }),
    ],
    [{ from: "/c", to: "/a", type: "link" }],
  );

  it("collapses both directions into one unordered pair with the higher similarity", () => {
    const cands: MissingLinkCandidate[] = [
      { source: "/b", target: "/a", similarity: 0.81, reason: "high_similarity_no_edge" },
      { source: "/a", target: "/b", similarity: 0.83, reason: "high_similarity_no_edge" },
    ];
    expect(embeddingCandidatePairs(cands, g)).toEqual([
      { a: "/a", b: "/b", sources: [{ generator: "embedding", score: 0.83 }], linked: false },
    ]);
  });

  it("marks linked from the graph even when only the reverse direction has the edge", () => {
    const cands: MissingLinkCandidate[] = [{ source: "/a", target: "/c", similarity: 0.9, reason: "high_similarity_no_edge" }];
    expect(embeddingCandidatePairs(cands, g)[0]).toMatchObject({ a: "/a", b: "/c", linked: true });
  });

  it("drops self-pairs, unknown nodes and document nodes", () => {
    const cands: MissingLinkCandidate[] = [
      { source: "/a", target: "/a", similarity: 1, reason: "high_similarity_no_edge" },
      { source: "/a", target: "/missing", similarity: 0.9, reason: "high_similarity_no_edge" },
      { source: "/d", target: "/b", similarity: 0.9, reason: "high_similarity_no_edge" },
    ];
    expect(embeddingCandidatePairs(cands, g)).toEqual([]);
  });
});

describe("mergeCandidatePairs", () => {
  const tfidf: CandidatePair[] = [
    { a: "/a", b: "/b", sources: [{ generator: "tfidf", score: 0.4 }], linked: false },
    { a: "/b", b: "/c", sources: [{ generator: "tfidf", score: 0.2 }], linked: true },
  ];
  const emb: CandidatePair[] = [
    { a: "/a", b: "/c", sources: [{ generator: "embedding", score: 0.8 }], linked: false },
    // Given out of order on purpose: must normalise to a < b and merge with /a,/b.
    { a: "/b", b: "/a", sources: [{ generator: "embedding", score: 0.9 }], linked: false },
  ];

  it("unions by unordered pair, merges sources by generator name, sorts by a then b", () => {
    expect(mergeCandidatePairs(tfidf, emb)).toEqual([
      {
        a: "/a",
        b: "/b",
        sources: [
          { generator: "embedding", score: 0.9 },
          { generator: "tfidf", score: 0.4 },
        ],
        linked: false,
      },
      { a: "/a", b: "/c", sources: [{ generator: "embedding", score: 0.8 }], linked: false },
      { a: "/b", b: "/c", sources: [{ generator: "tfidf", score: 0.2 }], linked: true },
    ]);
  });

  it("is independent of argument order, keeps the max score per generator, ORs linked, does not mutate inputs", () => {
    const before = JSON.stringify([tfidf, emb]);
    const dup: CandidatePair[] = [{ a: "/b", b: "/c", sources: [{ generator: "tfidf", score: 0.6 }], linked: false }];
    const x = mergeCandidatePairs(tfidf, emb, dup);
    const y = mergeCandidatePairs(dup, emb, tfidf);
    expect(y).toEqual(x);
    expect(x.find((p) => p.a === "/b" && p.b === "/c")).toEqual({
      a: "/b",
      b: "/c",
      sources: [{ generator: "tfidf", score: 0.6 }],
      linked: true,
    });
    expect(JSON.stringify([tfidf, emb])).toBe(before);
    expect(mergeCandidatePairs()).toEqual([]);
  });
});
