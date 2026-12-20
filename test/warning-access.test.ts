/**
 * A reader gets a warning only if they may read everything it says. Its
 * message can name another page, quote a rule from a DESIGN page, or count
 * links the reader cannot see, so the page it is on is not enough.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AccessPolicy } from "../src/access/policy.js";
import type { AccessConfig, AccessLevel, Actor, Policy } from "../src/access/types.js";
import { shapeWarnings } from "../src/access/warnings.js";
import { publish, stripPrivateNodes } from "../src/cli-publish.js";
import { runAuditPass } from "../src/compiler/audit-pass.js";
import { compile } from "../src/compiler/compiler.js";
import type { SpandrelNode, ValidationWarning } from "../src/compiler/types.js";
import { createRestRouter } from "../src/rest/router.js";
import { createMcpServer } from "../src/server/mcp.js";
import type { GraphStore } from "../src/storage/graph-store.js";
import { InMemoryGraphStore } from "../src/storage/in-memory-graph-store.js";
import { everyWarning, messageOnly, page, withBakery, withGraph } from "./finding-fixtures.js";

const actor = { tier: "anonymous" } as const;
const only = (paths: string[], more: Partial<Policy> = {}): AccessConfig => ({
  roles: { public: { default: true } },
  policies: { public: { paths, access_level: "content", operations: ["read", "write"], ...more } },
});
const seen = (store: GraphStore, config: AccessConfig | null, warnings: ValidationWarning[]) =>
  shapeWarnings({ store, policy: new AccessPolicy(config), actor }, warnings);
const kind = (w: ValidationWarning) => (w.subkind ? `${w.type}.${w.subkind}` : w.type);
const kinds = (warnings: ValidationWarning[]) => [...new Set(warnings.map(kind))].sort();

/** Every warning there is, with the pages of the bakery behind it. */
let store: InMemoryGraphStore;
let every: ValidationWarning[];
beforeAll(async () => {
  every = await everyWarning();
  store = new InMemoryGraphStore();
  await withBakery(async (bakery) => {
    // Compiled twice in one process, a page with broken YAML gets in; it must not.
    const unread = new Set(every.filter((w) => w.type === "invalid_frontmatter" && !w.subkind).map((w) => w.path));
    for (const n of await bakery.getAllNodes()) if (!unread.has(n.path)) await store.setNode(n);
    await store.replaceEdges(await bakery.getEdges());
  });
});

/** What is left when the reader sees only the pages `visible` picks for each warning. */
async function left(forms: ValidationWarning[], visible: (w: ValidationWarning, all: string[]) => string[]) {
  const all = [...(await store.getAllNodes()).map((n) => n.path), "/gone", "/recipes/"];
  const out: ValidationWarning[] = [];
  for (const w of forms) out.push(...(await seen(store, only(visible(w, all)), [w])));
  return out;
}

/**
 * These speak only of their own page, so a reader of that page gets them.
 * (The `invalid_graph_schema` here is on the DESIGN page itself.)
 */
const OWN_PAGE = [
  "companion_file_lowercase", "compile_timeout", "content_conflict.judged_frontmatter", "file_too_large",
  "invalid_frontmatter", "invalid_frontmatter.ignored_fields", "invalid_frontmatter.outside_link", "invalid_graph_schema", "missing_description", "missing_index", "missing_name", "overlong_body",
  "staleness.absolute", "stub_marker.author_todo", "stub_marker.framework_scaffold",
  "stub_marker.template_placeholder", "thin_body", "weak_description.judged_body_mismatch",
  "weak_description.judged_no_claim", "weak_description.judged_no_purpose", "weak_description.judged_topic_label",
  "weak_description.tautology", "weak_description.thin", "weak_description.topic_opening",
  "weak_description.vague_qualifiers",
];

