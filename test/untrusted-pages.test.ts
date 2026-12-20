/**
 * Pages written by someone else. Reading one never runs code, and whatever is
 * in it, the rest of the graph still compiles, in reasonable time.
 */
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadAccessConfig, readAccessConfig } from "../src/access/config.js";
import { AccessPolicy } from "../src/access/policy.js";
import { describeFinding, findingType } from "../src/audit/levels.js";
import { validatePlugin } from "../src/cli-validate-plugin.js";
import { runAuditPass } from "../src/compiler/audit-pass.js";
import { compile, recompileNode } from "../src/compiler/compiler.js";
import type { SpandrelNode, ValidationWarning } from "../src/compiler/types.js";
import { linksInText } from "../src/links/inline.js";
import { parsePage, stringifyPage } from "../src/page-file.js";
import { moveThing } from "../src/server/mutations.js";
import { createThing, updateThing } from "../src/server/writer.js";
import { storeToGraph } from "../src/storage/store-to-graph.js";
import { page, withGraph } from "./finding-fixtures.js";

const ROOT = page("name: Bakery\ndescription: A bakery");
const marker = globalThis as { SCRIPT_RAN?: boolean };
/** Harmless: it only leaves a mark that it ran. */
const SCRIPT = "(globalThis.SCRIPT_RAN = true, { name: 'Ran', description: 'Ran' })";
const scripted = (first: string, eol = "\n") => [first, SCRIPT, "---", "Text", ""].join(eol);
afterEach(() => {
  delete marker.SCRIPT_RAN;
});

/** Compile and audit a bakery with these files in it. */
async function graphOf(files: Record<string, string>) {
  return withGraph({ "index.md": ROOT, ...files }, async (dir) => {
    const store = await compile(dir);
    await runAuditPass(store, undefined, dir);
    const all = new Map((await store.getAllNodes()).map((n) => [n.path, n]));
    return { pages: all, edges: await store.getEdges(), warnings: await store.getWarnings() };
  });
}
const one = async (text: string) => {
  const { pages, edges, warnings } = await graphOf({ "page.md": text, "other.md": page("name: Other") });
  expect(pages.has("/other")).toBe(true);
  const own = warnings.filter((w) => w.path === "/page");
  return { page: pages.get("/page"), links: edges.filter((e) => e.from === "/page" && e.type !== "hierarchy"), warnings: own, unread: own.filter((w) => w.type === "invalid_frontmatter" && !w.subkind) };
};
const ignored = (ws: ValidationWarning[]) => ws.filter((w) => w.subkind === "ignored_fields").map((w) => w.message);

const SCRIPT_HEADERS = [
  "---js", "---javascript", "---JS", "---JavaScript", "--- js ", "---\tjs\t", "---\u00a0js", "---\ufeffjs", "\ufeff---js", "\ufeff--- javascript",
];

