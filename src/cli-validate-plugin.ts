import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";

export type IssueSeverity = "error" | "warning";

export interface Issue {
  severity: IssueSeverity;
  /** File path relative to the plugin root. */
  file: string;
  /** Short identifier, e.g. "plugin.json/version-semver". */
  rule: string;
  /** Human-readable explanation. */
  message: string;
  /** Optional one-line suggested fix. */
  fix?: string;
}

const KEBAB_CASE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

/**
 * Validate the procedural shell of a Claude Code plugin scaffolded by
 * `spandrel init`. Returns a list of issues — `error`-severity issues
 * mean the plugin is broken; `warning`-severity issues are advisory.
 *
 * Does NOT validate the knowledge graph itself — use `spandrel compile`
 * for that.
 */
export async function validatePlugin(pluginRoot: string): Promise<Issue[]> {
  const issues: Issue[] = [];
  issues.push(...checkPluginJson(pluginRoot));
  issues.push(...checkMarketplaceJson(pluginRoot));
  issues.push(...checkMcpJson(pluginRoot));
  issues.push(...checkHooks(pluginRoot));
  issues.push(...checkSkills(pluginRoot));
  issues.push(...checkCrossCuts(pluginRoot));
  return issues;
}

// --- Checks ---------------------------------------------------------------

function checkPluginJson(pluginRoot: string): Issue[] {
  const issues: Issue[] = [];
  const rel = ".claude-plugin/plugin.json";
  const abs = path.join(pluginRoot, rel);

  if (!fs.existsSync(abs)) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "missing-file",
      message: `Plugin manifest missing at ${rel}`,
      fix: "Scaffold the plugin with `spandrel init <name>` or copy `.claude-plugin/plugin.json` from a reference plugin.",
    });
    return issues;
  }

  let json: { name?: unknown; version?: unknown; description?: unknown };
  try {
    json = JSON.parse(fs.readFileSync(abs, "utf-8"));
  } catch (err) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "plugin.json/invalid-json",
      message: `plugin.json is not valid JSON: ${(err as Error).message}`,
    });
    return issues;
  }

  if (typeof json.name !== "string" || json.name.length === 0) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "plugin.json/name-missing",
      message: "plugin.json is missing required field `name`",
    });
  } else if (!KEBAB_CASE.test(json.name)) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "plugin.json/name-kebab-case",
      message: `plugin.json \`name\` must be kebab-case (lowercase, digits, hyphens). Got: "${json.name}"`,
    });
  } else if (json.name.length > 64) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "plugin.json/name-length",
      message: `plugin.json \`name\` exceeds 64 characters (${json.name.length})`,
    });
  }

  if (typeof json.version !== "string" || json.version.length === 0) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "plugin.json/version-missing",
      message: "plugin.json is missing required field `version`",
    });
  } else if (!SEMVER.test(json.version)) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "plugin.json/version-semver",
      message: `plugin.json \`version\` must be semver MAJOR.MINOR.PATCH. Got: "${json.version}"`,
    });
  }

  if (typeof json.description !== "string" || json.description.length === 0) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "plugin.json/description-missing",
      message: "plugin.json is missing required field `description`",
    });
  }

  return issues;
}

