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
