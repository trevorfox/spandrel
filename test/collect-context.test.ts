import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { compile } from "../src/compiler/compiler.js";
import { AccessPolicy } from "../src/access/policy.js";
import type { Actor } from "../src/access/types.js";
import { collectContext } from "../src/traversal/collect-context.js";
import type {
  DecisionAnswer,
  DecisionProvider,
  DecisionRequest,
} from "../src/traversal/decision-provider.js";
import { createTempDir, writeIndex } from "./test-helpers.js";

const adminPolicy = new AccessPolicy({
  roles: { admin: { default: true } },
  policies: {
    admin: {
      paths: ["/**"],
      access_level: "traverse",
      operations: ["read", "write", "admin"],
    },
  },
});

const ANON: Actor = { tier: "anonymous" };

interface MockRule {
  open?: number;
  walk?: number;
  /** Final ranking: "holds what the goal needs" probability. Defaults to `open`. */
  fit?: number;
  /** Final ranking: Choice weight, normalized across the options. Defaults to `open`. */
  pick?: number;
}

/**
 * Deterministic mock DecisionProvider keyed by node path. Records every
 * `state` it receives so tests can assert AccessPolicy / no-body invariants.
 */
function makeMockProvider(
  rules: Record<string, MockRule>,
  opts?: { doneProb?: number; onRequest?: (req: DecisionRequest) => void },
): { provider: DecisionProvider; requests: DecisionRequest[] } {
  const requests: DecisionRequest[] = [];
  const provider: DecisionProvider = {
    model: "mock-jev",
    async decide(req) {
      requests.push(req);
      opts?.onRequest?.(req);
      const state = req.state as {
        frontier?: Array<{ id: number; path: string }>;
        candidates?: Array<{ id: number; path: string }>;
      };
      const answers: Record<string, DecisionAnswer> = {};

      for (const [key, q] of Object.entries(req.questions)) {
        if (key === "__done") {
          answers[key] = { type: "noul", probability: opts?.doneProb ?? 0.2 };
          continue;
        }
        const openMatch = key.match(/^open_(\d+)$/);
        if (openMatch && state.frontier) {
          const idx = Number(openMatch[1]);
          const p = state.frontier[idx]?.path ?? "";
          answers[key] = { type: "noul", probability: rules[p]?.open ?? 0.05 };
          continue;
        }
        const walkMatch = key.match(/^walk_(\d+)$/);
        if (walkMatch && state.frontier) {
          const idx = Number(walkMatch[1]);
          const p = state.frontier[idx]?.path ?? "";
          answers[key] = { type: "noul", probability: rules[p]?.walk ?? 0.05 };
          continue;
        }
        if (q.type === "choice") {
          const names = Object.keys(q.criteria);
          const w = names.map((n) => rules[n]?.pick ?? rules[n]?.open ?? 0.05);
          const total = w.reduce((x, y) => x + y, 0) || 1;
          const probabilities = Object.fromEntries(names.map((n, i) => [n, w[i] / total]));
          const choice = names[w.indexOf(Math.max(...w))];
          answers[key] = { type: "choice", choice, probabilities };
          continue;
        }
        const fitsMatch = key.match(/^fits_(\d+)$/);
        const best = req.questions.best;
        if (fitsMatch && best?.type === "choice") {
          const p = Object.keys(best.criteria)[Number(fitsMatch[1])] ?? "";
          answers[key] = { type: "noul", probability: rules[p]?.fit ?? rules[p]?.open ?? 0.05 };
          continue;
        }
        answers[key] =
          q.type === "noul"
            ? { type: "noul", probability: 0.1 }
            : { type: "choice", choice: "", probabilities: {} };
      }

      return { answers, latencyMs: 1 };
    },
  };
  return { provider, requests };
}

