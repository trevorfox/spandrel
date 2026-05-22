import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import matter from "gray-matter";
import { validatePlugin } from "../src/cli-validate-plugin.js";
import { scaffoldPlugin } from "../src/cli-init.js";

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "spandrel-validate-"));
}

function rmrf(dir: string) {
  fs.rmSync(dir, { recursive: true, force: true });
}

describe("validatePlugin — skeleton", () => {
  it("returns Issue[] (possibly empty) for any path", async () => {
    const issues = await validatePlugin("/tmp/nonexistent-plugin-root");
    expect(Array.isArray(issues)).toBe(true);
  });
});

describe("checkPluginJson", () => {
  let root: string;
  beforeEach(() => {
    root = createTempDir();
  });
  afterEach(() => {
    rmrf(root);
  });

  it("returns no issues for a freshly-scaffolded plugin", async () => {
    scaffoldPlugin(root, { name: "good-plugin", description: "Test" });
    const issues = await validatePlugin(root);
    const pluginJsonIssues = issues.filter((i) => i.file === ".claude-plugin/plugin.json");
    expect(pluginJsonIssues).toEqual([]);
  });

  it("flags missing plugin.json as error", async () => {
    const issues = await validatePlugin(root);
    expect(
      issues.some((i) => i.file === ".claude-plugin/plugin.json" && i.rule === "missing-file"),
    ).toBe(true);
  });

  it("flags malformed JSON as error", async () => {
    fs.mkdirSync(path.join(root, ".claude-plugin"), { recursive: true });
    fs.writeFileSync(path.join(root, ".claude-plugin/plugin.json"), "{not json");
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === "plugin.json/invalid-json")).toBe(true);
  });

  it("flags non-kebab-case name", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    const pjPath = path.join(root, ".claude-plugin/plugin.json");
    const pj = JSON.parse(fs.readFileSync(pjPath, "utf-8"));
    pj.name = "BadName";
    fs.writeFileSync(pjPath, JSON.stringify(pj, null, 2));
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === "plugin.json/name-kebab-case")).toBe(true);
  });

  it("flags non-semver version", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    const pjPath = path.join(root, ".claude-plugin/plugin.json");
    const pj = JSON.parse(fs.readFileSync(pjPath, "utf-8"));
    pj.version = "not-a-version";
    fs.writeFileSync(pjPath, JSON.stringify(pj, null, 2));
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === "plugin.json/version-semver")).toBe(true);
  });

  it("flags missing description as error", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    const pjPath = path.join(root, ".claude-plugin/plugin.json");
    const pj = JSON.parse(fs.readFileSync(pjPath, "utf-8"));
    delete pj.description;
    fs.writeFileSync(pjPath, JSON.stringify(pj, null, 2));
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === "plugin.json/description-missing")).toBe(true);
  });
});

describe("checkMarketplaceJson", () => {
  let root: string;
  beforeEach(() => {
    root = createTempDir();
  });
  afterEach(() => {
    rmrf(root);
  });

  it("returns no issues for a freshly-scaffolded plugin", async () => {
    scaffoldPlugin(root, { name: "good", description: "x", author: "Trevor" });
    const issues = await validatePlugin(root);
    const mpIssues = issues.filter((i) => i.file === ".claude-plugin/marketplace.json");
    expect(mpIssues).toEqual([]);
  });

  it("flags missing marketplace.json as error", async () => {
    fs.mkdirSync(path.join(root, ".claude-plugin"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".claude-plugin/plugin.json"),
      JSON.stringify({ name: "x", version: "0.1.0", description: "x" }),
    );
    const issues = await validatePlugin(root);
    expect(
      issues.some(
        (i) => i.file === ".claude-plugin/marketplace.json" && i.rule === "missing-file",
      ),
    ).toBe(true);
  });

  it("flags plugins[0].source !== './'", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    const mpPath = path.join(root, ".claude-plugin/marketplace.json");
    const mp = JSON.parse(fs.readFileSync(mpPath, "utf-8"));
    mp.plugins[0].source = "github:trevorfox/spandrel";
    fs.writeFileSync(mpPath, JSON.stringify(mp, null, 2));
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === "marketplace.json/source-self-reference")).toBe(true);
  });

  it("flags empty plugins array", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    const mpPath = path.join(root, ".claude-plugin/marketplace.json");
    const mp = JSON.parse(fs.readFileSync(mpPath, "utf-8"));
    mp.plugins = [];
    fs.writeFileSync(mpPath, JSON.stringify(mp, null, 2));
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === "marketplace.json/plugins-empty")).toBe(true);
  });
});