describe.each([["with fields", (w: ValidationWarning) => w], ["stored before the fields", messageOnly]])("a warning %s", (_, form) => {
  const stored = () => every.map(form);

  it("is unchanged for whoever may see everything", async () => {
    expect(await seen(store, null, stored())).toEqual(stored());
    expect(await seen(store, only(["/**"]), stored())).toEqual(stored());
    // Also when that takes a list of every page.
    expect(await left(stored(), (w, all) => [...all, w.path])).toEqual(stored());
  });

  it("is left out when its own page is hidden", async () => {
    expect(await left(stored(), (w, all) => all.filter((p) => p !== w.path))).toEqual([]);
  });

  it("is left out when only its own page is visible, unless it speaks of nothing else", async () => {
    const shown = (await left(every, (w) => [w.path])).map(kind);
    expect([...new Set(shown)].sort()).toEqual(OWN_PAGE);
    expect((await left(stored(), (w) => [w.path])).length).toBe(shown.length);
  });

  it("needs its page's content, not only its name or description", async () => {
    for (const access_level of ["exists", "description"] as const) {
      expect(await seen(store, only(["/**"], { access_level }), stored())).toEqual([]);
    }
  });

  it("is left out when it names a hidden page", async () => {
    const naming = every.filter((w) => w.relatedPath?.startsWith("/"));
    expect(naming.length).toBeGreaterThan(15);
    for (const w of naming) {
      const config = only((await store.getAllNodes()).map((n) => n.path).filter((p) => p !== w.relatedPath));
      expect(await seen(store, config, [form(w)]), w.message).toEqual([]);
    }
  });

  it("is left out when it names the neighbour it is confused with and that one is hidden", async () => {
    const named = stored().filter((w) => w.message.includes("Confusable with"));
    expect(named).toHaveLength(1);
    expect(await left(named, (_w, all) => all.filter((p) => p !== "/shops/mill"))).toEqual([]);
  });

  it("is left out when it quotes a rule from a hidden DESIGN page", async () => {
    const rules = ["missing_required_field", "field_enum_violation", "schema_violation", "missing_required_link", "disallowed_link_type", "link_target_mismatch", "missing_required_subcollection", "naming_violation"];
    const quoting = stored().filter((w) => rules.includes(w.type));
    expect(kinds(quoting)).toEqual([...rules].sort());
    expect(await left(quoting, (_w, all) => all.filter((p) => p !== "/rules/DESIGN"))).toEqual([]);
  });

  it("is left out when it counts, or rules out, what the reader cannot see", async () => {
    // One hidden page anywhere is enough: were the warning shown only while its
    // count is complete, a missing one would give the hidden link away.
    const whole = ["missing_required_link", "missing_required_subcollection", "orphan_node", "staleness.differential", "staleness.graph_age", "staleness.high_fanin", "staleness.linked_newer", "underused_link_type", "weak_description.judged_contents_list", "weak_description.toc_overlap"];
    const counting = every.filter((w) => whole.includes(kind(w)));
    expect(kinds(counting)).toEqual(whole);
    const unrelated = (w: ValidationWarning) => (w.path === "/recipes" ? "/loose/one" : "/recipes");
    expect(await left(counting.map(form), (w, all) => all.filter((p) => p !== unrelated(w)))).toEqual([]);
  });
});

describe("a warning that does not say which page it is about", () => {
  const W = { path: "/shops/harbor", type: "broken_link" as const };
  const some = only(["/", "/shops", "/shops/**"]);

  it("is left out, whatever its fields say", async () => {
    expect(await seen(store, some, [{ ...W, message: "Something else" }, { ...W, message: "Something else", relatedPath: "/shops/mill" }])).toEqual([]);
    const said = "Node /shops/harbor links to /rules/secret which does not exist";
    expect(await seen(store, some, [{ ...W, message: said, relatedPath: "/shops/mill" }])).toEqual([]);
  });

  it("is left out when its type is not one of Spandrel's", async () => {
    const foreign = { path: "/shops/harbor", type: "from_a_plugin", message: "Compare /rules" } as unknown as ValidationWarning;
    expect(await seen(store, some, [foreign])).toEqual([]);
    expect(await seen(store, null, [foreign])).toEqual([foreign]);
  });

  it("is checked against the page's links when it names a link type or description", async () => {
    const warnings = every.filter((w) => w.path === "/rules/Bad Stem" && ["unknown_link_type", "disallowed_link_type"].includes(w.type)).map(messageOnly);
    expect(warnings).toHaveLength(2);
    const rules = ["/rules", "/rules/**"];
    expect(await seen(store, only([...rules, "/shops"]), warnings)).toEqual(warnings);
    expect(await seen(store, only([...rules, "/shops/mill"]), warnings)).toEqual([]);
  });

  it("is left out when the link it spoke of is gone", async () => {
    const old = every.filter((w) => w.subkind === "tautologous").map(messageOnly);
    expect(await seen(store, some, old)).toEqual(old);
    expect(await seen(store, some, [{ ...old[0], message: old[0].message.replace('"uses"', '"depends"') }])).toEqual([]);
  });
});