describe("collectContext", () => {
  let root: string;

  beforeEach(() => {
    root = createTempDir();
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("walks from start along typed links, opens relevant nodes, and attaches connecting edges", async () => {
    writeIndex(root, { name: "Root", description: "Company brain" }, "Root body.");
    writeIndex(path.join(root, "clients"), { name: "Clients", description: "Active client engagements" }, "Clients list.");
    writeIndex(
      path.join(root, "clients", "acme"),
      {
        name: "Acme Corp",
        description: "Enterprise SaaS client",
        links: [{ to: "/people/jane", type: "led-by", description: "Account lead since Q2" }],
      },
      "Acme Corp engagement details.",
    );
    writeIndex(path.join(root, "people"), { name: "People", description: "Team roster" }, "People.");
    writeIndex(path.join(root, "people", "jane"), { name: "Jane Doe", description: "Principal consultant" }, "Jane leads enterprise accounts.");

    const store = await compile(root);
    const { provider, requests } = makeMockProvider(
      {
        "/clients/acme": { open: 0.92 },
        "/people/jane": { open: 0.88, walk: 0.1 },
      },
      { doneProb: 0.95 },
    );

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/clients/acme"],
      goal: "Who leads Acme Corp?",
      seedWithSearch: false,
    });

    expect(pack.nodes.map((n) => n.path)).toEqual(["/clients/acme", "/people/jane"]);
    expect(pack.nodes[0].content).toContain("Acme Corp engagement details");
    expect(pack.nodes[1].content).toContain("Jane leads enterprise accounts");
    // A link into a packed node is listed on that node, not in the flat edges.
    expect(pack.nodes[1].incoming.links).toContainEqual({
      from: "/clients/acme",
      linkType: "led-by",
      description: "Account lead since Q2",
    });
    expect(pack.edges.some((e) => e.to === "/people/jane")).toBe(false);
    expect(pack.coverage.jevCalls).toBe(2); // 1 hop + the final ranking
    expect(pack.coverage.finalRankRan).toBe(true);

    // Traversal state must never contain full markdown bodies.
    const rawState = JSON.stringify(requests[0].state);
    expect(rawState).not.toContain("Acme Corp engagement details");
    expect(rawState).not.toContain("Jane leads enterprise accounts");
  });

  it("separates walk vs open so hubs are traversed through without opening their bodies", async () => {
    writeIndex(root, { name: "Root", description: "Root" }, "Root body.");
    writeIndex(path.join(root, "services"), { name: "Services", description: "Service catalog" }, "Services hub.");
    writeIndex(
      path.join(root, "services", "seo"),
      {
        name: "SEO + Content",
        description: "Organic growth service",
        links: [
          { to: "/clients/initech", type: "applied-to", description: "SEO + outbound" },
          { to: "/clients/globex", type: "applied-to", description: "SEO retainer" },
        ],
      },
      "SEO service overview.",
    );
    writeIndex(path.join(root, "clients"), { name: "Clients", description: "Clients" }, "Clients.");
    writeIndex(path.join(root, "clients", "initech"), { name: "Initech", description: "Data platform client" }, "Initech SEO scope.");
    writeIndex(path.join(root, "clients", "globex"), { name: "Globex", description: "BI consulting client" }, "Globex SEO scope.");
    writeIndex(path.join(root, "clients", "other"), { name: "Other Co", description: "Paid ads only" }, "Ads only.");

    const store = await compile(root);
    const { provider } = makeMockProvider({
      "/services": { open: 0.1, walk: 0.9 },
      "/services/seo": { open: 0.85, walk: 0.9 },
      "/clients/initech": { open: 0.9, walk: 0.1 },
      "/clients/globex": { open: 0.88, walk: 0.1 },
      "/clients/other": { open: 0.05, walk: 0.05 },
    });

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/services"],
      goal: "Which clients receive SEO + Content and what is the scope?",
      seedWithSearch: false,
    });

    const paths = pack.nodes.map((n) => n.path);
    expect(paths).not.toContain("/services"); // hub walked through, not opened
    expect(paths).toContain("/services/seo");
    expect(paths).toContain("/clients/initech");
    expect(paths).toContain("/clients/globex");
    expect(paths).not.toContain("/clients/other");
    expect(pack.coverage.hopsRun).toBe(2);
  });

  it("follows incoming backlinks during traversal", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "patterns"), { name: "Patterns", description: "Reusable patterns" });
    writeIndex(path.join(root, "patterns", "seo-routine"), { name: "SEO Routine", description: "GSC analysis pattern" }, "Pattern details.");
    writeIndex(path.join(root, "clients"), { name: "Clients", description: "Clients" });
    writeIndex(
      path.join(root, "clients", "initech"),
      {
        name: "Initech",
        description: "Client applying SEO routine",
        links: [{ to: "/patterns/seo-routine", type: "applies-pattern", description: "First deployment" }],
      },
      "Initech deployment details.",
    );

    const store = await compile(root);
    const { provider } = makeMockProvider({
      "/patterns/seo-routine": { open: 0.9, walk: 0.85 },
      "/clients/initech": { open: 0.85, walk: 0.1 },
    });

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/patterns"],
      goal: "Where has SEO Routine been deployed?",
      seedWithSearch: false,
    });

    expect(pack.nodes.map((n) => n.path)).toEqual(["/patterns/seo-routine", "/clients/initech"]);
    const routine = pack.nodes.find((n) => n.path === "/patterns/seo-routine")!;
    expect(routine.incoming.links.map((l) => `${l.from} ${l.linkType}`)).toContain(
      "/clients/initech applies-pattern",
    );
    expect(routine.incoming.more).toBeUndefined();
  });

  it("returns coverage ledger when no nodes match (negative proof)", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "clients"), { name: "Clients", description: "All clients" });
    writeIndex(path.join(root, "clients", "initech"), { name: "Initech", description: "US B2B SaaS analytics client" }, "US client.");
    writeIndex(path.join(root, "clients", "acme"), { name: "Acme", description: "US enterprise fintech client" }, "US fintech.");

    const store = await compile(root);
    const { provider } = makeMockProvider({
      "/clients": { open: 0.1 },
      "/clients/initech": { open: 0.02, walk: 0.02 },
      "/clients/acme": { open: 0.03, walk: 0.02 },
    });

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/clients"],
      goal: "Have we worked with a European healthcare client?",
      seedWithSearch: false,
    });

    expect(pack.nodes).toEqual([]);
    expect(pack.coverage.nodesInspected).toBeGreaterThanOrEqual(3);
    const clientCoverage = pack.coverage.bySource.find((c) => c.source === "/clients");
    expect(clientCoverage).toBeDefined();
    expect([...clientCoverage!.inspected].sort()).toEqual([
      "/clients/acme",
      "/clients/initech",
    ]);
  });

  it("opens one body when the final Choice is sure, and lists the rest", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "docs"), { name: "Docs", description: "Docs" });
    writeIndex(path.join(root, "docs", "a"), { name: "Doc A", description: "Looks great" }, "A".repeat(1200));
    writeIndex(path.join(root, "docs", "b"), { name: "Doc B", description: "Also looks great" }, "B".repeat(1200));
    writeIndex(path.join(root, "docs", "c"), { name: "Doc C", description: "False positive description" }, "C".repeat(1200));

    const store = await compile(root);
    const { provider, requests } = makeMockProvider({
      "/docs": { open: 0.05, pick: 0 },
      "/docs/a": { open: 0.85, pick: 0.9, fit: 0.9 },
      "/docs/b": { open: 0.8, pick: 0.05, fit: 0.7 },
      "/docs/c": { open: 0.9, pick: 0.05, fit: 0.1 },
    });

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/docs"],
      goal: "Find essential doc",
      seedWithSearch: false,
    });

    expect(pack.coverage.finalRankRan).toBe(true);
    expect(pack.coverage.answerFound).toBe(true);
    expect(pack.nodes.map((n) => n.path)).toEqual(["/docs/a"]);
    // Ranked candidates that fit come first, then those that do not.
    expect(pack.runnerUps.map((r) => r.path).slice(0, 2)).toEqual(["/docs/b", "/docs/c"]);

    // One request: the Choice in both option orders, and one Noul per candidate,
    // each naming its candidate. The goal is the only state.
    const final = requests[requests.length - 1];
    expect(final.state).toEqual({ goal: "Find essential doc" });
    const best = final.questions.best;
    const reversed = final.questions.best_reversed;
    expect(best.type).toBe("choice");
    expect(reversed.type).toBe("choice");
    if (best.type !== "choice" || reversed.type !== "choice") return;
    expect(Object.keys(reversed.criteria)).toEqual(Object.keys(best.criteria).reverse());
    const fits = Object.entries(final.questions).filter(([k]) => k.startsWith("fits_"));
    expect(fits).toHaveLength(Object.keys(best.criteria).length);
    expect(fits[0][1].instructions).toContain(Object.keys(best.criteria)[0]);
  });

  it("opens up to three bodies when the Choice is not sure", async () => {
    writeWideGraph(6, 400);
    const rules: Record<string, MockRule> = {};
    for (let i = 0; i < 6; i++) rules[`/notes/n${i}`] = { open: 0.6, pick: 1, fit: 0.2 + i / 10 };
    const { provider } = makeMockProvider(rules, { doneProb: 0.1 });

    const pack = await collectContext(await compile(root), adminPolicy, ANON, provider, {
      start: ["/notes"],
      goal: "Summarize the notes",
      seedWithSearch: false,
    });

    // Equal Choice probabilities: ties go to the candidate likelier to fit.
    expect(pack.nodes.map((n) => n.path)).toEqual(["/notes/n5", "/notes/n4", "/notes/n3"]);
  });

  it("opens nothing when no candidate holds what the goal needs", async () => {
    writeWideGraph(4, 400);
    const rules: Record<string, MockRule> = {};
    for (let i = 0; i < 4; i++) rules[`/notes/n${i}`] = { open: 0.6, fit: 0.1 };
    const { provider } = makeMockProvider(rules, { doneProb: 0.1 });

    const pack = await collectContext(await compile(root), adminPolicy, ANON, provider, {
      start: ["/notes"],
      goal: "Do we sell podcasts?",
      seedWithSearch: false,
    });

    expect(pack.nodes).toEqual([]);
    expect(pack.coverage.answerFound).toBe(false);
    expect(pack.runnerUps.map((r) => r.path)).toContain("/notes/n0");
  });

  it("seeds hop 0 with keyword search hits to catch facts buried only in bodies", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "misc"), { name: "Misc", description: "Miscellaneous notes" });
    writeIndex(
      path.join(root, "misc", "hidden"),
      { name: "Q3 Notes", description: "General notes" },
      "The secret zephyr protocol key rotates every Thursday.",
    );

    const store = await compile(root);
    const { provider } = makeMockProvider({
      "/misc/hidden": { open: 0.92, walk: 0.1 },
    });

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/"],
      goal: "zephyr",
      seedWithSearch: true,
    });

    expect(pack.nodes.map((n) => n.path)).toContain("/misc/hidden");
    expect(pack.nodes.find((n) => n.path === "/misc/hidden")?.via).toContain("search-seed");
  });

  it("enforces AccessPolicy: hides none/exists nodes from Jev and never opens description-only bodies", async () => {
    writeIndex(root, { name: "Root", description: "Root" }, "Public root.");
    writeIndex(path.join(root, "public"), { name: "Public", description: "Public docs" }, "Public body.");
    writeIndex(path.join(root, "restricted"), { name: "Restricted", description: "Description-only metadata" }, "SECRET BODY SHOULD NOT OPEN.");
    writeIndex(path.join(root, "secret"), { name: "Secret", description: "TOP SECRET DESCRIPTION" }, "TOP SECRET BODY.");

    const policy = new AccessPolicy({
      roles: {
        pub: { members: ["alice"] },
        preview: { members: ["alice"] },
      },
      policies: {
        pub: { paths: ["/", "/public", "/public/**"], access_level: "traverse", operations: ["read"] },
        preview: { paths: ["/restricted", "/restricted/**"], access_level: "description", operations: ["read"] },
      },
    });
    const alice: Actor = { tier: "authenticated", id: "alice", roles: ["pub", "preview"] };

    const store = await compile(root);
    const { provider, requests } = makeMockProvider({
      "/public": { open: 0.9 },
      "/restricted": { open: 0.95 },
      "/secret": { open: 0.99 },
    });

    const pack = await collectContext(store, policy, alice, provider, {
      start: ["/"],
      goal: "Everything",
      seedWithSearch: true,
    });

    // Secret must NEVER appear in Jev's state, pack nodes, runnerUps, or coverage.
    const allStates = JSON.stringify(requests.map((r) => r.state));
    expect(allStates).not.toContain("TOP SECRET DESCRIPTION");
    expect(allStates).not.toContain("/secret");
    expect(JSON.stringify(pack)).not.toContain("/secret");
    expect(JSON.stringify(pack)).not.toContain("SECRET BODY SHOULD NOT OPEN");

    // Restricted has description access: can be seen/runner-up, never opened into `nodes`.
    expect(pack.nodes.map((n) => n.path)).toEqual(["/public"]);
    expect(pack.runnerUps.some((r) => r.path === "/restricted")).toBe(true);
  });

  it("does not follow or quote inline body links the reader cannot read", async () => {
    // An inline link's anchor text comes from the body; at `description` the
    // reader may not see it, in either direction.
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "a"), { name: "A", description: "Node A" }, "See [SECRET-ANCHOR](/b).");
    writeIndex(path.join(root, "b"), { name: "B", description: "Node B" });
    const policy = new AccessPolicy({
      roles: { preview: { members: ["alice"] } },
      policies: { preview: { paths: ["/", "/a", "/b"], access_level: "description", operations: ["read"] } },
    });
    const alice: Actor = { tier: "authenticated", id: "alice", roles: ["preview"] };
    const store = await compile(root);
    for (const start of ["/a", "/b"]) {
      const { provider, requests } = makeMockProvider({});
      const pack = await collectContext(store, policy, alice, provider, { start: [start], goal: "anything" });
      expect(JSON.stringify([pack, requests.map((r) => r.state)])).not.toContain("SECRET-ANCHOR");
    }
    // A reader with content on the linking node still gets the link.
    const { provider, requests } = makeMockProvider({});
    await collectContext(store, new AccessPolicy(null), { tier: "anonymous" }, provider, { start: ["/a"], goal: "anything" });
    expect(JSON.stringify(requests.map((r) => r.state))).toContain("SECRET-ANCHOR");
  });

  it("keeps unreadable body and edge text out of seeding, provider state and the pack", async () => {
    // Keyword search matches bodies and raw edge text, neither of which a
    // description-level actor may see.
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(
      path.join(root, "restricted"),
      { name: "Restricted", description: "Description-only metadata" },
      "Before zephyr AFTER-BODY-SECRET.",
    );
    writeIndex(path.join(root, "hidden"), { name: "Hidden", description: "Hidden node" });
    writeIndex(path.join(root, "linked"), {
      name: "Linked",
      description: "Visible node",
      links: [{ to: "/hidden", type: "relates-to", description: "zephyr EDGE-SECRET" }],
    });

    const policy = new AccessPolicy({
      roles: { preview: { members: ["alice"] } },
      policies: {
        preview: { paths: ["/", "/restricted", "/linked"], access_level: "description", operations: ["read"] },
      },
    });
    const alice: Actor = { tier: "authenticated", id: "alice", roles: ["preview"] };
    const { provider, requests } = makeMockProvider({});

    const pack = await collectContext(await compile(root), policy, alice, provider, {
      start: ["/nonexistent"],
      goal: "zephyr",
      seedWithSearch: true,
    });

    const seen = JSON.stringify([pack, requests.map((r) => r.state)]);
    // "zephyr" appears only in a body this actor can't read and in an edge
    // description, so neither node is seeded: seeding on them would reveal
    // where the word appears.
    expect(seen).not.toContain("/restricted");
    expect(seen).not.toContain("/linked");
    expect(seen).not.toContain("AFTER-BODY-SECRET");
    expect(seen).not.toContain("EDGE-SECRET");
    expect(seen).not.toContain("/hidden");
  });

  it("handles cycles without infinite loops and respects maxHops cap", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(
      path.join(root, "a"),
      { name: "A", description: "Node A", links: [{ to: "/b", type: "relates-to" }] },
      "Body A",
    );
    writeIndex(
      path.join(root, "b"),
      { name: "B", description: "Node B", links: [{ to: "/a", type: "relates-to" }] },
      "Body B",
    );

    const store = await compile(root);
    const { provider } = makeMockProvider({
      "/a": { open: 0.8, walk: 0.95 },
      "/b": { open: 0.8, walk: 0.95 },
    });

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/a"],
      goal: "Cycle test",
      maxHops: 99, // clamped internally
      seedWithSearch: false,
    });

    expect(pack.nodes.map((n) => n.path).sort()).toEqual(["/a", "/b"]);
    expect(pack.coverage.stoppedReason).toBe("frontier_exhausted");
    expect(pack.coverage.jevCalls).toBeLessThanOrEqual(2);
  });

  it("excludes non-navigable companion nodes unless includeNonNavigable is true", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "clients"), { name: "Clients", description: "Clients" });
    fs.writeFileSync(
      path.join(root, "clients", "DESIGN.md"),
      "---\nname: Clients Design\ndescription: Internal guide\n---\nInternal body.\n",
    );

    const store = await compile(root);
    const { provider: p1 } = makeMockProvider({ "/clients/DESIGN": { open: 0.95 } });
    const packDefault = await collectContext(store, adminPolicy, ANON, p1, {
      start: ["/clients"],
      goal: "Internal guide",
      seedWithSearch: true,
    });
    expect(packDefault.nodes.map((n) => n.path)).not.toContain("/clients/DESIGN");

    const { provider: p2 } = makeMockProvider({ "/clients/DESIGN": { open: 0.95 } });
    const packWithNonNav = await collectContext(store, adminPolicy, ANON, p2, {
      start: ["/clients"],
      goal: "Internal guide",
      includeNonNavigable: true,
      seedWithSearch: false,
    });
    expect(packWithNonNav.nodes.map((n) => n.path)).toContain("/clients/DESIGN");
  });

  it("keeps typed edges to nodes outside the pack, in both directions, without leaking hidden ones", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "patterns"), { name: "Patterns", description: "Patterns" });
    writeIndex(path.join(root, "patterns", "audit"), { name: "Audit", description: "Audit routine" });
    writeIndex(path.join(root, "patterns", "hub"), { name: "Hub", description: "Hub layout" });
    writeIndex(path.join(root, "clients"), { name: "Clients", description: "Clients" });
    for (const [client, pattern] of [["acme", "audit"], ["globex", "hub"], ["hidden", "audit"]]) {
      writeIndex(
        path.join(root, "clients", client),
        {
          name: client,
          description: `${client} client`,
          links: [{ to: `/patterns/${pattern}`, type: "applies-pattern", description: `${client} rollout` }],
        },
        "See [patterns](/patterns).",
      );
    }
    const policy = new AccessPolicy({
      roles: { r: { members: ["alice"] } },
      policies: {
        r: {
          paths: ["/", "/patterns", "/patterns/**", "/clients", "/clients/acme", "/clients/globex"],
          access_level: "traverse",
          operations: ["read"],
        },
      },
    });
    const alice: Actor = { tier: "authenticated", id: "alice", roles: ["r"] };
    const { provider } = makeMockProvider({
      "/patterns/audit": { open: 0.9 },
      "/patterns/hub": { open: 0.4, fit: 0.1 }, // runner-up
    });

    const pack = await collectContext(await compile(root), policy, alice, provider, {
      start: ["/patterns"],
      goal: "where were patterns used",
      maxHops: 1,
      seedWithSearch: false,
    });

    expect(pack.nodes.map((n) => n.path)).toEqual(["/patterns/audit"]);
    const audit = pack.nodes[0];
    expect(audit.incoming.links.map((l) => `${l.from} ${l.linkType}`)).toContain(
      "/clients/acme applies-pattern",
    );
    // The hidden client's link is neither listed nor counted.
    expect(audit.incoming.links.some((l) => l.from === "/clients/hidden")).toBe(false);
    expect(audit.incoming.total).toBe(audit.incoming.links.length);
    const typed = pack.edges.map((e) => `${e.from} ${e.linkType} ${e.to}`);
    expect(typed).toContain("/clients/globex applies-pattern /patterns/hub");
    // Prose mentions to outside nodes are noise; hidden endpoints must not leak.
    expect(pack.edges.some((e) => e.linkType === "mentions")).toBe(false);
    expect(JSON.stringify(pack)).not.toContain("hidden");
    expect(pack.edgesOmitted).toBe(0);
  });

  it("caps a hub's incoming list, counts every link, and gives the follow-up call", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "z-owner"), {
      name: "Owner",
      description: "Owner",
      links: [{ to: "/hub", type: "owns", description: "Runs the hub" }],
    });
    writeIndex(path.join(root, "hub"), { name: "Hub", description: "Hub" });
    for (let i = 0; i < 70; i++) {
      writeIndex(path.join(root, "items", `i${i}`), {
        name: `Item ${i}`,
        description: "Item",
        links: [{ to: "/hub", type: "part-of", description: `Part ${i}` }],
      });
    }
    const { provider } = makeMockProvider({ "/hub": { open: 0.9 }, "/z-owner": { open: 0.9 } });

    const pack = await collectContext(await compile(root), adminPolicy, ANON, provider, {
      start: ["/z-owner", "/hub"],
      goal: "hub",
      maxHops: 1,
      seedWithSearch: false,
    });

    const hub = pack.nodes.find((n) => n.path === "/hub")!;
    expect(hub.incoming.total).toBe(71); // the owner's link plus 70 items
    expect(hub.incoming.links).toHaveLength(15);
    expect(hub.incoming.more).toBe("get_references('/hub', 'incoming')");
    expect(pack.edgesOmitted).toBe(0);
  });

  it("shares one link budget across incoming lists and edges", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    const opens: Record<string, { open: number }> = {};
    for (let h = 0; h < 5; h++) {
      writeIndex(path.join(root, "hubs", `h${h}`), { name: `Hub ${h}`, description: "Hub" });
      opens[`/hubs/h${h}`] = { open: 0.9 - h * 0.01 };
      for (let i = 0; i < 14; i++) {
        writeIndex(path.join(root, "items", `h${h}-i${i}`), {
          name: `Item ${h}-${i}`,
          description: "Item",
          links: [{ to: `/hubs/h${h}`, type: "part-of", description: `Part ${i}` }],
        });
      }
    }
    const { provider } = makeMockProvider(opens);

    const pack = await collectContext(await compile(root), adminPolicy, ANON, provider, {
      start: ["/hubs/h0", "/hubs/h1", "/hubs/h2", "/hubs/h3", "/hubs/h4"],
      goal: "hubs",
      maxHops: 1,
      seedWithSearch: false,
    });

    const listed = pack.nodes.reduce((n, node) => n + node.incoming.links.length, 0) + pack.edges.length;
    expect(listed).toBeLessThanOrEqual(60);
    // Opened nodes come first in the budget, so their lists are complete and
    // the cap falls on the links around the candidates.
    expect(pack.nodes).toHaveLength(3);
    for (const node of pack.nodes) expect(node.incoming.links).toHaveLength(node.incoming.total);
    expect(pack.edgesOmitted).toBeGreaterThan(0);
  });

  it("gives a packed node with no links into it an explicit zero", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "tools"), { name: "Tools", description: "Tools" });
    writeIndex(path.join(root, "tools", "metaview"), { name: "Metaview", description: "A tool" }, "Body.");
    const { provider } = makeMockProvider({ "/tools/metaview": { open: 0.9 } });

    const pack = await collectContext(await compile(root), adminPolicy, ANON, provider, {
      start: ["/tools/metaview"],
      goal: "who uses metaview",
      maxHops: 1,
      seedWithSearch: false,
    });

    const node = pack.nodes.find((n) => n.path === "/tools/metaview")!;
    expect(node.incoming.links.every((l) => l.from === "/tools")).toBe(true);
    expect(node.incoming.total).toBe(node.incoming.links.length);
    expect(node.incoming.more).toBeUndefined();
  });

  it("reports coverage it left out of the listing and candidates it never inspected", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "a"), { name: "A", description: "A" });
    for (let i = 0; i < 45; i++) {
      writeIndex(path.join(root, "a", `n${i}`), { name: `N${i}`, description: "Node" });
    }
    for (let i = 0; i < 35; i++) {
      writeIndex(path.join(root, "a", "n0", `m${i}`), { name: `M${i}`, description: "Node" });
    }
    const { provider } = makeMockProvider({ "/a": { walk: 0.9 }, "/a/n0": { walk: 0.9 } });

    const { coverage } = await collectContext(await compile(root), adminPolicy, ANON, provider, {
      start: ["/"],
      goal: "nothing here",
      seedWithSearch: false,
    });

    // root + /a, then 40 of /a's 45 children (per-hop cap), then n0's 35.
    expect(coverage.nodesInspected).toBe(77);
    expect(coverage.bySource.reduce((n, s) => n + s.inspected.length, 0)).toBe(50);
    expect(coverage.inspectedOmitted).toBe(27);
    expect(coverage.frontierDropped).toBe(5);
  });

  function writeDeepGraph(body = "Churn is rising after the price change.") {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "clients"), { name: "Clients", description: "Client accounts" });
    writeIndex(path.join(root, "clients", "acme"), { name: "Acme", description: "Manufacturing client" });
    writeIndex(path.join(root, "clients", "acme", "risks"), { name: "Risks", description: "Account risks" });
    writeIndex(
      path.join(root, "clients", "acme", "risks", "churn"),
      { name: "Churn risk", description: "Why Acme might leave" },
      body,
    );
  }

  it("seeds from the goal's keywords, not the whole goal as one phrase", async () => {
    writeDeepGraph();
    const store = await compile(root);
    const { provider } = makeMockProvider(
      { "/clients/acme/risks/churn": { open: 0.95 } },
      { doneProb: 0.95 },
    );

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/"],
      goal: "What churn risks does Acme face right now?",
      maxHops: 1,
    });

    expect(pack.nodes.map((n) => n.path)).toEqual(["/clients/acme/risks/churn"]);
  });

  it("does not seed from body-only keyword matches the actor cannot read", async () => {
    writeDeepGraph("The zephyr contract renewal is at risk.");
    const store = await compile(root);
    const descriptionOnly = new AccessPolicy({
      roles: { reader: { default: true } },
      policies: { reader: { paths: ["/**"], access_level: "description", operations: ["read"] } },
    });
    const { provider, requests } = makeMockProvider({}, { doneProb: 0.95 });

    await collectContext(store, descriptionOnly, ANON, provider, {
      start: ["/clients"],
      goal: "zephyr",
      maxHops: 1,
    });

    const seen = JSON.stringify(requests.map((r) => r.state));
    expect(seen).not.toContain("/clients/acme/risks/churn");
  });

  it("keeps walking past maxHops when nothing has been opened yet", async () => {
    writeDeepGraph();
    const store = await compile(root);
    const walkAll = { walk: 0.9, open: 0.1 };
    const { provider } = makeMockProvider(
      {
        "/clients": walkAll,
        "/clients/acme": walkAll,
        "/clients/acme/risks": walkAll,
        "/clients/acme/risks/churn": { open: 0.95 },
      },
      { doneProb: 0.1 },
    );

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/"],
      goal: "Find the account at risk",
      seedWithSearch: false,
    });

    expect(pack.nodes.map((n) => n.path)).toEqual(["/clients/acme/risks/churn"]);
    expect(pack.coverage.hopsRun).toBeGreaterThan(3);
  });

  it("still stops at maxHops when something was opened", async () => {
    writeDeepGraph();
    const store = await compile(root);
    const { provider } = makeMockProvider(
      {
        "/clients": { walk: 0.9, open: 0.6 },
        "/clients/acme": { walk: 0.9, open: 0.1 },
        "/clients/acme/risks": { walk: 0.9, open: 0.1 },
      },
      { doneProb: 0.1 },
    );

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/"],
      goal: "Find the account at risk",
      seedWithSearch: false,
    });

    expect(pack.coverage.hopsRun).toBe(3);
    expect(pack.coverage.stoppedReason).toBe("max_hops");
  });

  function writeWideGraph(count: number, bodyChars: number) {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "notes"), { name: "Notes", description: "Notes" });
    for (let i = 0; i < count; i++) {
      writeIndex(path.join(root, "notes", `n${i}`), { name: `Note ${i}`, description: `Note ${i}` }, "x".repeat(bodyChars));
    }
  }

  it("bounds the final ranking request however many candidates the walk found", async () => {
    writeWideGraph(40, 20_000);
    const store = await compile(root);
    const rules: Record<string, MockRule> = {};
    for (let i = 0; i < 40; i++) rules[`/notes/n${i}`] = { open: 0.9 };
    const { provider, requests } = makeMockProvider(rules, { doneProb: 0.1 });

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/notes"],
      goal: "Summarize the notes",
      seedWithSearch: false,
    });

    const final = requests.find((r) => r.questions.best);
    expect(final).toBeDefined();
    const best = final!.questions.best;
    if (best.type !== "choice") throw new Error("expected a choice");
    expect(Object.keys(best.criteria).length).toBeLessThanOrEqual(20);
    // Each question stays well inside the provider's per-question limit.
    expect(JSON.stringify(best).length).toBeLessThan(60_000);
    expect(JSON.stringify(final!.questions).length).toBeLessThan(200_000);
    expect(pack.coverage.finalRankRan).toBe(true);
    expect(pack.nodes.length).toBeLessThanOrEqual(3);
  });

  it("falls back to the walk's order when the final ranking fails", async () => {
    writeWideGraph(12, 4_000);
    const store = await compile(root);
    const rules: Record<string, MockRule> = {};
    for (let i = 0; i < 12; i++) rules[`/notes/n${i}`] = { open: 0.5 + i / 100 };
    const { provider: base } = makeMockProvider(rules, { doneProb: 0.1 });
    const provider: DecisionProvider = {
      model: "mock",
      async decide(req) {
        if (req.questions.best) throw new Error("max_tokens_exceeded");
        return base.decide(req);
      },
    };

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/notes"],
      goal: "Summarize the notes",
      maxNodes: 4,
      seedWithSearch: false,
    });

    expect(pack.nodes.map((n) => n.path)).toEqual(["/notes/n11", "/notes/n10", "/notes/n9", "/notes/n8"]);
    expect(pack.coverage.finalRankRan).toBe(false);
    expect(pack.coverage.answerFound).toBeUndefined();
  });

  it("leaves prose mentions out of edges because the packed bodies already carry them", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "clients"), { name: "Clients", description: "Clients" });
    writeIndex(
      path.join(root, "clients", "acme"),
      {
        name: "Acme",
        description: "Client",
        links: [{ to: "/people/jane", type: "led-by", description: "Account lead" }],
      },
      "Account is led by [Jane](/people/jane) and also see [Other](/people/bob).",
    );
    writeIndex(path.join(root, "people"), { name: "People", description: "People" });
    writeIndex(path.join(root, "people", "jane"), { name: "Jane", description: "Lead" }, "Jane.");
    writeIndex(path.join(root, "people", "bob"), { name: "Bob", description: "Advisor" }, "Bob.");

    const store = await compile(root);
    const { provider } = makeMockProvider(
      {
        "/clients/acme": { open: 0.95 },
        "/people/jane": { open: 0.95 },
        "/people/bob": { open: 0.95 },
      },
      { doneProb: 0.95 },
    );

    const pack = await collectContext(store, adminPolicy, ANON, provider, {
      start: ["/clients/acme"],
      goal: "Who works with Acme?",
      seedWithSearch: false,
    });

    // Acme -> Jane: the typed `led-by` link stays; the prose mention of Jane does not.
    const jane = pack.nodes.find((n) => n.path === "/people/jane")!;
    expect(jane.incoming.links.filter((l) => l.from === "/clients/acme")).toEqual([
      { from: "/clients/acme", linkType: "led-by", description: "Account lead" },
    ]);
    // Acme -> Bob is only a prose link, and it is already in Acme's packed body.
    expect(pack.edges.some((e) => e.linkType === "mentions")).toBe(false);
    expect(pack.nodes.some((n) => n.incoming.links.some((l) => l.linkType === "mentions"))).toBe(false);
    expect(pack.nodes.find((n) => n.path === "/clients/acme")!.content).toContain("[Other](/people/bob)");
  });
});