function checkMarketplaceJson(pluginRoot: string): Issue[] {
  const issues: Issue[] = [];
  const rel = ".claude-plugin/marketplace.json";
  const abs = path.join(pluginRoot, rel);

  if (!fs.existsSync(abs)) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "missing-file",
      message: `Marketplace manifest missing at ${rel}`,
      fix: "Scaffold the plugin with `spandrel init` or copy `.claude-plugin/marketplace.json` from a reference plugin.",
    });
    return issues;
  }

  let json: {
    name?: unknown;
    owner?: unknown;
    plugins?: Array<{ name?: unknown; source?: unknown; description?: unknown }> | unknown;
  };
  try {
    json = JSON.parse(fs.readFileSync(abs, "utf-8"));
  } catch (err) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "marketplace.json/invalid-json",
      message: `marketplace.json is not valid JSON: ${(err as Error).message}`,
    });
    return issues;
  }

  if (typeof json.name !== "string" || !KEBAB_CASE.test(json.name)) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "marketplace.json/name-kebab-case",
      message: `marketplace.json \`name\` must be kebab-case. Got: ${JSON.stringify(json.name)}`,
    });
  }

  const owner = json.owner;
  if (
    !owner ||
    typeof owner !== "object" ||
    typeof (owner as { name?: unknown }).name !== "string" ||
    ((owner as { name: string }).name as string).length === 0
  ) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "marketplace.json/owner-missing",
      message: "marketplace.json `owner.name` is required and must be a non-empty string",
    });
  }

  if (!Array.isArray(json.plugins) || json.plugins.length === 0) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "marketplace.json/plugins-empty",
      message: "marketplace.json `plugins` must be a non-empty array",
    });
    return issues;
  }

  const first = json.plugins[0];
  if (first.source !== "./") {
    issues.push({
      severity: "error",
      file: rel,
      rule: "marketplace.json/source-self-reference",
      message: `marketplace.json \`plugins[0].source\` must be "./" for single-plugin self-reference. Got: ${JSON.stringify(first.source)}`,
      fix: 'Set `"source": "./"` so the marketplace points at this same repo as its only plugin.',
    });
  }

  return issues;
}

function checkMcpJson(pluginRoot: string): Issue[] {
  const issues: Issue[] = [];
  const rel = ".mcp.json";
  const abs = path.join(pluginRoot, rel);

  if (!fs.existsSync(abs)) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "missing-file",
      message: ".mcp.json is missing — plugin will not attach an MCP server on install",
    });
    return issues;
  }

  let json: { mcpServers?: Record<string, { command?: unknown; args?: unknown }> | unknown };
  try {
    json = JSON.parse(fs.readFileSync(abs, "utf-8"));
  } catch (err) {
    issues.push({
      severity: "error",
      file: rel,
      rule: ".mcp.json/invalid-json",
      message: `.mcp.json is not valid JSON: ${(err as Error).message}`,
    });
    return issues;
  }

  const servers = json.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    issues.push({
      severity: "error",
      file: rel,
      rule: ".mcp.json/mcpServers-shape",
      message: ".mcp.json `mcpServers` must be an object",
    });
    return issues;
  }

  const serverEntries = Object.entries(servers as Record<string, { args?: unknown }>);
  if (serverEntries.length === 0) {
    issues.push({
      severity: "error",
      file: rel,
      rule: ".mcp.json/no-servers",
      message: ".mcp.json `mcpServers` is empty",
    });
    return issues;
  }

  const PLUGIN_ROOT_KNOWLEDGE = "${CLAUDE_PLUGIN_ROOT}/knowledge";
  let referencesKnowledge = false;
  for (const [, server] of serverEntries) {
    if (Array.isArray(server.args) && server.args.includes(PLUGIN_ROOT_KNOWLEDGE)) {
      referencesKnowledge = true;
      break;
    }
  }
  if (!referencesKnowledge) {
    issues.push({
      severity: "error",
      file: rel,
      rule: ".mcp.json/plugin-root-reference",
      message: `.mcp.json should reference \`${PLUGIN_ROOT_KNOWLEDGE}\` so the MCP server attaches to the bundled graph`,
      fix: `Set the server's args to ["-y", "spandrel", "mcp", "${PLUGIN_ROOT_KNOWLEDGE}"].`,
    });
  } else {
    const knowledgeDir = path.join(pluginRoot, "knowledge");
    if (!fs.existsSync(knowledgeDir) || !fs.statSync(knowledgeDir).isDirectory()) {
      issues.push({
        severity: "error",
        file: rel,
        rule: ".mcp.json/knowledge-missing",
        message: `.mcp.json points at \`\${CLAUDE_PLUGIN_ROOT}/knowledge\` but \`knowledge/\` does not exist at ${pluginRoot}`,
        fix: "Create the graph at `knowledge/` or update `.mcp.json` to point at the correct path.",
      });
    }
  }

  return issues;
}