describe("a page the graph does not hold", () => {
  // Its file could not be read, so nobody knows whether a deny rule covers it.
  const deny = { where: { status: ["private"] } };
  const garbled = () => every.filter((w) => w.type === "invalid_frontmatter" && !w.subkind);

  it("is treated as denied by a role with a deny rule", async () => {
    expect(garbled()).toHaveLength(1);
    expect(await seen(store, only(["/**"], { deny }), garbled())).toEqual([]);
    expect(await seen(store, only(["/notes/**"]), garbled())).toEqual(garbled());
    const broken = every.filter((w) => w.type === "broken_link");
    expect(await seen(store, only(["/**"], { deny }), broken)).toEqual([]);
  });
});

// --- A host with its own rules ----------------------------------------------

/** Limits by who asks. Like a host that keeps its rules outside `_access/config.yaml`. */
class ByCaller extends AccessPolicy {
  constructor(private readonly limits: Record<string, { level: AccessLevel; under?: string }>, config: AccessConfig | null = null) {
    super(config);
  }
  override resolveLevel(who: Actor, path: string, metadata: Record<string, unknown> = {}): AccessLevel {
    const limit = this.limits[who.id ?? ""];
    if (!limit) return super.resolveLevel(who, path, metadata);
    return !limit.under || path === limit.under || path.startsWith(`${limit.under}/`) ? limit.level : "none";
  }
}
/** Limits by a field of the page. Reads it without asking whether there is metadata, as it always could. */
class ByField extends AccessPolicy {
  override resolveLevel(who: Actor, path: string, metadata: Record<string, unknown> = {}): AccessLevel {
    if (who.id === "owner") return super.resolveLevel(who, path, metadata);
    return metadata.staff === true ? "none" : super.resolveLevel(who, path, metadata);
  }
}
const caller = (id: string): Actor => ({ tier: "identified", id });

describe.each([["no config", null], ["a config that shows everything", only(["/**"])]])("a policy with its own resolveLevel and %s", (_, config) => {
  const ask = (policy: AccessPolicy, who: Actor, warnings: ValidationWarning[]) => shapeWarnings({ store, policy, actor: who }, warnings);

  it("limits by caller", async () => {
    const policy = new ByCaller({ none: { level: "none" }, brief: { level: "description" }, shops: { level: "content", under: "/shops" } }, config);
    expect(await ask(policy, caller("none"), every)).toEqual([]);
    expect(await ask(policy, caller("brief"), every)).toEqual([]);
    const shops = await ask(policy, caller("shops"), every);
    expect(shops).toEqual(await seen(store, only(["/shops", "/shops/**"]), every));
    expect(shops.length).toBeGreaterThan(5);
    expect(await ask(policy, caller("anyone else"), every)).toEqual(every);
  });

  it("limits by a field of the page", async () => {
    const policy = new ByField(config);
    const staffOnly = new InMemoryGraphStore();
    for (const n of await store.getAllNodes()) {
      await staffOnly.setNode(n.path === "/shops/mill" ? { ...n, frontmatter: { ...n.frontmatter, staff: true } } : n);
    }
    await staffOnly.replaceEdges(await store.getEdges());
    const ctx = { store: staffOnly, policy };
    expect(await shapeWarnings({ ...ctx, actor: caller("owner") }, every)).toEqual(every);
    const shown = await shapeWarnings({ ...ctx, actor: caller("visitor") }, every);
    expect(JSON.stringify(shown)).not.toMatch(/shops\/mill|"Mill"/);
    expect(shown.length).toBeGreaterThan(5);
    // Nobody knows the fields of a page that could not be read.
    expect(shown.filter((w) => ["invalid_frontmatter", "broken_link"].includes(kind(w)))).toEqual([]);
  });
});

it("a policy with its own shapeEdge also decides which links a warning may name", async () => {
  class NoUses extends AccessPolicy {
    override shapeEdge(...args: Parameters<AccessPolicy["shapeEdge"]>) {
      return args[0].linkType === "uses" ? null : super.shapeEdge(...args);
    }
  }
  const links = every.filter((w) => w.type === "weak_edge_description" && w.relatedPath);
  expect(links.map((w) => w.linkType)).toContain("uses");
  const shown = await shapeWarnings({ store, policy: new NoUses(null), actor }, every);
  expect(shown.filter((w) => w.linkType === "uses")).toEqual([]);
  expect(shown.filter((w) => w.linkType === "owned-by").length).toBeGreaterThan(0);
  expect(shown.filter((w) => w.type === "orphan_node")).toEqual([]);
});

// --- Every surface ---------------------------------------------------------

