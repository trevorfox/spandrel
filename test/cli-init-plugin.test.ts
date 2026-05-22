import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  buildPluginJson,
  buildMarketplaceJson,
  buildMcpJson,
  buildPluginAgentsMd,
  buildPluginReadme,
  buildSkillsReadme,
  HOOKS_JSON,
  BOOTSTRAP_SCRIPT,
  scaffoldPlugin,
} from "../src/cli-init.js";

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "spandrel-plugin-"));
}

describe("buildPluginJson", () => {
  it("includes name, version 0.1.0, description", () => {
    const json = JSON.parse(
      buildPluginJson({
        name: "my-plugin",
        description: "A plugin",
        author: "Trevor <t@x.com>",
        repo: "https://github.com/x/y",
      })
    );
    expect(json.name).toBe("my-plugin");
    expect(json.version).toBe("0.1.0");
    expect(json.description).toBe("A plugin");
  });

  it("uses TODO placeholders when author/repo absent", () => {
    const json = JSON.parse(
      buildPluginJson({ name: "x", description: "y" })
    );
    expect(json.author.name).toBe("TODO");
    expect(json.repository).toBe("TODO");
  });

  it("parses author 'Name <email>' into name + email", () => {
    const json = JSON.parse(
      buildPluginJson({
        name: "x",
        description: "y",
        author: "Trevor Fox <t@x.com>",
      })
    );
    expect(json.author).toEqual({ name: "Trevor Fox", email: "t@x.com" });
  });

  it("license defaults to UNLICENSED", () => {
    const json = JSON.parse(
      buildPluginJson({ name: "x", description: "y" })
    );
    expect(json.license).toBe("UNLICENSED");
  });
});

describe("buildMarketplaceJson", () => {
  it("produces single-plugin self-reference shape", () => {
    const json = JSON.parse(
      buildMarketplaceJson({
        name: "my-plugin",
        description: "x",
        author: "Trevor",
      })
    );
    expect(json.name).toBe("my-plugin");
    expect(json.owner.name).toBe("Trevor");
    expect(json.plugins).toHaveLength(1);
    expect(json.plugins[0]).toEqual({
      name: "my-plugin",
      source: "./",
      description: "x",
    });
  });

  it("falls back to TODO when author absent", () => {
    const json = JSON.parse(buildMarketplaceJson({ name: "x", description: "y" }));
    expect(json.owner.name).toBe("TODO");
  });
});

describe("buildMcpJson", () => {
  it("wires spandrel mcp at CLAUDE_PLUGIN_ROOT/knowledge", () => {
    const json = JSON.parse(buildMcpJson("my-plugin"));
    expect(json.mcpServers["my-plugin"].command).toBe("npx");
    expect(json.mcpServers["my-plugin"].args).toEqual([
      "-y",
      "spandrel",
      "mcp",
      "${CLAUDE_PLUGIN_ROOT}/knowledge",
    ]);
  });
});

describe("buildPluginAgentsMd", () => {
  const md = buildPluginAgentsMd({ name: "my-plugin", description: "x" });

  it("names the dual-nature guarantee", () => {
    expect(md).toMatch(/dual nature|Spandrel.*Claude Code plugin/i);
  });

  it("explains the procedural/knowledge split", () => {
    expect(md).toMatch(/procedural\/knowledge split/i);
    expect(md).toContain("knowledge/");
    expect(md).toContain("graph-root-relative");
  });

  it("names the skill layout convention", () => {
    expect(md).toContain("skills/<name>/SKILL.md");
  });

  it("explains MCP tool naming", () => {
    expect(md).toContain("mcp__plugin_");
  });

  it("names the validation command", () => {
    expect(md).toContain("spandrel compile ./knowledge");
  });

  it("calls out Claude Code-only plugin format", () => {
    expect(md).toMatch(/claude code-only/i);
  });

  it("warns about structural-change propagation", () => {
    expect(md).toMatch(/structural change|renaming/i);
    expect(md).toContain(".mcp.json");
    expect(md).toContain("plugin.json");
    expect(md).toContain("marketplace.json");
  });
});

describe("buildPluginReadme", () => {
  const md = buildPluginReadme({ name: "my-plugin", description: "x" });

  it("includes marketplace install recipe", () => {
    expect(md).toContain("/plugin marketplace add");
    expect(md).toContain("/plugin install");
  });

  it("explains the version-bump update discipline", () => {
    expect(md).toMatch(/version.*bump|update discipline/i);
  });

  it("uses privacy-aware framing (private/confidential)", () => {
    expect(md).toMatch(/private|confidential|invitation/i);
  });
});