function checkHooks(pluginRoot: string): Issue[] {
  const issues: Issue[] = [];
  const hooksDir = path.join(pluginRoot, "hooks");
  if (!fs.existsSync(hooksDir)) {
    return issues; // hooks/ is opt-in
  }

  const rel = "hooks/hooks.json";
  const abs = path.join(pluginRoot, rel);
  if (!fs.existsSync(abs)) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "missing-file",
      message: "hooks/ directory exists but hooks/hooks.json is missing",
    });
    return issues;
  }

  let json: {
    hooks?: Record<
      string,
      Array<{ matcher?: unknown; hooks?: Array<{ type?: unknown; command?: unknown }> }>
    >;
  };
  try {
    json = JSON.parse(fs.readFileSync(abs, "utf-8"));
  } catch (err) {
    issues.push({
      severity: "error",
      file: rel,
      rule: "hooks.json/invalid-json",
      message: `hooks.json is not valid JSON: ${(err as Error).message}`,
    });
    return issues;
  }

  for (const [event, buckets] of Object.entries(json.hooks ?? {})) {
    if (!Array.isArray(buckets)) continue;
    for (const bucket of buckets) {
      for (const hook of bucket.hooks ?? []) {
        if (hook.type !== "command" || typeof hook.command !== "string") continue;
        // Substitute ${CLAUDE_PLUGIN_ROOT} → pluginRoot. Strip shell-escape
        // quoting (e.g. `"${CLAUDE_PLUGIN_ROOT}"/foo`).
        const resolved = hook.command
          .replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, pluginRoot)
          .replace(/"/g, "");
        const firstWord = resolved.split(/\s+/)[0];
        if (!firstWord.startsWith("/")) continue; // not a plugin-relative path
        if (!fs.existsSync(firstWord)) {
          issues.push({
            severity: "error",
            file: rel,
            rule: "hooks.json/script-missing",
            message: `Hook (event \`${event}\`) references missing script: ${hook.command}`,
          });
          continue;
        }
        const stat = fs.statSync(firstWord);
        if ((stat.mode & 0o100) === 0) {
          issues.push({
            severity: "error",
            file: rel,
            rule: "hooks.json/script-not-executable",
            message: `Hook script ${path.relative(pluginRoot, firstWord)} is not owner-executable`,
            fix: `Run \`chmod +x ${path.relative(pluginRoot, firstWord)}\` to make it executable.`,
          });
        }
      }
    }
  }

  return issues;
}

function checkSkills(pluginRoot: string): Issue[] {
  const issues: Issue[] = [];
  const skillsDir = path.join(pluginRoot, "skills");
  if (!fs.existsSync(skillsDir) || !fs.statSync(skillsDir).isDirectory()) {
    return issues; // No skills/ directory — that's fine.
  }

  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skillRel = `skills/${entry.name}/SKILL.md`;
    const skillAbs = path.join(skillsDir, entry.name, "SKILL.md");

    if (!fs.existsSync(skillAbs)) {
      issues.push({
        severity: "error",
        file: skillRel,
        rule: "missing-file",
        message: `Skill directory \`skills/${entry.name}/\` has no SKILL.md`,
        fix: "Add a SKILL.md with `name` and `description` frontmatter, or remove the directory.",
      });
      continue;
    }

    const raw = fs.readFileSync(skillAbs, "utf-8");
    let fm: Record<string, unknown>;
    try {
      fm = matter(raw, {}).data as Record<string, unknown>;
    } catch (err) {
      issues.push({
        severity: "error",
        file: skillRel,
        rule: "SKILL.md/invalid-frontmatter",
        message: `SKILL.md frontmatter is not parseable: ${(err as Error).message}`,
      });
      continue;
    }

    if (typeof fm.name !== "string" || (fm.name as string).length === 0) {
      issues.push({
        severity: "error",
        file: skillRel,
        rule: "SKILL.md/name-missing",
        message: "SKILL.md frontmatter is missing required field `name`",
      });
    } else if (!KEBAB_CASE.test(fm.name as string)) {
      issues.push({
        severity: "error",
        file: skillRel,
        rule: "SKILL.md/name-kebab-case",
        message: `SKILL.md \`name\` must be kebab-case (lowercase, digits, hyphens). Got: "${fm.name}"`,
      });
    } else if ((fm.name as string).length > 64) {
      issues.push({
        severity: "error",
        file: skillRel,
        rule: "SKILL.md/name-length",
        message: `SKILL.md \`name\` exceeds 64 characters (${(fm.name as string).length})`,
      });
    }

    if (typeof fm.description !== "string" || (fm.description as string).length === 0) {
      issues.push({
        severity: "error",
        file: skillRel,
        rule: "SKILL.md/description-missing",
        message: "SKILL.md frontmatter is missing required field `description`",
      });
    }
  }

  return issues;
}

