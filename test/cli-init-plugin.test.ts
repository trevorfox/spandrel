import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import matter from "gray-matter";
import {
  buildPluginJson,
  buildMarketplaceJson,
  buildMcpJson,
  buildPluginAgentsMd,
  buildPluginReadme,
  buildSkillsReadme,
  buildUsingKnowledgeSkill,
  buildAuthoringSkill,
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

  it("scaffolds the using-knowledge and authoring deployment skills", () => {
    scaffoldPlugin(root, { name: "x", description: "y" });
    expect(fs.existsSync(path.join(root, "skills/using-knowledge/SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(root, "skills/authoring/SKILL.md"))).toBe(true);
  });

  it("deployment skills carry valid kebab-case name + description frontmatter", () => {
    scaffoldPlugin(root, { name: "x", description: "y" });
    for (const skill of ["using-knowledge", "authoring"]) {
      const raw = fs.readFileSync(path.join(root, `skills/${skill}/SKILL.md`), "utf-8");
      const fm = matter(raw).data as Record<string, unknown>;
      expect(fm.name).toBe(skill);
      expect(typeof fm.description).toBe("string");
      expect((fm.description as string).length).toBeGreaterThan(0);
    }
  });

  it("deployment skills are static — identical content regardless of plugin name", () => {
    scaffoldPlugin(root, { name: "alpha-plugin", description: "First" });
    const root2 = createTempDir();
    try {
      scaffoldPlugin(root2, { name: "beta-plugin", description: "Second" });
      for (const skill of ["using-knowledge", "authoring"]) {
        const a = fs.readFileSync(path.join(root, `skills/${skill}/SKILL.md`), "utf-8");
        const b = fs.readFileSync(path.join(root2, `skills/${skill}/SKILL.md`), "utf-8");
        expect(a).toBe(b);
      }
    } finally {
      fs.rmSync(root2, { recursive: true, force: true });
    }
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

describe("buildUsingKnowledgeSkill", () => {
  const md = buildUsingKnowledgeSkill();
  const { data: fm, content } = matter(md);

  it("has kebab-case name `using-knowledge` and a 'Use when' description", () => {
    expect(fm.name).toBe("using-knowledge");
    expect(typeof fm.description).toBe("string");
    expect(fm.description as string).toMatch(/^Use when/);
  });

  it("instructs the agent to orient via context('/') on the attached MCP", () => {
    expect(md).toMatch(/context\(["']\/["']\)/);
    expect(md).toMatch(/attached.*MCP|MCP.*attached/i);
  });

  it("frames the graph as something to compose grounded artifacts/actions from", () => {
    expect(md).toMatch(/compose/i);
    expect(md).toMatch(/grounded|artifact|action/i);
  });

  it("notes the graph is writable when explicitly asked, pointing at authoring", () => {
    expect(md).toMatch(/write/i);
    expect(md).toContain("authoring");
  });

  it("stays short — an orientation pointer, not a procedure", () => {
    // 3-4 sentences of body content per spec; keep it tight.
    const words = content.trim().split(/\s+/).length;
    expect(words).toBeLessThan(200);
  });

  it("does not bake a specific graph name into the text (runtime discovery)", () => {
    // Static across plugins: no plugin-name placeholder leakage.
    expect(md).not.toContain("${");
    expect(md).not.toContain("{{");
  });
});

describe("buildAuthoringSkill", () => {
  const md = buildAuthoringSkill();
  const { data: fm } = matter(md);

  it("has kebab-case name `authoring` and a 'Use when' description with edit triggers", () => {
    expect(fm.name).toBe("authoring");
    expect(fm.description as string).toMatch(/^Use when/);
    expect(fm.description as string).toMatch(/add|edit|create|update/i);
  });

  it("pre-flight: inspects git working tree state and warns (does not block) when dirty", () => {
    expect(md).toMatch(/git status|working tree/i);
    expect(md).toMatch(/dirty|uncommitted/i);
  });

  it("pre-flight: discovers link vocabulary, structure, and conventions at runtime", () => {
    expect(md).toContain("_links/config.yaml");
    expect(md).toMatch(/context\(["']\/["']\)/);
    expect(md).toContain("DESIGN.md");
  });

  it("editing: writes directly to the working tree — no branches, worktrees, or commits", () => {
    expect(md).toMatch(/working tree/i);
    expect(md).toMatch(/no branch|does not (commit|create)|never commit/i);
  });

  it("editing: reuses the existing link vocabulary rather than inventing types", () => {
    expect(md).toMatch(/existing link|do not invent|don't invent/i);
  });

  it("verification: runs `npx -y spandrel compile` to confirm the graph still compiles", () => {
    expect(md).toContain("npx -y spandrel compile");
  });

  it("reporting: tells the user how to review and discard via git", () => {
    expect(md).toContain("git diff");
    expect(md).toMatch(/git checkout|git restore/);
  });

  it("is static — no plugin-name substitution", () => {
    expect(md).not.toContain("${");
    expect(md).not.toContain("{{");
  });
});
