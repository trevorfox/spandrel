/**
 * Access boundary rule for judged missing links (`src/audit/judge/access.ts`):
 * never suggest A → B when an audience that can read A cannot see that B exists.
 * Mock answers only, no live Jev calls. All names are invented.
 */
import { describe, expect, it } from "vitest";
import type { AccessConfig, AccessLevel } from "../src/access/types.js";
import { policyAudiences } from "../src/access/policy.js";
import { accessConfigProblem } from "../src/access/config.js";
import type { SpandrelNode } from "../src/compiler/types.js";
import type { DecisionAnswer, DecisionProvider, DecisionRequest, DecisionResponse } from "../src/traversal/decision-provider.js";
import { linkAccess, linkAccessFromPolicy, planJudges, runJudges } from "../src/audit/judge/index.js";
import { judgePairs, pairJudge, rankMissingLinks, type PairState } from "../src/audit/judge/pairs.js";
import { PAIR_Q } from "../src/audit/judge/questions/pair.js";
import type { CandidatePair, JudgeGraph } from "../src/audit/judge/types.js";

function node(path: string, frontmatter: Record<string, unknown> = {}): SpandrelNode {
  return {
    path, name: path.split("/").pop()!, description: `About ${path}`, content: `Body of ${path}.`,
    nodeType: "leaf", depth: 2, parent: "/", children: [], frontmatter,
    created: null, updated: null, author: null,
  };
}

const GUIDE = node("/guide/tides");
const MEMO = node("/staff/memo");

const policy = (paths: string[], access_level: AccessLevel = "content", extra = {}) => ({
  paths, access_level, operations: ["read"], ...extra,
});

/** Anyone reads /guide; staff read everything. */
const CONFIG: AccessConfig = {
  roles: { staff: { members: ["ana@example.test"] }, public: { default: true } },
  policies: { staff: policy(["/**"], "traverse"), public: policy(["/guide/**"]) },
};

const withPublic = (p: AccessConfig["policies"][string]): AccessConfig => ({
  ...CONFIG,
  policies: { ...CONFIG.policies, public: p },
});

describe("linkAccess — who can read A, who can see B", () => {
  it("blocks public → internal and allows internal → public", () => {
    const access = linkAccess(CONFIG)!;
    expect(access.problem).toBeUndefined();
    expect(access.allowsLink(GUIDE, MEMO)).toBe(false);
    expect(access.allowsLink(MEMO, GUIDE)).toBe(true);
    expect(access.allowsLink(GUIDE, node("/guide/boats"))).toBe(true);
  });

  it("is absent when there is no config, so nothing changes", () => {
    expect(linkAccess(null)).toBeUndefined();
    expect(linkAccess(undefined)).toBeUndefined();
  });

  it.each<[AccessLevel, boolean]>([
    ["none", true],
    ["exists", true], // path and name only: the page's links are not shown
    ["description", false], // links are served from this level
    ["content", false],
    ["traverse", false],
  ])("source at %s, target hidden → allowed: %s", (level, allowed) => {
    expect(linkAccess(withPublic(policy(["/guide/**"], level)))!.allowsLink(GUIDE, MEMO)).toBe(allowed);
  });

  it("a target the reader knows only to exist may be linked", () => {
    const config: AccessConfig = {
      roles: { public: { default: true }, reader: {} },
      policies: { reader: policy(["/guide/**"]), public: policy(["/**"], "exists") },
    };
    // `public` sees /staff/memo at exists, but cannot read the guide.
    // `reader` reads the guide and gets nothing on the memo.
    expect(linkAccess(config)!.allowsLink(GUIDE, MEMO)).toBe(false);
    expect(linkAccess({ ...config, policies: { public: policy(["/**"], "exists") } })!.allowsLink(GUIDE, MEMO)).toBe(true);
  });

  it("applies deny rules to each page's frontmatter", () => {
    const access = linkAccess(withPublic(policy(["/**"], "content", { deny: { where: { tags: ["private"] } } })))!;
    const hidden = node("/guide/pay", { tags: ["private"] });
    expect(access.allowsLink(GUIDE, hidden)).toBe(false);
    expect(access.allowsLink(hidden, GUIDE)).toBe(true);
    expect(access.allowsLink(GUIDE, MEMO)).toBe(true);
  });

  it("counts a role that only a policy names, because a host can assign it", () => {
    const config: AccessConfig = { roles: {}, policies: { partner: policy(["/guide/**"]) } };
    expect(linkAccess(config)!.allowsLink(GUIDE, MEMO)).toBe(false);
  });

  it("covers every identity tier and every role", () => {
    const actors = policyAudiences(CONFIG);
    expect(new Set(actors.map((a) => a.tier))).toEqual(new Set(["anonymous", "identified", "authenticated"]));
    expect(actors.flatMap((a) => a.roles ?? []).sort()).toEqual(["public", "staff"]);
  });

  it("accepts any policy implementation with the caller's own list of audiences", () => {
    const access = linkAccessFromPolicy(
      { resolveLevel: (actor, path) => (actor.tier === "anonymous" && path.startsWith("/staff") ? "none" : "content") },
      [{ tier: "anonymous" }],
    );
    expect(access.allowsLink(GUIDE, MEMO)).toBe(false);
    expect(access.allowsLink(MEMO, GUIDE)).toBe(true);
  });
});