describe("a header that is a script", () => {
  it.each(SCRIPT_HEADERS)("never runs and leaves the page out: %j", async (first) => {
    for (const eol of ["\n", "\r\n"]) {
      const { page, unread } = await one(scripted(first, eol));
      expect(marker.SCRIPT_RAN).toBeUndefined();
      expect(page).toBeUndefined();
      expect(unread).toHaveLength(1);
      expect(unread[0].message).toMatch(/only YAML and JSON/);
    }
  });

  it("never runs in a folder's page, a companion file, the root page or a page compiled again", async () => {
    await withGraph({ "index.md": scripted("---js"), "shop/index.md": scripted("---js"), "shop/DESIGN.md": scripted("---js"), "a.md": page("name: A") }, async (dir) => {
      const store = await compile(dir);
      expect((await store.getAllNodes()).map((n) => n.path)).toEqual(["/a"]);
      fs.writeFileSync(path.join(dir, "a.md"), scripted("---js"));
      for (let i = 0; i < 2; i++) {
        await recompileNode(store, dir, path.join(dir, "a.md"));
        expect(await store.getNode("/a")).toBeUndefined();
      }
      expect(marker.SCRIPT_RAN).toBeUndefined();
    });
  });

  it("never runs when the page is edited, or when a page it links to moves", async () => {
    await withGraph({ "index.md": ROOT, "a.md": page("name: A\nlinks: [{ to: /b }]"), "b.md": page("name: B") }, async (dir) => {
      const graph = await storeToGraph(await compile(dir));
      const file = path.join(dir, "a.md");
      fs.writeFileSync(file, scripted("---js"));
      expect(() => updateThing(dir, "/a", { name: "New" })).toThrow(/only YAML and JSON/);
      expect(() => moveThing(dir, "/b", "/c", graph)).toThrow(/only YAML and JSON/);
      expect(fs.readFileSync(file, "utf-8")).toBe(scripted("---js"));
      expect(fs.existsSync(path.join(dir, "b.md"))).toBe(true);
      expect(marker.SCRIPT_RAN).toBeUndefined();
    });
  });

  it("never runs from the text of a page that a tool writes", async () => {
    await withGraph({ "index.md": ROOT }, async (dir) => {
      createThing(dir, "/a", { name: "A", description: "A page", content: scripted("---js") });
      updateThing(dir, "/a", { content: scripted("---js") });
      const node = await (await compile(dir)).getNode("/a");
      expect(node).toMatchObject({ name: "A", content: scripted("---js").trim() });
      expect(marker.SCRIPT_RAN).toBeUndefined();
    });
  });

  it("never runs in a skill that validate-plugin checks", async () => {
    const files = { ".claude-plugin/plugin.json": JSON.stringify({ name: "bakery", version: "1.0.0", description: "A bakery" }), "skills/bake/SKILL.md": scripted("---js"), "skills/mix/SKILL.md": "---\n~\n---\n" };
    await withGraph(files, async (dir) => {
      expect((await validatePlugin(dir)).map((i) => i.rule)).toContain("SKILL.md/invalid-frontmatter");
      expect(marker.SCRIPT_RAN).toBeUndefined();
    });
  });
});

describe("header kinds", () => {
  it.each(["---", "---yaml", "---yml", "---YAML", "--- yaml ", "---   ", "\ufeff---", "\ufeff---yaml"])("reads YAML: %j", (first) => {
    for (const eol of ["\n", "\r\n"]) {
      expect(parsePage([first, "name: A", "---", "Text", ""].join(eol))).toEqual({ data: { name: "A" }, content: `Text${eol}` });
    }
  });

  it.each(["---json", "--- json", "---JSON"])("reads JSON: %j", (first) => {
    expect(parsePage(`${first}\n{"name": "A"}\n---\nText`)).toEqual({ data: { name: "A" }, content: "Text" });
  });

  it.each(["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty", "coffee", "toml", "yaml js", "yaml\rjs", "js\r", "json5", "parse", "# note"])("refuses any other: %j", (kind) => {
    expect(() => parsePage(`---${kind}\nname: A\n---\nText`)).toThrow(/only YAML and JSON/);
  });

  it("refuses a file whose lines end in a lone carriage return", () => {
    for (const text of ["---\rstatus: private\r---\rText", "---js\rx\r---\rText", "---\rstatus: private\r---\rText\n"]) expect(() => parsePage(text)).toThrow();
  });

  it("refuses a header that is no list of names and values, which rules on fields could not hide", () => {
    for (const header of ["status:private", "- status: private", "42", "true"]) expect(() => parsePage(`---\n${header}\n---\nText`)).toThrow(/names and values/);
    expect(() => parsePage('---json\n["private"]\n---\nText')).toThrow(/names and values/);
  });

  it("takes an empty header as no fields", () => {
    for (const header of ["", "\n", "# note\n", "#\n", "~\n", "null\n"]) expect(parsePage(`---\n${header}---\nText`)).toEqual({ data: {}, content: "Text" });
  });

  it("is refused again each time, also after another reader cached the page", () => {
    const text = scripted("---js");
    matter.cache[text] = { data: {}, content: text } as never;
    try {
      for (let i = 0; i < 3; i++) expect(() => parsePage(text)).toThrow();
    } finally {
      delete matter.cache[text];
    }
  });
});