function checkCrossCuts(pluginRoot: string): Issue[] {
  const issues: Issue[] = [];

  const pluginJsonPath = path.join(pluginRoot, ".claude-plugin/plugin.json");
  const marketplaceJsonPath = path.join(pluginRoot, ".claude-plugin/marketplace.json");
  const mcpJsonPath = path.join(pluginRoot, ".mcp.json");

  if (
    !fs.existsSync(pluginJsonPath) ||
    !fs.existsSync(marketplaceJsonPath) ||
    !fs.existsSync(mcpJsonPath)
  ) {
    return issues;
  }

  let pj: { name?: unknown };
  let mp: { name?: unknown; plugins?: Array<{ name?: unknown }> };
  let mcp: { mcpServers?: Record<string, unknown> };
  try {
    pj = JSON.parse(fs.readFileSync(pluginJsonPath, "utf-8"));
    mp = JSON.parse(fs.readFileSync(marketplaceJsonPath, "utf-8"));
    mcp = JSON.parse(fs.readFileSync(mcpJsonPath, "utf-8"));
  } catch {
    return issues; // syntax errors already reported elsewhere
  }

  const pluginName = typeof pj.name === "string" ? pj.name : null;
  if (!pluginName) return issues;

  if (mp.name !== pluginName) {
    issues.push({
      severity: "error",
      file: ".claude-plugin/marketplace.json",
      rule: "cross/marketplace-name-mismatch",
      message: `marketplace.json \`name\` (${JSON.stringify(mp.name)}) does not match plugin.json \`name\` (${JSON.stringify(pluginName)})`,
      fix: `Set marketplace.json \`name\` to "${pluginName}".`,
    });
  }

  const firstMpPluginName = mp.plugins?.[0]?.name;
  if (firstMpPluginName !== pluginName) {
    issues.push({
      severity: "error",
      file: ".claude-plugin/marketplace.json",
      rule: "cross/marketplace-plugin-name-mismatch",
      message: `marketplace.json \`plugins[0].name\` (${JSON.stringify(firstMpPluginName)}) does not match plugin.json \`name\` (${JSON.stringify(pluginName)})`,
      fix: `Set marketplace.json \`plugins[0].name\` to "${pluginName}".`,
    });
  }

  const serverKeys = mcp.mcpServers ? Object.keys(mcp.mcpServers) : [];
  if (serverKeys.length > 0 && !serverKeys.includes(pluginName)) {
    issues.push({
      severity: "warning",
      file: ".mcp.json",
      rule: "cross/mcp-server-key-convention",
      message: `.mcp.json server key(s) [${serverKeys.map((k) => JSON.stringify(k)).join(", ")}] do not match plugin name "${pluginName}". Convention is to match — Claude Code namespaces tools as \`mcp__plugin_<plugin>_<server>__\`, so matching names give predictable tool names.`,
    });
  }

  return issues;
}
