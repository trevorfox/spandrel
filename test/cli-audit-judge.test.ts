/**
 * `spandrel audit --judge` / `--judge-plan` wiring. A mock DecisionProvider
 * stands in for Jev; no network.
 */
import { describe, expect, it, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { parseAuditArgs, runAudit } from "../src/cli-audit.js";
import type { DecisionProvider, DecisionRequest, DecisionResponse } from "../src/traversal/decision-provider.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function write(dir: string, rel: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

/** Fictional two-collection graph with one typed link. */
function fixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spandrel-judge-"));
  dirs.push(dir);
  write(dir, "index.md", "---\nname: Harbor Co\ndescription: Operating graph for a fictional ferry company\n---\n\nRoot body.\n");
  write(dir, "routes/index.md", "---\nname: Routes\ndescription: Ferry routes and the crews that run them\n---\n\nEvery route.\n");
  write(
    dir,
    "routes/north.md",
    "---\nname: North Route\ndescription: The north route runs hourly to Gull Island in summer\nlinks:\n  - to: /crews/teal\n    type: run-by\n    description: Teal crew staffs every north crossing\n---\n\nThe north route uses the Petrel ferry. Teal crew runs it.\n",
  );
  write(dir, "crews/index.md", "---\nname: Crews\ndescription: The crews who staff ferry crossings\n---\n\nAll crews.\n");
  write(dir, "crews/teal.md", "---\nname: Teal Crew\ndescription: Teal crew staffs the north route on the Petrel ferry\n---\n\nTeal crew runs the Petrel on the north route.\n");
  return dir;
}

function sink() {
  const lines: string[] = [];
  return { lines, write: (l: string) => lines.push(l) };
}

/** Answers every Noul with `p` (0.5 = unsettled → no findings) and every Choice with its first option. */
function provider(p: number, fail = false): DecisionProvider & { calls: DecisionRequest[] } {
  const calls: DecisionRequest[] = [];
  return {
    model: "mock",
    calls,
    async decide(req) {
      calls.push(req);
      if (fail) throw new Error("boom");
      const answers: DecisionResponse["answers"] = {};
      for (const [id, q] of Object.entries(req.questions)) {
        if (q.type === "choice") {
          const opts = Object.keys(q.criteria);
          answers[id] = { type: "choice", choice: opts[0], probabilities: Object.fromEntries(opts.map((o, i) => [o, i === 0 ? 1 : 0])) };
        } else if (q.type === "noul") {
          answers[id] = { type: "noul", probability: p };
        }
      }
      return { answers, latencyMs: 0, inputTokens: 10 };
    },
  };
}