describe("invalid config", () => {
  it.each<[string, unknown]>([
    ["a string", "just a string"],
    ["no policies", { roles: {} }],
    ["roles as a list", { roles: ["public"], policies: {} }],
    ["an empty role", { roles: { public: null }, policies: {} }],
    ["members not a list", { roles: { staff: { members: "ana@example.test" } }, policies: {} }],
    ["paths not a list", { roles: {}, policies: { public: { paths: "/**", access_level: "content" } } }],
    ["an unknown level", { roles: {}, policies: { public: { paths: ["/**"], access_level: "contnet" } } }],
    ["a deny rule without where", { roles: {}, policies: { public: { paths: ["/**"], access_level: "content", deny: { tags: ["x"] } } } }],
    ["a deny value that is not a list", { roles: {}, policies: { public: { paths: ["/**"], access_level: "content", deny: { where: { tags: "x" } } } } }],
  ])("%s: names the problem and allows no link at all", (_label, config) => {
    expect(accessConfigProblem(config)).toEqual(expect.any(String));
    const access = linkAccess(config as AccessConfig)!;
    expect(access.problem).toEqual(expect.any(String));
    expect(access.allowsLink(MEMO, GUIDE)).toBe(false);
  });

  it("finds no problem with a valid config", () => {
    expect(accessConfigProblem(CONFIG)).toBeNull();
  });
});

// --- pair judge -------------------------------------------------------------

const PAIR: CandidatePair = { a: GUIDE.path, b: MEMO.path, linked: false, sources: [{ generator: "tfidf", score: 0.4 }] };

function graph(config: AccessConfig | null, extra: SpandrelNode[] = []): JudgeGraph {
  return {
    nodes: new Map([GUIDE, MEMO, ...extra].map((n) => [n.path, n])),
    edges: [],
    linkTypes: new Map([["uses", { stem: "uses" }], ["owned-by", { stem: "owned-by" }]]),
    access: linkAccess(config),
  };
}

function respond(req: DecisionRequest, nouls: Record<string, number>): DecisionResponse {
  const answers: Record<string, DecisionAnswer> = {};
  for (const [id, q] of Object.entries(req.questions)) {
    if (q.type === "choice") answers[id] = { type: "choice", choice: "uses", probabilities: { uses: 1 } };
    else answers[id] = { type: "noul", probability: nouls[id] ?? 0.05 };
  }
  return { answers, latencyMs: 1 };
}

const mock = (nouls: Record<string, number>) => {
  const calls: DecisionRequest[] = [];
  const provider: DecisionProvider = { model: "mock", async decide(req) { calls.push(req); return respond(req, nouls); } };
  return { provider, calls };
};
const judge = (g: JudgeGraph, nouls: Record<string, number>, pairs = [PAIR]) => judgePairs(pairs, g, mock(nouls));