describe("checkMcpJson", () => {
  let root: string;
  beforeEach(() => {
    root = createTempDir();
  });
  afterEach(() => {
    rmrf(root);
  });

  it("returns no issues for a scaffolded plugin (knowledge/ exists)", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    const issues = await validatePlugin(root);
    const mcpIssues = issues.filter((i) => i.file === ".mcp.json");
    expect(mcpIssues).toEqual([]);
  });

  it("flags missing .mcp.json", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    fs.unlinkSync(path.join(root, ".mcp.json"));
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.file === ".mcp.json" && i.rule === "missing-file")).toBe(true);
  });

  it("flags missing knowledge/ when .mcp.json references it", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    fs.rmSync(path.join(root, "knowledge"), { recursive: true });
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === ".mcp.json/knowledge-missing")).toBe(true);
  });

  it("flags .mcp.json that doesn't reference ${CLAUDE_PLUGIN_ROOT}/knowledge", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    const mcpPath = path.join(root, ".mcp.json");
    const mcp = JSON.parse(fs.readFileSync(mcpPath, "utf-8"));
    mcp.mcpServers.good.args = ["-y", "spandrel", "mcp", "/some/other/path"];
    fs.writeFileSync(mcpPath, JSON.stringify(mcp, null, 2));
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === ".mcp.json/plugin-root-reference")).toBe(true);
  });
});

describe("checkHooks", () => {
  let root: string;
  beforeEach(() => {
    root = createTempDir();
  });
  afterEach(() => {
    rmrf(root);
  });

  it("returns no issues when hooks/ is absent (opt-in directory)", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    const issues = await validatePlugin(root);
    const hookIssues = issues.filter((i) => i.file.startsWith("hooks/"));
    expect(hookIssues).toEqual([]);
  });

  it("returns no issues for a scaffolded plugin with hooks", async () => {
    scaffoldPlugin(root, { name: "good", description: "x", withHook: true });
    const issues = await validatePlugin(root);
    const hookIssues = issues.filter((i) => i.file.startsWith("hooks/"));
    expect(hookIssues).toEqual([]);
  });

  it("flags hooks.json that references a missing script", async () => {
    scaffoldPlugin(root, { name: "good", description: "x", withHook: true });
    fs.unlinkSync(path.join(root, "hooks/bootstrap-skills.sh"));
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === "hooks.json/script-missing")).toBe(true);
  });

  it("flags a referenced script that is not executable", async () => {
    scaffoldPlugin(root, { name: "good", description: "x", withHook: true });
    fs.chmodSync(path.join(root, "hooks/bootstrap-skills.sh"), 0o644);
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === "hooks.json/script-not-executable")).toBe(true);
  });
});

describe("checkSkills", () => {
  let root: string;
  beforeEach(() => {
    root = createTempDir();
  });
  afterEach(() => {
    rmrf(root);
  });

  function addSkill(name: string, frontmatter: object, body = "Skill body."): void {
    const dir = path.join(root, "skills", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "SKILL.md"), matter.stringify(body, frontmatter));
  }

  it("returns no issues when skills/ has no subdirs (empty skills tree)", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    const issues = await validatePlugin(root);
    const skillIssues = issues.filter((i) => i.file.startsWith("skills/") && i.file !== "skills/README.md");
    expect(skillIssues).toEqual([]);
  });

  it("returns no issues for a well-formed skill", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    addSkill("my-skill", { name: "my-skill", description: "Does a thing." });
    const issues = await validatePlugin(root);
    const skillIssues = issues.filter((i) => i.file.includes("my-skill"));
    expect(skillIssues).toEqual([]);
  });

  it("flags missing SKILL.md in a skill dir", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    fs.mkdirSync(path.join(root, "skills/orphan"));
    const issues = await validatePlugin(root);
    expect(
      issues.some((i) => i.file === "skills/orphan/SKILL.md" && i.rule === "missing-file"),
    ).toBe(true);
  });

  it("flags uppercase name in SKILL.md frontmatter", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    addSkill("bad-name", { name: "BadName", description: "x" });
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === "SKILL.md/name-kebab-case")).toBe(true);
  });

  it("flags missing description in SKILL.md frontmatter", async () => {
    scaffoldPlugin(root, { name: "good", description: "x" });
    addSkill("no-desc", { name: "no-desc" });
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === "SKILL.md/description-missing")).toBe(true);
  });
});