describe("YAML tags", () => {
  const TAGS = ['!!js/function "function () { globalThis.SCRIPT_RAN = true }"', "!!js/regexp /a/", "!!js/undefined ''", '!<tag:yaml.org,2002:js/function> "function () {}"'];

  it.each(TAGS)("make no function in a page: %s", async (tag) => {
    const { page, unread } = await one(`---\nname: A\nrun: ${tag}\n---\nText`);
    expect([page, unread.length, marker.SCRIPT_RAN]).toEqual([undefined, 1, undefined]);
  });

  it.each(TAGS)("make no function in a config: %s", async (tag) => {
    await withGraph({ "_access/config.yaml": `roles: ${tag}\npolicies: {}`, "_links/config.yaml": `types: ${tag}`, "index.md": ROOT }, async (dir) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect(readAccessConfig(dir).problem).toMatch(/not valid YAML/);
        expect(() => loadAccessConfig(dir)).toThrow();
        expect((await (await compile(dir)).getLinkTypes()).size).toBe(0);
      } finally {
        error.mockRestore();
      }
    });
  });

  it("make no function under another handle", () => {
    expect(() => parsePage('---\n%TAG ! tag:yaml.org,2002:js/\n---\nrun: !function "function () {}"\n---\n')).toThrow();
    expect(() => parsePage('---\nrun: !!js/function "function () {}"\n---\n')).toThrow();
  });
});

/** Normal files: what they give, and what is written back, is what gray-matter gave. */
describe("normal files", () => {
  const docs = fs.readdirSync(path.join(import.meta.dirname, "../docs"), { recursive: true, encoding: "utf-8" }).filter((f) => f.endsWith(".md"));
  const FILES: [string, string][] = [
    ...docs.map((f): [string, string] => [f, fs.readFileSync(path.join(import.meta.dirname, "../docs", f), "utf-8")]),
    ["no header", "# Title\n\nText\n"],
    ["empty", ""],
    ["text only", "Text"],
    ["four dashes", "----\nname: A\n---\nText"],
    ["never closed", "---\nname: A\n"],
    ["only a dash line", "---"],
    ["closing line with more on it", "---\nname: A\n---- more\nText"],
    ["comments", "---\n# note\nname: A # note\n---\n\n\nText\n\n"],
    ["CRLF", "---\r\nname: A\r\ntext: |\r\n  one\r\n  two\r\n---\r\n\r\nText\r\n"],
    ["byte order mark", "\ufeff---\nname: A\n---\nText"],
    ["byte order mark, no header", "\ufeffText"],
    ["yaml", "---yaml\nname: A\n---\nText"],
    ["json", '---json\n{ "name": "A", "n": [1, { "a": null }] }\n---\nText'],
    ["old YAML values", "---\ndate: 2026-05-01\ntime: 2026-05-01T10:00:00Z\nyes: yes\non: true\noct: 010\nmin: 1:30\nnum: 1.0\nnone: ~\n---\nText"],
    ["aliases", "---\nbase: &b { a: 1 }\nuse: *b\nmore: { <<: *b, c: 2 }\n---\nText"],
    ["quotes and long lines", `---\nname: "It's: here"\ndescription: >\n  ${"long words ".repeat(30)}\nlinks:\n  - to: /a\n    type: uses\n---\nText`],
  ];

  it.each(FILES)("are read as before: %s", (_, text) => {
    const { data, content } = matter(text, {});
    expect(parsePage(text)).toEqual({ data, content });
  });

  it.each(FILES)("are written as before, byte for byte: %s", (_, text) => {
    const { data, content } = matter(text, {});
    const body = content.startsWith("\n") ? content : "\n" + content;
    expect(stringifyPage(content, data)).toBe(matter.stringify(body, data));
  });
});

