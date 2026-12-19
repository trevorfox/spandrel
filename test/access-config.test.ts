/**
 * An access config that exists but cannot be used must never mean that
 * everyone may see everything. Mistakes that would show more than was meant
 * are errors; the others are warnings. Configs that work stay quiet.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadAccessConfig, readAccessConfig, unusedRules } from "../src/access/config.js";
import { AccessPolicy } from "../src/access/policy.js";
import type { AccessConfig } from "../src/access/types.js";
import { publish, stripPrivateNodes } from "../src/cli-publish.js";
import { compile } from "../src/compiler/compiler.js";
import * as api from "../src/index.js";
import { page, withGraph } from "./finding-fixtures.js";

const PAGES = {
  "index.md": page("name: Bakery\ndescription: A bakery", "open staff"),
  "open.md": page("name: Open\ndescription: What visitors may read"),
  "staff.md": page("name: Staff\ndescription: The quill plan\nstatus: private\nstaff: true"),
};
const READ = "paths: ['/', /open], access_level: content, operations: [read]";
const PUBLIC = `roles:\n  public: { default: true }\npolicies:\n  public: { ${READ} }\n`;
/** A policy for visitors with this after the usual keys. */
const withRule = (more: string) => `roles:\n  public: { default: true }\npolicies:\n  public: { paths: ['/**'], access_level: content, operations: [read], ${more} }\n`;
const withRoles = (roles: string) => `roles:\n${roles}\npolicies:\n  public: { ${READ} }\n  staff: { paths: ['/**'], access_level: content, operations: [read, write] }\n`;

const read = (text: string) =>
  withGraph({ "_access/config.yaml": text }, async (dir) => readAccessConfig(dir));