/** Every fact about the hidden pages carries one of these words. */
const SECRET = /quill|zephyr|obsidian|vermilion/i;
const CONFIG = (paths: string) => `roles:
  public: { default: true }
policies:
  public: { paths: [${paths}], access_level: content, operations: [read, write] }
`;
const FILES = {
  "_access/config.yaml": CONFIG("'/', '/open', '/open/harbor', '/open/mill', '/open/stall'"),
  "_links/config.yaml": "min_uses: 3\ntypes:\n  uses: {}\n  vermilion: {}\n",
  "index.md": page("name: Bakery\ndescription: A bakery with two shops"),
  "open/index.md": page("name: Open\ndescription: Harbor, mill, stall and zephyr", "harbor mill stall"),
  "open/DESIGN.md": page("name: Rules\ngraph:\n  naming: { child_path_pattern: '^obsidian' }"),
  "open/harbor.md": page("name: Harbor\ndescription: The harbor shop\nlinks:\n  - to: /quill/ledger\n    type: vermilion\n    description: vermilion\n  - to: /quill/lost\n    type: uses\n    description: Where the old numbers were kept\n  - to: /open/mill\n    type: uses\n    description: uses"),
  "open/mill.md": page("name: Mill\ndescription: Where the flour comes from"),
  "open/stall.md": page("name: Stall\ndescription: The stall in the square"),
  "open/zephyr.md": page("name: Zephyr\ndescription: The zephyr plan"),
  "quill/index.md": page("name: Quill\ndescription: For staff only", "ledger"),
  "quill/ledger.md": page("name: Ledger\ndescription: What every customer owes", "See [the mill](/open/mill)."),
};
async function graph<T>(files: Record<string, string>, use: (store: InMemoryGraphStore, dir: string) => Promise<T>) {
  return withGraph(files, async (dir) => {
    const compiledStore = (await compile(dir)) as InMemoryGraphStore;
    await runAuditPass(compiledStore, "2026-06-01T00:00:00Z", dir);
    return use(compiledStore, dir);
  });
}
const policyOf = (paths: string[]) => new AccessPolicy(only(paths));
const VISITOR = ["/", "/open", "/open/harbor", "/open/mill", "/open/stall"];
/** Says nothing hidden, still says something. */
function expectClean(warnings: ValidationWarning[]) {
  expect(JSON.stringify(warnings)).not.toMatch(SECRET);
  expect(warnings.map((w) => [w.path, kind(w), w.relatedPath])).toContainEqual(["/open/harbor", "weak_edge_description.tautologous", "/open/mill"]);
  expect(warnings.filter((w) => w.type === "orphan_node")).toEqual([]);
}
async function callTool(s: GraphStore, policy: AccessPolicy, name: string, args: Record<string, unknown>, rootDir?: string, who?: Actor) {
  const server = await createMcpServer({ store: s, policy, rootDir, ...(who && { actor: who }) });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1.0.0" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  const result = await client.callTool({ name, arguments: args });
  await client.close();
  return JSON.parse((result.content as { text: string }[])[0].text);
}