describe("scaffoldPlugin", () => {
  let root: string;
  beforeEach(() => {
    root = createTempDir();
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("writes plugin manifests at root", () => {
    scaffoldPlugin(root, { name: "my-plugin", description: "x" });
    expect(fs.existsSync(path.join(root, ".claude-plugin/plugin.json"))).toBe(true);
    expect(fs.existsSync(path.join(root, ".claude-plugin/marketplace.json"))).toBe(true);
    expect(fs.existsSync(path.join(root, ".mcp.json"))).toBe(true);
  });

  it("writes README.md, AGENTS.md, .gitignore at root", () => {
    scaffoldPlugin(root, { name: "x", description: "y" });
    expect(fs.existsSync(path.join(root, "README.md"))).toBe(true);
    expect(fs.existsSync(path.join(root, "AGENTS.md"))).toBe(true);
    expect(fs.existsSync(path.join(root, ".gitignore"))).toBe(true);
  });

  it("writes skills/README.md placeholder", () => {
    scaffoldPlugin(root, { name: "x", description: "y" });
    expect(fs.existsSync(path.join(root, "skills/README.md"))).toBe(true);
  });

  it("scaffolds knowledge/ as a graph (index.md + _links + reference/)", () => {
    scaffoldPlugin(root, { name: "x", description: "y" });
    expect(fs.existsSync(path.join(root, "knowledge/index.md"))).toBe(true);
    expect(fs.existsSync(path.join(root, "knowledge/_links/config.yaml"))).toBe(true);
    expect(fs.existsSync(path.join(root, "knowledge/reference/index.md"))).toBe(true);
  });

  it("does NOT scaffold knowledge/skills/ (procedural skills live at plugin root)", () => {
    scaffoldPlugin(root, { name: "x", description: "y" });
    expect(fs.existsSync(path.join(root, "knowledge/skills"))).toBe(false);
  });

  it("does NOT scaffold publish workflow under knowledge/", () => {
    scaffoldPlugin(root, { name: "x", description: "y" });
    expect(fs.existsSync(path.join(root, "knowledge/.github"))).toBe(false);
    expect(fs.existsSync(path.join(root, "knowledge/CNAME"))).toBe(false);
  });

  it("scaffolds publish workflow at plugin root when withPublish=true", () => {
    scaffoldPlugin(root, { name: "x", description: "y", withPublish: true });
    expect(fs.existsSync(path.join(root, ".github/workflows/publish.yml"))).toBe(true);
    expect(fs.existsSync(path.join(root, "CNAME"))).toBe(true);
  });

  it("scaffolds hooks/ only when withHook=true", () => {
    scaffoldPlugin(root, { name: "x", description: "y" });
    expect(fs.existsSync(path.join(root, "hooks"))).toBe(false);

    const root2 = createTempDir();
    scaffoldPlugin(root2, { name: "x", description: "y", withHook: true });
    expect(fs.existsSync(path.join(root2, "hooks/hooks.json"))).toBe(true);
    expect(fs.existsSync(path.join(root2, "hooks/bootstrap-skills.sh"))).toBe(true);
    fs.rmSync(root2, { recursive: true, force: true });
  });

  it("plugin-mode .gitignore covers .claude/ and skill-asset deps", () => {
    scaffoldPlugin(root, { name: "x", description: "y" });
    const gi = fs.readFileSync(path.join(root, ".gitignore"), "utf-8");
    expect(gi).toContain(".claude/settings.json");
    expect(gi).toContain(".claude/settings.local.json");
    expect(gi).toContain("skills/*/assets/node_modules/");
    expect(gi).toContain("skills/*/assets/.venv/");
  });
});

describe("scaffoldPlugin idempotence", () => {
  let root: string;
  beforeEach(() => {
    root = createTempDir();
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("re-running scaffoldPlugin doesn't overwrite modified files", () => {
    scaffoldPlugin(root, { name: "x", description: "y" });

    const agentsPath = path.join(root, "AGENTS.md");
    fs.writeFileSync(agentsPath, "USER EDITED");

    scaffoldPlugin(root, { name: "x", description: "y" });

    expect(fs.readFileSync(agentsPath, "utf-8")).toBe("USER EDITED");
  });

  it("re-running scaffoldPlugin adds back files deleted between runs", () => {
    scaffoldPlugin(root, { name: "x", description: "y" });
    fs.rmSync(path.join(root, "AGENTS.md"));
    expect(fs.existsSync(path.join(root, "AGENTS.md"))).toBe(false);

    scaffoldPlugin(root, { name: "x", description: "y" });
    expect(fs.existsSync(path.join(root, "AGENTS.md"))).toBe(true);
  });
});

describe("hooks templates", () => {
  it("hooks.json binds bootstrap-skills.sh to SessionStart", () => {
    const json = JSON.parse(HOOKS_JSON);
    expect(json.hooks.SessionStart).toBeDefined();
    const cmd = json.hooks.SessionStart[0].hooks[0].command;
    expect(cmd).toContain("${CLAUDE_PLUGIN_ROOT}");
    expect(cmd).toContain("bootstrap-skills.sh");
  });

  it("bootstrap script handles both package.json and requirements.txt", () => {
    expect(BOOTSTRAP_SCRIPT).toContain("package.json");
    expect(BOOTSTRAP_SCRIPT).toContain("npm install");
    expect(BOOTSTRAP_SCRIPT).toContain("requirements.txt");
    expect(BOOTSTRAP_SCRIPT).toContain("python3 -m venv");
  });

  it("bootstrap script scans skills/*/assets/", () => {
    expect(BOOTSTRAP_SCRIPT).toContain("skills/*/assets");
  });

  it("bootstrap script falls back when CLAUDE_PLUGIN_ROOT is unset", () => {
    expect(BOOTSTRAP_SCRIPT).toContain("CLAUDE_PLUGIN_ROOT:-");
  });
});

describe("buildSkillsReadme", () => {
  const md = buildSkillsReadme();

  it("documents the SKILL.md + assets/ layout", () => {
    expect(md).toContain("SKILL.md");
    expect(md).toContain("assets/");
  });

  it("documents the frontmatter spec", () => {
    expect(md).toMatch(/lowercase name/i);
    expect(md).toMatch(/when_to_use/);
    expect(md).toMatch(/allowed-tools/);
  });

  it("documents MCP tool namespacing", () => {
    expect(md).toContain("mcp__plugin_");
  });

  it("documents the client-vs-toolkit architectural split", () => {
    expect(md).toMatch(/content-toolkit|asset-production/i);
  });
});
