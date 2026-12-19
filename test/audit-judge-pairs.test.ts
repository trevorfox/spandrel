/**
 * Pair judge (`src/audit/judge/pairs.ts`): request shape and truth table.
 *
 * Mock `DecisionProvider` only — no live Jev calls. Probabilities in the mock
 * are chosen to land clearly in the yes / unsettled / no bands; tests assert
 * the warnings code derives from them, never a model's numbers.
 */
import { describe, expect, it } from "vitest";
import type { LinkTypeInfo, SpandrelNode } from "../src/compiler/types.js";
import type {
  DecisionAnswer,
  DecisionProvider,
  DecisionRequest,
  DecisionResponse,
} from "../src/traversal/decision-provider.js";
import { judgePairs, pairJudge, rankMissingLinks, sharedTerms, shouldLink, type PairState } from "../src/audit/judge/pairs.js";
import { EXCERPT_ELLIPSIS, excerptByTerms } from "../src/audit/judge/excerpt.js";
import { PAIR_BODY_EXCERPT_CHARS, PAIR_Q } from "../src/audit/judge/questions/pair.js";
import type { CandidatePair, JudgeGraph } from "../src/audit/judge/types.js";

// --- fixtures ---------------------------------------------------------------

function node(path: string, name: string, description: string, content = ""): SpandrelNode {
  return {
    path, name, description, content,
    nodeType: "leaf", depth: 1, parent: "/", children: [], frontmatter: {},
    created: null, updated: null, author: null,
  };
}

const NODES = [
  node("/clients/bluefin-bakery", "Bluefin Bakery", "Wholesale bakery client in Riverton; renews contracts each March.",
    "Bluefin Bakery buys the Pantry plan.\n\nTheir renewal runs through the Pantry onboarding checklist."),
  node("/playbooks/pantry-onboarding", "Pantry onboarding", "Checklist for onboarding a client on the Pantry plan.",
    "Step 1: kickoff call.\n\nStep 2: data import."),
  node("/clients/bluefin", "Bluefin", "Bluefin Bakery, a wholesale bakery client.", "Renews each April."),
];

function graph(types: Array<[string, string?]> = []): JudgeGraph {
  return {
    nodes: new Map(NODES.map((n) => [n.path, n])),
    edges: [],
    linkTypes: new Map<string, LinkTypeInfo>(types.map(([stem, description]) => [stem, { stem, description }])),
  };
}

const TWO_TYPES: Array<[string, string?]> = [["uses", "The source uses or follows the target."], ["owned-by", "The target owns the source."]];

const pair = (a: string, b: string, linked = false): CandidatePair => ({
  a, b, linked, sources: [{ generator: "tfidf", score: 0.4 }],
});
const CLIENT_PLAYBOOK = pair("/clients/bluefin-bakery", "/playbooks/pantry-onboarding");
const DUPES = pair("/clients/bluefin", "/clients/bluefin-bakery");

// --- mock provider ----------------------------------------------------------

const YES = 0.92, MID = 0.5, NO = 0.05;
type Reading = "yes" | "mid" | "no";
const P: Record<Reading, number> = { yes: YES, mid: MID, no: NO };

/** Answers every question in the request; Nouls default to "no". */
function answersFor(req: DecisionRequest, nouls: Partial<Record<string, Reading>>, choices: Record<string, string> = {}): DecisionResponse {
  const answers: Record<string, DecisionAnswer> = {};
  for (const [id, q] of Object.entries(req.questions)) {
    if (q.type === "noul") answers[id] = { type: "noul", probability: P[nouls[id] ?? "no"] };
    else if (q.type === "choice") {
      const opts = Object.keys(q.criteria);
      const pick = choices[id] ?? opts[0];
      answers[id] = {
        type: "choice", choice: pick, confidence: 0.8,
        probabilities: Object.fromEntries(opts.map((o) => [o, o === pick ? 0.8 : 0.2 / (opts.length - 1)])),
      };
    } else throw new Error("unexpected score question");
  }
  return { answers, latencyMs: 1 };
}