describe("a mistake that would show more than was meant is an error", () => {
  it.each<[string, string, RegExp]>([
    ["an empty file", "", /it is empty/],
    ["only comments", "# roles:\n#   public: {}\n", /it is empty/],
    ["not a mapping", "hello\n", /`roles` and `policies`/],
    ["broken YAML", "roles: [\n", /not valid YAML.*line \d/],
    ["`policy` for `policies`", PUBLIC.replace("policies:", "policy:"), /`policies` is missing.*`policy`.*did you mean `policies`/],
    ["`role` for `roles`", PUBLIC.replace("roles:", "role:"), /`roles` is missing.*`role`.*did you mean `roles`/],
    ["no policies", "roles:\n  public: { default: true }\n", /`policies` is missing/],
    ["no roles", `policies:\n  public: { ${READ} }\n`, /`roles` is missing/],
    ["policies as a list", `roles: {}\npolicies:\n  - { role: public, ${READ} }\n`, /`policies` must be/],
    ["a misspelled deny", withRule("denny: { where: { status: [private] } }"), /policy "public".*`denny`.*did you mean `deny`/],
    ["another word for deny", withRule("exclude: [/staff]"), /policy "public".*`exclude`.*hides nothing.*`deny:/],
    ["deny beside the policies", `${PUBLIC}deny: { where: { status: [private] } }\n`, /`deny`.*hides nothing/],
    ["deny with nothing in it", withRule("deny: "), /policy "public".*`deny` is empty/],
    ["deny without where", withRule("deny: { status: [private] }"), /policy "public".*`deny`.*`where`/],
    ["deny as a list", withRule("deny: [/staff]"), /policy "public".*`deny`.*`where`/],
    ["a misspelled where", withRule("deny: { were: { status: [private] } }"), /`were`.*did you mean `where`/],
    ["more in deny than where", withRule("deny: { where: { status: [private] }, paths: [/staff] }"), /`deny`.*`paths`.*hides nothing/],
    ["a denied field without values", withRule("deny: { where: { status: } }"), /`status` has no values/],
    ["a denied field with a mapping", withRule("deny: { where: { status: { is: private } } }"), /`status`.*list of values/],
    ["`default: no`", withRoles("  staff: { default: no }\n  public: {}"), /role "staff".*`default: no` counts as yes/],
    ["a misspelled default", withRoles("  staff: { members: [ana@example.test] }\n  public: { defualt: true }"), /role "public".*`defualt`.*did you mean `default`/],
    ["misspelled members", withRoles("  public: { default: true }\n  staff: { member: [ana@example.test] }"), /role "staff".*`member`.*did you mean `members`/],
    ["members as text", withRoles("  public: { default: true }\n  staff: { members: ana@example.test }"), /role "staff".*`members` must be a list/],
    ["operations that only contain the word", withRule("").replace("[read]", "no-write"), /`operations: no-write` allows changes/],
    ["paths as text", PUBLIC.replace("['/', /open]", "/open"), /policy "public".*`paths` must be a list/],
    ["no paths", PUBLIC.replace("paths: ['/', /open], ", ""), /policy "public".*`paths` is missing/],
  ])("%s", async (_, text, says) => {
    const result = await read(text);
    expect(result.config).toBeNull();
    expect(result.problem).toMatch(says);
    expect(result.problem).not.toMatch(/\n/);
  });

  it("names every error at once", async () => {
    const { problem } = await read(withRoles("  public: { defualt: true }").replace("access_level: content", "access_level: content, denies: {}"));
    expect(problem).toMatch(/`defualt`/);
    expect(problem).toMatch(/`denies`/);
  });

  it.each([["config.yml"], ["config.json"], ["Config.yaml.txt"]])("a file with the wrong name: %s", async (name) => {
    await withGraph({ [`_access/${name}`]: PUBLIC }, async (dir) => {
      expect(readAccessConfig(dir)).toEqual({ config: null, problem: expect.stringContaining(`_access/${name}`) });
    });
  });

  it("a link to a file that is gone, and a folder in its place", async () => {
    await withGraph({ "_access/notes.md": "x" }, async (dir) => {
      expect(readAccessConfig(dir)).toEqual({ config: null });
      fs.symlinkSync(path.join(dir, "gone.yaml"), path.join(dir, "_access/config.yaml"));
      expect(readAccessConfig(dir).problem).toMatch(/link to a file that does not exist/);
    });
    await withGraph({ "_access/config.yaml/x.md": "x" }, async (dir) => {
      expect(readAccessConfig(dir).problem).toMatch(/cannot be read/);
    });
  });
});

describe("a mistake that only shows less than was meant is a warning", () => {
  it.each<[string, string, RegExp]>([
    ["an unknown level", PUBLIC.replace("access_level: content", "access_level: contnet"), /policy "public".*`contnet`.*shows nothing.*did you mean `content`/],
    ["no level", PUBLIC.replace("access_level: content, ", ""), /policy "public".*`access_level` is missing.*shows nothing/],
    ["a misspelled access_level", PUBLIC.replace("access_level", "acces_level"), /`acces_level`.*did you mean `access_level`/],
    ["a role without a policy", withRoles("  public: { default: true }\n  partner: {}\n  staff: {}"), /role "partner" has no policy/],
    ["a policy without a role", withRoles("  public: { default: true }"), /policy "staff" has no role/],
    ["an empty policy", `${PUBLIC}  staff:\n`, /policy "staff" is empty/],
    ["no paths in the list", PUBLIC.replace("['/', /open]", "[]"), /policy "public".*`paths` is empty/],
    ["a path without its slash", PUBLIC.replace("/open]", "open]"), /`open`.*start with `\/`/],
    ["a pattern Spandrel does not have", PUBLIC.replace("/open]", "/open/*]"), /`\/open\/\*`.*`\/\*\*`/],
    ["a path that ends in a slash", PUBLIC.replace("/open]", "/open/]"), /`\/open\/`.*end/],
    ["an unknown operation", PUBLIC.replace("[read]", "[read, wirte]"), /`wirte`.*did you mean `write`/],
    ["operations without read", PUBLIC.replace("[read]", "[]"), /`operations`.*do not stop.*reading/],
    ["write without being able to read", PUBLIC.replace("content, operations: [read]", "exists, operations: [read, write]"), /write.*`content`/],
    ["two default roles", withRoles("  public: { default: true }\n  staff: { default: true }"), /"public", "staff".*first/],
    ["one person in two roles", withRoles("  public: { default: true, members: [ana@example.test] }\n  staff: { members: [ana@example.test] }"), /"public" and "staff".*first/],
    ["a denied value that is not a list", withRule("deny: { where: { status: private } }"), /`status`.*list/],
    ["a denied field with an empty list", withRule("deny: { where: { status: [] } }"), /`status`.*hides nothing/],
    ["a key Spandrel does not know", withRule("region: north"), /policy "public".*`region` is not used/],
    ["roles as a list of names", "roles: [public]\npolicies:\n  public: { " + READ + " }\n", /`roles`.*mapping/],
    ["`default: yes`", PUBLIC.replace("default: true", "default: yes"), /`default`.*`true`/],
  ])("%s", async (_, text, says) => {
    const result = await read(text);
    expect(result.problem).toBeUndefined();
    expect(result.config).not.toBeNull();
    expect(result.warnings?.join("\n")).toMatch(says);
  });
});

describe("a config that works stays quiet", () => {
  it.each<[string, string]>([
    ["the usual", PUBLIC],
    ["no default, so `public` counts", `roles: {}\npolicies:\n  public: { ${READ} }\n`],
    ["roles left empty, for a host to assign", withRoles("  public: { default: true }\n  staff:")],
    ["members left empty", withRoles("  public: { default: true }\n  staff: { members: }")],
    ["no operations, so only reading", PUBLIC.replace(", operations: [read]", "")],
    ["operations as one word", PUBLIC.replace("[read]", "read")],
    ["deny switched off", withRule("deny: false")],
    ["deny by text, yes or no, and number", withRule("deny: { where: { status: [private], staff: [true], level: [3] } }")],
    ["notes and shared parts", `x-shared: &a { ${READ} }\ndescription: Who reads what\nroles:\n  public: { default: true, note: Visitors }\npolicies:\n  public: *a\n`],
  ])("%s", async (_, text) => {
    expect(await read(text)).toEqual({ config: expect.any(Object) });
  });

  it("and so do the examples in the docs", async () => {
    const docs = fs.readFileSync("src/access/design.md", "utf8");
    const [whole, deny] = [...docs.matchAll(/```yaml\n([^]*?)```/g)].map((m) => m[1]);
    expect(await read(whole)).toEqual({ config: expect.any(Object) });
    expect((await read(`roles:\n  public: { default: true }\n  partner: {}\n${deny}  public: { ${READ} }\n`))).toEqual({ config: expect.any(Object) });
  });

  it("and so does a missing file", async () => {
    await withGraph(PAGES, async (dir) => expect(readAccessConfig(dir)).toEqual({ config: null }));
  });
});

describe("the policy does what such a config says", () => {
  const level = async (text: string, metadata: Record<string, unknown>, id?: string) => {
    const policy = new AccessPolicy((await read(text)).config as AccessConfig);
    return policy.resolveLevel(id ? { tier: "identified", id } : { tier: "anonymous" }, "/staff", metadata);
  };

  it("denies by yes or no and by number, which never matched before", async () => {
    const rule = withRule("deny: { where: { staff: [true], level: [3] } }");
    expect(await level(rule, { staff: true })).toBe("none");
    expect(await level(rule, { staff: "true" })).toBe("none");
    expect(await level(rule, { level: 3 })).toBe("none");
    expect(await level(rule, { level: [1, 3] })).toBe("none");
    expect(await level(rule, { staff: false, level: 33 })).toBe("content");
    expect(await level(withRule("deny: { where: { staff: true } }"), { staff: true })).toBe("none");
    expect(await level(withRule("deny: { where: { status: private } }"), { status: "private" })).toBe("none");
  });

  it("does not fail on an empty role or on missing operations", async () => {
    const text = `roles:\n  staff:\n  public: { default: true }\npolicies:\n  public: { paths: ['/**'], access_level: content }\n`;
    expect(await level(text, {}, "ana@example.test")).toBe("content");
    expect(new AccessPolicy((await read(text)).config).canWrite({ tier: "anonymous" }, "/staff")).toBe(false);
  });
});

describe("unusedRules", () => {
  const unused = async (text: string) =>
    withGraph({ ...PAGES, "_access/config.yaml": text }, async (dir) => unusedRules(readAccessConfig(dir).config!, await (await compile(dir)).getAllNodes()));

  it("names paths that match no page", async () => {
    expect(await unused(PUBLIC)).toEqual([]);
    const [first, ...rest] = await unused(PUBLIC.replace("/open]", "/open, /opne/**, '/**']"));
    expect(first).toMatch(/policy "public".*no page.*`\/opne\/\*\*`/);
    expect(rest).toEqual([]);
  });

  it("names deny rules that hide no page", async () => {
    expect(await unused(withRule("deny: { where: { status: [private, secret], staff: [true] } }"))).toEqual([]);
    const found = await unused(withRule("deny: { where: { status: [Private], stauts: [private] } }"));
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/policy "public".*no page.*`status`.*Private.*hides nothing/);
    expect(found[1]).toMatch(/`stauts`/);
  });
});

// --- What each command does with it ----------------------------------------

const BROKEN = PUBLIC.replace("policies:", "policy:");
const filesIn = (dir: string) =>
  Object.fromEntries(fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => fs.statSync(path.join(dir, f)).isFile()).map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]));

describe("publish", () => {
  it("stops, and writes nothing", async () => {
    await withGraph({ ...PAGES, "_access/config.yaml": BROKEN }, async (dir) => {
      const out = path.join(dir, "_out");
      await expect(publish(dir, { out })).rejects.toThrow(/_access\/config\.yaml cannot be used.*`policy`.*did you mean `policies`.*Nothing was published/s);
      expect(fs.existsSync(out)).toBe(false);
      await expect(stripPrivateNodes(await compile(dir), dir)).rejects.toThrow(/_access\/config\.yaml cannot be used/);
    });
  });

  it("leaves the files of an earlier run alone", async () => {
    await withGraph({ ...PAGES, "_access/config.yaml": PUBLIC }, async (dir) => {
      const out = path.join(dir, "_out");
      await publish(dir, { out });
      const before = filesIn(out);
      expect(JSON.stringify(before)).not.toMatch(/quill/);
      fs.writeFileSync(path.join(dir, "_access/config.yaml"), BROKEN);
      await expect(publish(dir, { out })).rejects.toThrow();
      expect(filesIn(out)).toEqual(before);
    });
  }, 20_000);

  it("goes on after a warning, and prints it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await withGraph({ ...PAGES, "_access/config.yaml": PUBLIC.replace("/open]", "/opne]") }, async (dir) => {
        await publish(dir, { out: path.join(dir, "_out") });
        const graph = JSON.parse(fs.readFileSync(path.join(dir, "_out/graph.json"), "utf8"));
        expect(graph.nodes.map((n: { path: string }) => n.path)).toEqual(["/"]);
        expect(warn.mock.calls.flat().join("\n")).toMatch(/_access\/config\.yaml.*no page.*`\/opne`/);
      });
    } finally {
      warn.mockRestore();
    }
  }, 20_000);
});

describe("the command line", () => {
  const run = (args: string[]) =>
    new Promise<{ code: unknown; stdout: string; stderr: string }>((done) => {
      const child = execFile(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { encoding: "utf8", timeout: 20_000 }, (err, stdout, stderr) =>
        done({ code: err ? err.code : 0, stdout, stderr }));
      child.stdin?.end();
    });

  it.each([["publish"], ["dev"], ["mcp"]])("%s refuses to start and says what to fix", async (command) => {
    await withGraph({ ...PAGES, "_access/config.yaml": BROKEN }, async (dir) => {
      const { code, stdout, stderr } = await run([command, dir]);
      expect(code).toBe(1);
      expect(stderr).toMatch(/_access\/config\.yaml cannot be used.*did you mean `policies`/);
      expect(stderr).not.toMatch(/\n\s+at /); // no stack trace
      expect(stdout).not.toMatch(/Viewer|REST/);
    });
  }, 30_000);
});

describe("the public API", () => {
  it("has readAccessConfig, and loadAccessConfig as it was", async () => {
    expect(api.readAccessConfig).toBe(readAccessConfig);
    await withGraph({ "_access/config.yaml": BROKEN }, async (dir) => expect(loadAccessConfig(dir)).toBeNull());
    await withGraph({ "_access/config.yaml": "roles: [\n" }, async (dir) => expect(() => loadAccessConfig(dir)).toThrow());
    await withGraph({ "_access/config.yaml": PUBLIC }, async (dir) => expect(loadAccessConfig(dir)).toEqual(readAccessConfig(dir).config));
  });
});