describe("checkCrossCuts", () => {
  let root: string;
  beforeEach(() => {
    root = createTempDir();
  });
  afterEach(() => {
    rmrf(root);
  });

  it("returns no issues when manifests agree", async () => {
    scaffoldPlugin(root, { name: "agreed", description: "x" });
    const issues = await validatePlugin(root);
    const crossIssues = issues.filter((i) => i.rule.startsWith("cross/"));
    expect(crossIssues).toEqual([]);
  });

  it("flags marketplace.json.name mismatching plugin.json.name", async () => {
    scaffoldPlugin(root, { name: "expected", description: "x" });
    const mpPath = path.join(root, ".claude-plugin/marketplace.json");
    const mp = JSON.parse(fs.readFileSync(mpPath, "utf-8"));
    mp.name = "different";
    fs.writeFileSync(mpPath, JSON.stringify(mp, null, 2));
    const issues = await validatePlugin(root);
    expect(issues.some((i) => i.rule === "cross/marketplace-name-mismatch")).toBe(true);
  });

  it("warns when .mcp.json server key does not match plugin name", async () => {
    scaffoldPlugin(root, { name: "myplugin", description: "x" });
    const mcpPath = path.join(root, ".mcp.json");
    const mcp = JSON.parse(fs.readFileSync(mcpPath, "utf-8"));
    mcp.mcpServers["different-name"] = mcp.mcpServers.myplugin;
    delete mcp.mcpServers.myplugin;
    fs.writeFileSync(mcpPath, JSON.stringify(mcp, null, 2));
    const issues = await validatePlugin(root);
    const warn = issues.find((i) => i.rule === "cross/mcp-server-key-convention");
    expect(warn).toBeDefined();
    expect(warn?.severity).toBe("warning");
  });
});

describe("validatePlugin — end-to-end", () => {
  let root: string;
  beforeEach(() => {
    root = createTempDir();
  });
  afterEach(() => {
    rmrf(root);
  });

  it("freshly scaffolded plugin (with hook) has zero error-severity issues", async () => {
    scaffoldPlugin(root, {
      name: "fresh",
      description: "x",
      author: "Trevor <t@x.com>",
      repo: "https://github.com/x/y",
      withHook: true,
    });
    const issues = await validatePlugin(root);
    expect(issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("returns multiple issues on a deliberately broken plugin", async () => {
    scaffoldPlugin(root, { name: "broken", description: "x" });
    // Break plugin.json (bad name, missing version)
    fs.writeFileSync(
      path.join(root, ".claude-plugin/plugin.json"),
      JSON.stringify({ name: "BadName", description: "x" }),
    );
    // Add a skill dir with no SKILL.md
    fs.mkdirSync(path.join(root, "skills/orphan"));
    // Remove knowledge/
    fs.rmSync(path.join(root, "knowledge"), { recursive: true });
    const issues = await validatePlugin(root);
    const rules = new Set(issues.map((i) => i.rule));
    expect(rules.has("plugin.json/name-kebab-case")).toBe(true);
    expect(rules.has("plugin.json/version-missing")).toBe(true);
    expect(rules.has("missing-file")).toBe(true);
    expect(rules.has(".mcp.json/knowledge-missing")).toBe(true);
  });
});