function mockProvider(nouls: Partial<Record<string, Reading>>, choices: Record<string, string> = {}) {
  const calls: DecisionRequest[] = [];
  const provider: DecisionProvider = {
    model: "mock",
    async decide(req) { calls.push(req); return answersFor(req, nouls, choices); },
  };
  return { provider, calls };
}

function interpret(p: CandidatePair, g: JudgeGraph, nouls: Partial<Record<string, Reading>>, choices: Record<string, string> = {}) {
  const req = pairJudge.buildRequest(p, g)!;
  return pairJudge.interpret(p, answersFor(req, nouls, choices), g);
}

// --- request shape ----------------------------------------------------------

describe("pair judge — one request per pair", () => {
  const CORE = [PAIR_Q.aRefersB, PAIR_Q.bRefersA, PAIR_Q.aNeedsB, PAIR_Q.bNeedsA, PAIR_Q.sameSubject, PAIR_Q.redundant, PAIR_Q.contradict];

  it("bundles every question, with Choice + companion Noul per direction, in one request", async () => {
    const g = graph(TWO_TYPES);
    const { provider, calls } = mockProvider({});
    const result = await judgePairs([CLIENT_PLAYBOOK, DUPES], g, { provider });
    expect(result.requests).toBe(2);
    expect(calls).toHaveLength(2);
    for (const req of calls) {
      expect(Object.keys(req.questions).sort()).toEqual(
        [...CORE, PAIR_Q.typeAB, PAIR_Q.typeABFits, PAIR_Q.typeBA, PAIR_Q.typeBAFits].sort(),
      );
      expect(req.questions[PAIR_Q.typeAB].type).toBe("choice");
      expect(req.questions[PAIR_Q.typeABFits].type).toBe("noul");
    }
    const choiceQ = calls[0].questions[PAIR_Q.typeAB];
    if (choiceQ.type !== "choice") throw new Error("expected choice");
    expect(Object.keys(choiceQ.criteria).sort()).toEqual(["owned-by", "uses"]);
  });

  it("asks only duplicate and conflict for an already-linked pair, with no link_types in state", () => {
    const req = pairJudge.buildRequest(pair(CLIENT_PLAYBOOK.a, CLIENT_PLAYBOOK.b, true), graph(TWO_TYPES))!;
    expect(Object.keys(req.questions).sort()).toEqual([PAIR_Q.contradict, PAIR_Q.sameSubject, PAIR_Q.redundant].sort());
    expect((req.state as PairState).link_types).toBeUndefined();
  });

  it("skips the type questions when no link types are declared", () => {
    const req = pairJudge.buildRequest(CLIENT_PLAYBOOK, graph())!;
    expect(Object.keys(req.questions).sort()).toEqual([...CORE].sort());
    expect((req.state as PairState).link_types).toBeUndefined();
  });

  it("asks only the companion Noul when exactly one type is declared", () => {
    const req = pairJudge.buildRequest(CLIENT_PLAYBOOK, graph([["uses"]]))!;
    expect(Object.keys(req.questions).sort()).toEqual([...CORE, PAIR_Q.typeABFits, PAIR_Q.typeBAFits].sort());
  });

  it("builds state from names, descriptions and excerpts, omitting empty bodies", () => {
    const g = graph(TWO_TYPES);
    g.nodes.set("/empty", node("/empty", "Empty", "A node with no body."));
    const state = pairJudge.buildRequest(pair("/clients/bluefin", "/empty"), g)!.state as PairState;
    expect(state.a).toEqual({
      path: "/clients/bluefin", name: "Bluefin",
      description: "Bluefin Bakery, a wholesale bakery client.", body_excerpt: "Renews each April.",
    });
    expect(state.b).not.toHaveProperty("body_excerpt");
    expect(state.link_types).toEqual({ "owned-by": "The target owns the source.", uses: "The source uses or follows the target." });
  });

  it("returns null for a pair whose node is missing, and runJudge sends nothing", async () => {
    const { provider, calls } = mockProvider({});
    const r = await judgePairs([pair("/clients/bluefin", "/nope")], graph(), { provider });
    expect(r.requests).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("reports a failed call as a failure, not as warnings", async () => {
    const provider: DecisionProvider = { model: "mock", decide: async () => { throw new Error("boom"); } };
    const r = await judgePairs([CLIENT_PLAYBOOK], graph(), { provider });
    expect(r.warnings).toEqual([]);
    expect(r.failures).toEqual([{ judge: "pair", objectId: `${CLIENT_PLAYBOOK.a} <-> ${CLIENT_PLAYBOOK.b}`, error: "boom" }]);
  });

  it("reports a missing answer as a failure", async () => {
    const provider: DecisionProvider = { model: "mock", decide: async () => ({ answers: {}, latencyMs: 1 }) };
    const r = await judgePairs([CLIENT_PLAYBOOK], graph(), { provider });
    expect(r.failures).toHaveLength(1);
  });
});

// --- truth table ------------------------------------------------------------

describe("shouldLink — refers × needs", () => {
  const table: Array<[Reading, Reading, boolean]> = [
    ["yes", "yes", true], ["yes", "mid", true], ["yes", "no", true],
    ["mid", "yes", true], ["mid", "mid", false], ["mid", "no", false],
    ["no", "yes", false], ["no", "mid", false], ["no", "no", false],
  ];
  const toReading = (r: Reading) => (r === "mid" ? "unsettled" : r);
  it.each(table)("refers=%s needs=%s → %s", (r, n, expected) => {
    expect(shouldLink(toReading(r), toReading(n))).toBe(expected);
  });

  it.each(table)("end to end: refers=%s needs=%s → missing_link %s", (r, n, expected) => {
    const ws = interpret(CLIENT_PLAYBOOK, graph(), { [PAIR_Q.aRefersB]: r, [PAIR_Q.aNeedsB]: n });
    expect(ws.filter((w) => w.type === "missing_link")).toHaveLength(expected ? 1 : 0);
  });
});

describe("pair judge — missing_link", () => {
  const AB = { [PAIR_Q.aRefersB]: "yes", [PAIR_Q.aNeedsB]: "yes" } as const;
  const BA = { [PAIR_Q.bRefersA]: "yes", [PAIR_Q.bNeedsA]: "yes" } as const;

  it("puts the warning on the source node and names the direction", () => {
    const [w] = interpret(CLIENT_PLAYBOOK, graph(), AB);
    expect(w.type).toBe("missing_link");
    expect(w.path).toBe("/clients/bluefin-bakery");
    expect(w.message).toMatch(/^\[missing_link\.judged\] \/clients\/bluefin-bakery → \/playbooks\/pantry-onboarding/);
    expect(w.message).not.toMatch(/Suggested type|No declared/);
  });

  it("emits one warning per pair, in the more relevant direction, scored by relevance", () => {
    const g = graph();
    const req = pairJudge.buildRequest(CLIENT_PLAYBOOK, g)!;
    const res = answersFor(req, { ...AB, ...BA }, {});
    res.answers[PAIR_Q.aRefersB] = { type: "noul", probability: 0.75 };
    res.answers[PAIR_Q.bRefersA] = { type: "noul", probability: 0.95 };
    const ws = pairJudge.interpret(CLIENT_PLAYBOOK, res, g);
    expect(ws.map((w) => [w.path, w.score])).toEqual([["/playbooks/pantry-onboarding", 0.95]]);
  });

  it("only the B→A direction when only it qualifies", () => {
    const ws = interpret(CLIENT_PLAYBOOK, graph(), BA);
    expect(ws).toHaveLength(1);
    expect(ws[0].path).toBe("/playbooks/pantry-onboarding");
    expect(ws[0].message).toContain("/playbooks/pantry-onboarding → /clients/bluefin-bakery");
  });

  it("ignores should-link answers when the pair is already linked", () => {
    const ws = interpret(pair(CLIENT_PLAYBOOK.a, CLIENT_PLAYBOOK.b, true), graph(TWO_TYPES), { ...AB, ...BA });
    expect(ws).toEqual([]);
  });

  it("suggests the Choice's type when the companion Noul says a type fits", () => {
    const [w] = interpret(CLIENT_PLAYBOOK, graph(TWO_TYPES), { ...AB, [PAIR_Q.typeABFits]: "yes" }, { [PAIR_Q.typeAB]: "uses" });
    expect(w.message).toContain("Suggested type: uses.");
  });

  it("reads the B→A Choice for the B→A direction", () => {
    const [w] = interpret(CLIENT_PLAYBOOK, graph(TWO_TYPES), { ...BA, [PAIR_Q.typeBAFits]: "yes" },
      { [PAIR_Q.typeAB]: "uses", [PAIR_Q.typeBA]: "owned-by" });
    expect(w.message).toContain("Suggested type: owned-by.");
  });

  it("says no type fits when the companion Noul is no", () => {
    const [w] = interpret(CLIENT_PLAYBOOK, graph(TWO_TYPES), { ...AB, [PAIR_Q.typeABFits]: "no" });
    expect(w.message).toContain("No declared link type clearly fits.");
    expect(w.message).not.toContain("Suggested type");
  });

  it("makes no type claim when the companion Noul is unsettled", () => {
    const [w] = interpret(CLIENT_PLAYBOOK, graph(TWO_TYPES), { ...AB, [PAIR_Q.typeABFits]: "mid" }, { [PAIR_Q.typeAB]: "uses" });
    expect(w.message).not.toMatch(/Suggested type|No declared/);
  });

  it("suggests the single declared type when it fits", () => {
    const [w] = interpret(CLIENT_PLAYBOOK, graph([["uses"]]), { ...AB, [PAIR_Q.typeABFits]: "yes" });
    expect(w.message).toContain("Suggested type: uses.");
  });
});

describe("pair judge — duplicate_node and content_conflict", () => {
  it.each([
    ["yes", "yes", 1], ["yes", "mid", 0], ["yes", "no", 0],
    ["mid", "yes", 0], ["no", "yes", 0], ["no", "no", 0],
  ] as const)("same_subject=%s, one_page_redundant=%s → %i duplicate", (s, r, n) => {
    const ws = interpret(DUPES, graph(), { [PAIR_Q.sameSubject]: s, [PAIR_Q.redundant]: r });
    const dups = ws.filter((w) => w.type === "duplicate_node");
    expect(dups).toHaveLength(n);
    if (n) {
      expect(dups[0].path).toBe("/clients/bluefin");
      expect(dups[0].message).toMatch(/^\[duplicate_node\.judged\] .*\/clients\/bluefin-bakery/);
    }
  });

  it.each([["yes", 1], ["mid", 0], ["no", 0]] as const)("contradictory_facts=%s → %i conflict", (r, n) => {
    const ws = interpret(DUPES, graph(), { [PAIR_Q.contradict]: r });
    const cs = ws.filter((w) => w.type === "content_conflict");
    expect(cs).toHaveLength(n);
    if (n) {
      expect(cs[0].path).toBe("/clients/bluefin");
      expect(cs[0].message).toMatch(/^\[content_conflict\.judged\] .*\/clients\/bluefin-bakery/);
    }
  });

  it("a duplicate suppresses missing_link (the fix is a merge) but not a conflict", () => {
    const ws = interpret(DUPES, graph(), {
      [PAIR_Q.sameSubject]: "yes", [PAIR_Q.redundant]: "yes", [PAIR_Q.contradict]: "yes",
      [PAIR_Q.aRefersB]: "yes", [PAIR_Q.aNeedsB]: "yes",
    });
    expect(ws.map((w) => w.type).sort()).toEqual(["content_conflict", "duplicate_node"]);
  });

  it("same subject without redundancy still allows missing_link", () => {
    const ws = interpret(DUPES, graph(), {
      [PAIR_Q.sameSubject]: "yes", [PAIR_Q.redundant]: "no", [PAIR_Q.aRefersB]: "yes", [PAIR_Q.aNeedsB]: "yes",
    });
    expect(ws.map((w) => w.type)).toEqual(["missing_link"]);
  });

  it("duplicate and conflict still fire for linked pairs", () => {
    const ws = interpret(pair(DUPES.a, DUPES.b, true), graph(), { [PAIR_Q.sameSubject]: "yes", [PAIR_Q.redundant]: "yes", [PAIR_Q.contradict]: "yes" });
    expect(ws.map((w) => w.type).sort()).toEqual(["content_conflict", "duplicate_node"]);
  });

  it("all-no answers produce no warnings", () => {
    expect(interpret(CLIENT_PLAYBOOK, graph(TWO_TYPES), {})).toEqual([]);
  });
});

// --- excerpt helper ---------------------------------------------------------

describe("term-focused excerpts", () => {
  const filler = (i: number) => `Background paragraph ${i} about general process and routine. ${"x".repeat(120)}`;

  it("returns a short body unchanged", () => {
    expect(excerptByTerms("  One.\n\nTwo.  ", ["two"], 100)).toBe("One.\n\nTwo.");
  });

  it("keeps a deep paragraph with shared terms over leading filler, in order, marking gaps", () => {
    const body = [
      "Bluefin is a wholesale client.",
      ...Array.from({ length: 12 }, (_, i) => filler(i)),
      "The contract renews on 14 April at $4,800.",
      filler(99),
    ].join("\n\n");
    const out = excerptByTerms(body, ["april", "4,800"], 400);
    expect(out.length).toBeLessThanOrEqual(400);
    expect(out.startsWith("Bluefin is a wholesale client.")).toBe(true);
    expect(out).toContain("The contract renews on 14 April at $4,800.");
    expect(out).toContain(EXCERPT_ELLIPSIS);
    expect(out).not.toContain("Background paragraph 0");
  });

  it("puts the paragraphs where two pages state the same specifics into the pair state", () => {
    const g = graph();
    // Each page has its own filler, so only the real specifics are shared.
    const longBody = (word: string, fact: string) =>
      ["Overview.", ...Array.from({ length: 20 }, () => `${word} ${word.toLowerCase().repeat(6)}`), fact].join("\n\n");
    g.nodes.set("/clients/marlow", node("/clients/marlow", "Marlow", "Marlow Mills, a flour supplier.", longBody("Milling history and sacks.", "Marlow's quarterly volume is 1,200 kg.")));
    g.nodes.set("/ops/flour", node("/ops/flour", "Flour", "How flour is ordered.", longBody("Ordering checklist and storage.", "We order 900 kg per quarter from Marlow.")));
    expect(sharedTerms("/clients/marlow", "/ops/flour", g)).toContain("marlow");
    const state = pairJudge.buildRequest(pair("/clients/marlow", "/ops/flour"), g)!.state as PairState;
    expect(state.a.body_excerpt).toContain("1,200 kg");
    expect(state.b.body_excerpt).toContain("900 kg per quarter from Marlow");
  });
});

describe("rankMissingLinks", () => {
  const link = (path: string, score: number) => ({ path, type: "missing_link" as const, message: `${path} ${score}`, score });

  it("sorts by relevance across pages and caps each page at its best", () => {
    const { kept, held } = rankMissingLinks([link("/a", 0.7), link("/b", 0.8), link("/a", 0.95), link("/a", 0.9)], 2);
    expect(kept.map((w) => [w.path, w.score])).toEqual([["/a", 0.95], ["/a", 0.9], ["/b", 0.8]]);
    expect(held).toBe(1);
  });
});