describe("links that name no page", () => {
  const LINKS: [string, string][] = [
    ["a number", "{ to: 5 }"], ["nothing", "{ to: }"], ["empty text", "{ to: '' }"], ["spaces", "{ to: '  ' }"], ["a list", "{ to: [/other] }"],
    ["a mapping", "{ to: { a: /other } }"], ["a date", "{ to: 2026-05-01 }"], ["true", "{ to: true }"], ["no `to`", "{ type: uses }"], ["only an address", "/other"], ["null", "null"],
  ];

  it.each(LINKS)("are left out and reported on the page: %s", async (_, link) => {
    const { page, links, warnings } = await one(`---\nname: A\nlinks:\n  - { to: /other, type: uses, description: Kept as it is }\n  - ${link}\n---\nText`);
    expect(page?.name).toBe("A");
    expect(links.map((l) => l.to)).toEqual(["/other"]);
    expect(ignored(warnings)).toEqual([expect.stringContaining("link 2")]);
  });

  it("also when `links` is not a list", async () => {
    for (const links of ["/other", "{ to: /other }", "5"]) expect(ignored((await one(`---\nname: A\nlinks: ${links}\n---\nText`)).warnings)).toHaveLength(1);
    for (const links of ["", "[]"]) expect(ignored((await one(`---\nname: A\nlinks: ${links}\n---\nText`)).warnings)).toEqual([]);
  });

  it("are one finding for the page, which names no other page and reads the same once stored", async () => {
    const { warnings } = await one("---\nname: A\nauthor: [/secret]\nlinks: [{ to: [/secret] }, { to: 5 }]\n---\nText");
    const [w, ...rest] = warnings.filter((x) => x.subkind === "ignored_fields");
    expect(rest).toEqual([]);
    expect(JSON.stringify(w)).not.toContain("secret");
    expect(findingType(w)).toBe("structure");
    expect(describeFinding(w)).toEqual({ title: "Some fields are left out", detail: "Not used, because the value is of the wrong kind: `author`, link 1, link 2." });
    expect(describeFinding({ path: w.path, type: w.type, message: w.message })).toEqual(describeFinding(w));
  });

  it("do not stop the graph when one page is compiled again", async () => {
    await withGraph({ "index.md": ROOT, "a.md": page("name: A") }, async (dir) => {
      const store = await compile(dir);
      fs.writeFileSync(path.join(dir, "a.md"), page("name: A\nlinks: [{ to: 5 }]"));
      await recompileNode(store, dir, path.join(dir, "a.md"));
      expect(ignored(await store.getWarnings())).toHaveLength(1);
    });
  });
});