describe("hidden pages stay out of the warnings of", () => {
  it("the test graph's author, who does get them", async () => {
    await graph(FILES, async (s) => {
      const all = await s.getWarnings();
      for (const type of ["unlisted_child", "broken_link", "underused_link_type", "naming_violation", "orphan_node"]) {
        expect(all.map((w) => w.type)).toContain(type);
      }
      expect(JSON.stringify(all)).toMatch(SECRET);
    });
  });

  it("a published bundle, its static pages included", async () => {
    // Nothing but a warning may name the hidden pages here: the page texts are public.
    const files = { ...FILES, "open/index.md": page("name: Open\ndescription: The shops", "harbor mill stall"), "open/harbor.md": page("name: Harbor\ndescription: The harbor shop\nlinks:\n  - to: /open/mill\n    type: uses\n    description: uses") };
    await graph(files, async (_s, dir) => {
      const out = path.join(dir, "_out");
      await publish(dir, { out, static: true });
      const written = fs.readdirSync(out, { recursive: true, encoding: "utf8" }).filter((f) => /\.(json|md|html)$/.test(f) || f === ".md");
      expect(written).toContain("graph.json");
      for (const f of written) expect(fs.readFileSync(path.join(out, f), "utf8"), f).not.toMatch(SECRET);
      // Publishing runs the compiler's checks only, not the audit.
      const { warnings } = JSON.parse(fs.readFileSync(path.join(out, "graph.json"), "utf8")) as { warnings: ValidationWarning[] };
      expect(warnings.map((w) => [w.path, w.type, w.relatedPath])).toEqual([["/", "unlisted_child", "/open"]]);
    });
    await graph(FILES, async (s, dir) => {
      expectClean(await (await stripPrivateNodes(s, dir)).getWarnings());
    });
  }, 30_000);

  it("a bundle that publishes everything, which is unchanged", async () => {
    await graph({ ...FILES, "_access/config.yaml": CONFIG("'/**'") }, async (s, dir) => {
      const published = await (await stripPrivateNodes(s, dir)).getWarnings();
      expect(published).toEqual(await s.getWarnings());
    });
  });

  it("the MCP validate tool", async () => {
    await graph(FILES, async (s) => {
      for (const args of [{}, { path: "/open" }]) expectClean(await callTool(s, policyOf(VISITOR), "validate", args));
      expect(await callTool(s, policyOf(["/**"]), "validate", {})).toEqual(await s.getWarnings());
    });
  });

  it("the MCP validate tool, under a policy with its own resolveLevel", async () => {
    await graph(FILES, async (s) => {
      const byCaller = new ByCaller({ none: { level: "none" }, brief: { level: "description" }, open: { level: "content", under: "/open" } });
      const validate = (policy: AccessPolicy, id: string) => callTool(s, policy, "validate", {}, undefined, caller(id));
      expect(await validate(byCaller, "none")).toEqual([]);
      expect(await validate(byCaller, "brief")).toEqual([]);
      const open = (await validate(byCaller, "open")) as ValidationWarning[];
      expect(JSON.stringify(open)).not.toMatch(/quill|vermilion/i);
      expect(open.length).toBeGreaterThan(0);
      expect(await validate(byCaller, "anyone else")).toEqual(await s.getWarnings());

      for (const n of await s.getAllNodes()) if (SECRET.test(n.path)) n.frontmatter.staff = true;
      const byField = new ByField(null);
      expect(await validate(byField, "owner")).toEqual(await s.getWarnings());
      const visitor = (await validate(byField, "visitor")) as ValidationWarning[];
      expect(visitor.map((w) => [w.path, w.relatedPath])).toContainEqual(["/open/harbor", "/open/mill"]);
      expect(JSON.stringify(visitor)).not.toMatch(/quill|zephyr/i);
    });
  });

  it("MCP write results", async () => {
    await graph(FILES, async (s, dir) => {
      const update = await callTool(s, policyOf(VISITOR), "update_thing", { path: "/open", description: "The open shops" }, dir);
      expect(update.success).toBe(true);
      expect(JSON.stringify(update)).not.toMatch(SECRET);
      const full = await callTool(s, policyOf(["/**"]), "update_thing", { path: "/open", description: "All open shops" }, dir);
      expect(full.warnings).toEqual((await s.getWarnings()).filter((w) => w.path.startsWith("/open")));
      expect(JSON.stringify(full.warnings)).toMatch(SECRET);
    });
  });

  it("REST write results", async () => {
    await graph(FILES, async (s, dir) => {
      const put = async (paths: string[], description: string) => {
        const router = createRestRouter({ store: s, policy: policyOf(paths), rootDir: dir });
        const res = await router(new Request("http://localhost/node/open", {
          method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ description }),
        }));
        return (await res!.json()) as { success: boolean; warnings: ValidationWarning[] };
      };
      const visitor = await put(VISITOR, "The open shops");
      expect(visitor.success).toBe(true);
      expect(JSON.stringify(visitor)).not.toMatch(SECRET);
      const full = await put(["/**"], "All open shops");
      expect(full.warnings).toEqual((await s.getWarnings()).filter((w) => w.path.startsWith("/open")));
      expect(JSON.stringify(full.warnings)).toMatch(SECRET);
    });
  });
});

describe("the public API", () => {
  it("exports what a product needs to do the same", async () => {
    const api = await import("../src/index.js");
    expect(api.shapeWarnings).toBe(shapeWarnings);
  });

  it("asks for each page and edge once, however many warnings there are", async () => {
    const asked: string[] = [];
    const counting = new Proxy(store, {
      get: (t, key) => {
        const value = Reflect.get(t, key) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => (asked.push(String(key)), (value as (...a: unknown[]) => unknown).apply(t, args));
      },
    });
    const twice = [...every, ...every];
    await seen(counting, only((await store.getAllNodes()).map((n: SpandrelNode) => n.path)), twice);
    expect(asked.length).toBeLessThanOrEqual(5);
  });
});