describe("audit --judge", () => {
  it("parses the judge flags", () => {
    const o = parseAuditArgs(["g", "--judge", "--judge-scope=edges,pairs", "--judge-concurrency", "3", "--judge-max-links=5"]);
    expect(o).toMatchObject({ judge: true, judgeScopes: ["edges", "pairs"], judgeConcurrency: 3, judgeMaxLinks: 5 });
    expect(parseAuditArgs(["g", "--judge-plan"]).judgePlan).toBe(true);
    expect(() => parseAuditArgs(["g", "--judge-scope", "links"])).toThrow(/unknown scope "links"/);
  });

  it("--judge-plan wins over --judge, so a plan never sends requests", async () => {
    const out = sink();
    const err = sink();
    const p = provider(0.5);
    await runAudit({ rootDir: fixture(), judge: true, judgePlan: true, decisionProvider: p, stdout: out.write, stderr: err.write });
    expect(p.calls).toHaveLength(0);
  });

  it("--judge-plan counts requests and calls nothing", async () => {
    const out = sink();
    const err = sink();
    const p = provider(0.5);
    const res = await runAudit({ rootDir: fixture(), judgePlan: true, decisionProvider: p, stdout: out.write, stderr: err.write });
    expect(res.code).toBe(0);
    expect(p.calls).toHaveLength(0);
    expect(err.lines.join("\n")).toMatch(/judge: \d+ Jev request\(s\) — edges 1, nodes 5, pairs \d+/);
  });

  it("sends one request per object in scope and adds judged warnings", async () => {
    const out = sink();
    const err = sink();
    const p = provider(0.05); // clear "no" everywhere
    const res = await runAudit({
      rootDir: fixture(),
      judge: true,
      judgeScopes: ["edges"],
      decisionProvider: p,
      format: "json",
      stdout: out.write,
      stderr: err.write,
    });
    expect(res.code).toBe(0);
    expect(p.calls).toHaveLength(1); // the one typed link edge
    const kinds = res.warnings.map((w) => w.message.match(/^\[([^\]]+)\]/)?.[1]);
    expect(kinds).toEqual(expect.arrayContaining(["link_mismatch.judged_wrong_kind", "weak_edge_description.judged_no_reason"]));
    expect(err.lines.join("\n")).toContain("judge: 1 request(s) sent, 10 input tokens, 0 failure(s)");
  });

  it("an unsettled model produces no judged findings", async () => {
    const res = await runAudit({
      rootDir: fixture(),
      judge: true,
      decisionProvider: provider(0.5),
      kinds: ["link_mismatch", "duplicate_node", "content_conflict", "missing_link"],
      stdout: () => {},
      stderr: () => {},
    });
    expect(res.warnings).toEqual([]);
  });

  it("reports failed calls and exits 1 instead of reading them as no", async () => {
    const err = sink();
    const res = await runAudit({
      rootDir: fixture(),
      judge: true,
      judgeScopes: ["nodes"],
      decisionProvider: provider(0.5, true),
      stdout: () => {},
      stderr: err.write,
    });
    expect(res.code).toBe(1);
    expect(err.lines.filter((l) => / failed: boom$/.test(l)).length).toBe(5);
  });

  it("errors clearly without an API key", async () => {
    const prev = process.env.TYPESAFE_API_KEY;
    delete process.env.TYPESAFE_API_KEY;
    try {
      const err = sink();
      const res = await runAudit({ rootDir: fixture(), judge: true, stdout: () => {}, stderr: err.write });
      expect(res.code).toBe(1);
      expect(err.lines.join("\n")).toMatch(/--judge: .*TYPESAFE_API_KEY/);
    } finally {
      if (prev !== undefined) process.env.TYPESAFE_API_KEY = prev;
    }
  });

  describe("access boundaries", () => {
    const PUBLIC_ROUTES = "roles:\n  public: { default: true }\npolicies:\n  public: { paths: ['/routes/**'], access_level: content, operations: [read] }\n";

    /** The fixture without its link, so North Route and Teal Crew are a missing-link pair. */
    async function run(config: string | null, opts: { judgePlan?: boolean; judgeScopes?: ("edges" | "nodes" | "pairs")[] } = {}) {
      const dir = fixture();
      const north = path.join(dir, "routes/north.md");
      fs.writeFileSync(north, fs.readFileSync(north, "utf8").replace(/links:[\s\S]*?---/, "---"));
      if (config !== null) write(dir, "_access/config.yaml", config);
      const err = sink();
      const p: DecisionProvider = {
        model: "mock",
        async decide(req) {
          const answers: DecisionResponse["answers"] = {};
          const state = req.state as { a: { path: string }; b: { path: string } };
          // Pages under /routes are the more relevant source of every pair.
          const refers = (side: "a" | "b") => (state[side].path.startsWith("/routes") ? 0.95 : 0.9);
          for (const id of Object.keys(req.questions)) {
            const side = /^([ab])_refers_to_/.exec(id)?.[1] as "a" | "b" | undefined;
            answers[id] = { type: "noul", probability: side ? refers(side) : 0.5 };
          }
          return { answers, latencyMs: 0 };
        },
      };
      const res = await runAudit({
        rootDir: dir, judge: true, judgeScopes: ["pairs"], kinds: ["missing_link"], decisionProvider: p,
        stdout: () => {}, stderr: err.write, ...opts,
      });
      return { res, err: err.lines.join("\n") };
    }

    it("suggests across the sections when there is no config, and says nothing about access", async () => {
      const { res, err } = await run(null);
      expect(res.warnings.some((w) => w.path.startsWith("/routes") && w.message.includes("→ /crews"))).toBe(true);
      expect(err).not.toMatch(/access/);
    });

    it("never suggests a link from a public page to a hidden one, and reports how many it held back", async () => {
      const { res, err } = await run(PUBLIC_ROUTES);
      expect(res.code).toBe(0);
      expect(res.warnings.filter((w) => w.path.startsWith("/routes") && w.message.includes("→ /crews"))).toEqual([]);
      expect(err).toMatch(/judge: held back [1-9]\d* missing link\(s\)/);
    });

    it.each([["bad YAML", "roles: [\n"], ["wrong shape", "hello\n"]])("%s: suggests no links, says why, and exits 1", async (_l, text) => {
      const { res, err } = await run(text);
      expect(res.warnings).toEqual([]);
      expect(res.code).toBe(1);
      expect(err).toMatch(/_access\/config\.yaml/);
      expect(err).toMatch(/no missing links are suggested/);
    });

    it("--judge-plan reports a broken config too", async () => {
      const { res, err } = await run("hello\n", { judgePlan: true });
      expect(res.code).toBe(1);
      expect(err).toMatch(/no missing links are suggested/);
    });

    it("a broken config does not matter when no pairs are judged", async () => {
      const { res, err } = await run("hello\n", { judgeScopes: ["nodes"] });
      expect(res.code).toBe(0);
      expect(err).not.toMatch(/_access/);
    });
  });
});