describe("other values of the wrong kind", () => {
  it("numbers, dates and true are read as text", async () => {
    const { page: p, links, warnings } = await one("---\nname: 2026\ndescription: 2026-05-01\nauthor: 7\nlinks: [{ to: /other, type: 5, description: true }]\n---\nText");
    expect(p).toMatchObject({ name: "2026", description: "2026-05-01", author: "7" });
    expect(links).toEqual([
      { from: "/page", to: "/other", type: "link", linkType: "5", description: "true" },
      { from: "/page", to: "7", type: "authored_by" },
    ]);
    expect(ignored(warnings)).toEqual([]);
  });

  const VALUES = ["[]", "[1, [2]]", "{}", "{ a: { b: 1 } }", "{ toString: 1, valueOf: 2 }", "{ __proto__: { a: 1 } }", "!!binary aGk=", "!!set { a }", "~", ".nan", ".inf", "-0", "false", "''", "2026-13-45", "9999-12-31"];
  const FIELDS = ["name", "description", "author", "tags", "links", "kind", "navigable", "type", "created", "updated", "schemaType", "schema", "graph", "parent", "path", "children", "constructor", "toString"];

  it.each(FIELDS)("never stop the graph, whatever is in `%s`", async (field) => {
    const files: Record<string, string> = {};
    VALUES.forEach((v, i) => {
      files[`p${i}.md`] = page(`${field}: ${v}`);
      files[`f${i}/index.md`] = page(`name: F\nx: 1${field === "name" ? "" : `\n${field}: ${v}`}`);
      files[`f${i}/DESIGN.md`] = page(`${field}: ${v}`);
      files[`f${i}/m.md`] = page(`name: M\nlinks: [{ to: /p${i}, type: ${v}, description: ${v} }]`);
    });
    const { pages, edges, warnings } = await graphOf(files);
    expect(pages.size).toBe(1 + VALUES.length * 4);
    for (const p of pages.values()) {
      expect([typeof p.name, typeof p.description, p.author === null || typeof p.author === "string", p.kind ?? "node"]).toEqual(["string", "string", true, p.path.endsWith("DESIGN") ? "document" : "node"]);
      JSON.stringify(p);
    }
    for (const e of edges) for (const v of [e.to, e.linkType ?? "", e.description ?? ""]) expect(typeof v).toBe("string");
    for (const w of warnings) expect(typeof w.message).toBe("string");
  });

  it("a member's odd value does not stop the checks of its collection", async () => {
    const schema = page("schema: { properties: { size: { enum: [small] } } }");
    const { warnings } = await graphOf({ "c/index.md": page("name: C"), "c/DESIGN.md": schema, "c/a.md": page("name: A\nsize: { toString: 1 }"), "c/b.md": page("name: B\nsize: big") });
    expect(warnings.filter((w) => w.type === "field_enum_violation").map((w) => w.path).sort()).toEqual(["/c/a", "/c/b"]);
  });

  it.each(["{ $async: true, required: [zzz] }", "{ type: 5 }", "{ $ref: 'http://example.test/x' }", "{ $schema: nope }", "{ properties: { name: { pattern: '(' } } }"])("a schema that cannot be used is reported: %s", async (schema) => {
    const { warnings } = await graphOf({ "c/index.md": page("name: C"), "c/DESIGN.md": page(`schema: ${schema}`), "c/a.md": page("name: A") });
    await new Promise((r) => setImmediate(r));
    expect(warnings.filter((w) => w.type === "invalid_graph_schema").map((w) => w.path)).toEqual(["/c/a"]);
  });

  it("a file that cannot be opened leaves out only that page", async () => {
    await withGraph({ "index.md": ROOT, "a.md": page("name: A") }, async (dir) => {
      fs.mkdirSync(path.join(dir, "b/index.md"), { recursive: true });
      const store = await compile(dir);
      expect(await store.getNode("/a")).toBeDefined();
      expect(await store.getNode("/b")).toBeUndefined();
      expect((await store.getWarnings()).filter((w) => w.path === "/b").map((w) => w.type)).toContain("invalid_frontmatter");
    });
  });

  it("a config that refers to itself stops nothing and opens nothing", async () => {
    await withGraph({ "index.md": ROOT, "_links/config.yaml": "min_uses: &a [*a]", "_access/config.yaml": "roles: &r { public: *r }\npolicies: &p { public: *p }" }, async (dir) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await compile(dir);
        expect(readAccessConfig(dir)).toEqual({ config: null, problem: expect.stringContaining("refers to itself") });
      } finally {
        error.mockRestore();
      }
    });
  });
});

describe("rules on fields", () => {
  const policy = (denied: unknown) =>
    new AccessPolicy({ roles: { public: { default: true } }, policies: { public: { paths: ["/**"], access_level: "content", operations: [], deny: { where: { status: denied as string[] } } } } });
  const level = async (status: string, denied: unknown = ["private"]) => {
    const { page: p } = await one(`---\nname: A\nstatus: ${status}\n---\nText`);
    return policy(denied).resolveLevel({ tier: "anonymous" }, "/page", (p as SpandrelNode).frontmatter);
  };

  it.each(["{ is: private }", "{ private: true }", "{}", "[[private]]", "[open, { is: private }]", "{ toString: 1 }", "!!binary aGk=", "!!set { private }"])("hide a page whose value cannot be compared: %s", async (value) => {
    expect(await level(value)).toBe("none");
  });

  it("compare dates and numbers as they are written", async () => {
    for (const denied of ["2026-05-01", new Date("2026-05-01")]) {
      expect(await level("2026-05-01", [denied])).toBe("none");
      expect(await level("'2026-05-01'", [denied])).toBe("none");
      expect(await level("2026-05-02", [denied])).toBe("content");
    }
    expect(await level("1.0", ["1.0"])).toBe("none");
    expect(await level("2", ["1.0"])).toBe("content");
  });

  it("still show a page with another value, or none", async () => {
    for (const value of ["open", "[open, new]", "5", "true", "[]"]) expect(await level(value)).toBe("content");
    expect(policy(["private"]).resolveLevel({ tier: "anonymous" }, "/page", {})).toBe("content");
  });
});

describe("links in the text", () => {
  const old = (text: string) => [...text.matchAll(/\[([^\]]*)\]\(([^)]+)\)/g)].map(([, label, href]) => ({ label, href }));

  it("are found as before", () => {
    const parts = ["[", "]", "(", ")", "a", "/b", "\n", "](", "[]", "()"];
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 5000; i++) {
      const text = Array.from({ length: next(16) }, () => parts[next(parts.length)]).join("");
      expect([...linksInText(text)], text).toEqual(old(text));
    }
  });
});