describe("pair judge with an access boundary", () => {
  it("does not suggest the blocked direction, and counts it", async () => {
    const r = await judge(graph(CONFIG), { [PAIR_Q.aRefersB]: 0.95 });
    expect(r.warnings).toEqual([]);
    expect(r.heldByAccess).toBe(1);
  });

  it("offers the allowed direction when its own relevance qualifies", async () => {
    const r = await judge(graph(CONFIG), { [PAIR_Q.aRefersB]: 0.95, [PAIR_Q.bRefersA]: 0.8 });
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatchObject({ path: MEMO.path, type: "missing_link", score: 0.8 });
    expect(r.heldByAccess).toBe(1);
  });

  it("counts nothing when the allowed direction was the better one anyway", async () => {
    const r = await judge(graph(CONFIG), { [PAIR_Q.aRefersB]: 0.8, [PAIR_Q.bRefersA]: 0.95 });
    expect(r.warnings.map((w) => w.path)).toEqual([MEMO.path]);
    expect(r.heldByAccess).toBe(0);
  });

  it("counts nothing when the blocked direction was not relevant", async () => {
    expect((await judge(graph(CONFIG), {})).heldByAccess).toBe(0);
  });

  it("still reports duplicates and conflicts across the boundary", async () => {
    const r = await judge(graph(CONFIG), {
      [PAIR_Q.sameSubject]: 0.9, [PAIR_Q.redundant]: 0.9, [PAIR_Q.contradict]: 0.9, [PAIR_Q.aRefersB]: 0.9,
    });
    expect(r.warnings.map((w) => w.type).sort()).toEqual(["content_conflict", "duplicate_node"]);
    expect(r.heldByAccess).toBe(0); // a duplicate is merged, not linked
  });

  it("sends one request and leaves out the link-type questions for a blocked direction", () => {
    const req = pairJudge.buildRequest(PAIR, graph(CONFIG))!;
    expect(req.questions).not.toHaveProperty(PAIR_Q.typeAB);
    expect(req.questions).not.toHaveProperty(PAIR_Q.typeABFits);
    expect(req.questions).toHaveProperty(PAIR_Q.typeBA);
    expect(req.questions).toHaveProperty(PAIR_Q.contradict);
  });

  it("leaves link types out of state when both directions are blocked", () => {
    const g = graph("broken" as unknown as AccessConfig);
    const req = pairJudge.buildRequest(PAIR, g)!;
    expect((req.state as PairState).link_types).toBeUndefined();
    expect(Object.keys(req.questions).filter((q) => q.startsWith("link_type"))).toEqual([]);
  });

  it("sends the same request and gives the same result as before without a config", async () => {
    const without = graph(null);
    delete without.access;
    expect(pairJudge.buildRequest(PAIR, graph(null))).toEqual(pairJudge.buildRequest(PAIR, without));
    const r = await judge(without, { [PAIR_Q.aRefersB]: 0.95 });
    expect(r.warnings.map((w) => w.path)).toEqual([GUIDE.path]);
    expect(r.heldByAccess).toBe(0);
  });

  it("blocked suggestions use up no places under the per-page cap", async () => {
    const open = node("/guide/zebra");
    const memos = ["a", "b", "c"].map((x) => node(`/staff/${x}`));
    const pairs = [...memos, open].map((n) => ({ ...PAIR, b: n.path }));
    const g = graph(CONFIG, [...memos, open]);
    const r = await judge(g, { [PAIR_Q.aRefersB]: 0.95 }, pairs);
    const { kept, held } = rankMissingLinks(r.warnings, 1);
    expect(kept.map((w) => w.message)).toEqual([expect.stringContaining("→ /guide/zebra")]);
    expect(held).toBe(0);
    expect(r.heldByAccess).toBe(3);
  });

  it("runJudges reports the count", async () => {
    const g = graph(CONFIG);
    const plan = { ...planJudges(g, []), pairs: [PAIR] };
    expect((await runJudges(g, plan, mock({ [PAIR_Q.aRefersB]: 0.95 }))).heldByAccess).toBe(1);
  });
});