describe("a page made to take forever", () => {
  const N = 200_000;
  const bomb = ["a0: &a0 [x, x, x, x, x, x, x, x, x, x]", ...Array.from({ length: 12 }, (_, i) => `a${i + 1}: &a${i + 1} [${Array(10).fill(`*a${i}`).join(", ")}]`)].join("\n");

  it.each([
    ["aliases of aliases", bomb],
    ["a value that holds itself", "a: &a [*a]"],
    ["a mapping that holds itself", "a: &a { b: *a }"],
    ["long text repeated by alias", `a: &a ${"x".repeat(50_000)}\nb: [${Array(5000).fill("*a").join(", ")}]`],
    ["very deep lists", `a: ${"[".repeat(400)}${"]".repeat(400)}`],
    ["lists too deep to read", `a: ${"[".repeat(N)}`],
  ])("is left out: %s", async (_, header) => {
    const { page, unread } = await one(`---\nname: A\n${header}\n---\nText`);
    expect([page, unread.length]).toEqual([undefined, 1]);
  });

  it("is left out when its header takes too long to read", async () => {
    const keys = Array.from({ length: 30_000 }, (_, i) => `k${i}: 1`).join(", ");
    const { page, unread } = await one(`---\nname: A\na: &a { ${keys} }\nb: { <<: [${Array(60_000).fill("*a").join(", ")}] }\n---\nText`);
    expect([page, unread.length]).toEqual([undefined, 1]);
  }, 20_000);

  it.each([
    ["blank lines in the header", `---\nname: A\n${"\n".repeat(N)}---\nText`],
    ["open brackets", `---\nname: A\n---\n${"[".repeat(N)}`],
    ["links that never close", `---\nname: A\n---\n${"[a](".repeat(N)}`],
    ["empty links", `---\nname: A\n---\n${"[a](/".repeat(N)} `],
    ["code marks", `---\nname: A\n---\n${"```` ~~~ ` ".repeat(N / 4)}`],
    ["spaces", `---\nname: A\n---\n${" ".repeat(N)}x${"\n \t".repeat(N)}`],
    ["comment marks", `---\nname: A\n---\n${"<!-- ".repeat(N / 4)}`],
    ["a long description", `---\nname: A\ndescription: "${"a, and the — ".repeat(N / 10)}"\n---\nText`],
    ["a description of spaces", `---\nname: A\ndescription: "a${" ".repeat(N)}b"\n---\nText`],
  ])("is read quickly: %s", async (_, text) => {
    const start = performance.now();
    expect((await one(text)).page?.name).toBe("A");
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it.each([
    ["schema", "schema: { properties: { name: { pattern: '^(a+)+$' } } }"],
    ["naming", "graph: { naming: { child_path_pattern: '^(a+)+$' } }"],
  ])("is cut off when it is a DESIGN.md with a pattern without end: %s", async (_, rule) => {
    const long = `${"a".repeat(40)}1`;
    const { pages, warnings } = await graphOf({ "c/index.md": page("name: C"), "c/DESIGN.md": page(rule), [`c/${long}.md`]: page(`name: ${long}`), "c/b.md": page("name: B"), [`c/x${long}.md`]: page(`name: ${long}`) });
    expect(pages.size).toBe(6);
    expect(warnings.filter((w) => w.type === "invalid_graph_schema")).toEqual([{ path: "/c/DESIGN", type: "invalid_graph_schema", message: expect.stringMatching(/took too long/) }]);
  }, 20_000);

  it("leaves a large normal page alone", async () => {
    const links = Array.from({ length: 5000 }, (_, i) => `  - { to: /other, type: uses, description: Reason number ${i} }`).join("\n");
    const { page: p, links: found } = await one(`---\nname: A\nshared: &s { a: 1 }\nuses: [${Array(1000).fill("*s").join(", ")}]\nlinks:\n${links}\n---\nText`);
    expect([p?.name, found.length]).toEqual(["A", 5000]);
  });
});
