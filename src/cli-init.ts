import fs from "node:fs";
import path from "node:path";
import { compile } from "./compiler/compiler.js";

export type InitMode = "graph" | "plugin";

export interface InitOptions {
  name: string;
  description: string;
  /** "graph" or "plugin"; defaults to "plugin" at the CLI handler. */
  mode?: InitMode;
  /** Init in cwd rather than creating a subdir. */
  here?: boolean;
  /** Additive scaffold over an existing directory; never overwrites files. */
  force?: boolean;
  /** Plugin-mode opt-in to the GitHub Pages publish workflow. */
  withPublish?: boolean;
  /** Graph-mode opt-out of the GitHub Pages publish workflow. */
  noPublish?: boolean;
  /** Plugin manifest author (e.g. "Name <email>"). */
  author?: string;
  /** Plugin manifest repository URL. */
  repo?: string;
  /** Skip publish workflow + CNAME. Plugin mode uses this for the nested knowledge/ subtree. */
  publishWorkflow?: boolean;
  /** Optional seed collection stems. Enumerated in index.md body to avoid `unlisted_child` warnings. */
  seedCollections?: string[];
  /** Write a README.md companion. Default true; plugin mode's nested knowledge/ scaffold sets this to false. */
  readme?: boolean;
}

export interface InitResult {
  filesWritten: string[];
  alreadyInitialized: boolean;
}

/**
 * Run a compile pass against a scaffolded graph root and throw a friendly
 * error if it fails. The CLI handler picks the right root by mode
 * (`./knowledge` in plugin mode, `./` in graph mode).
 */
export async function compileCheck(graphRoot: string): Promise<void> {
  try {
    await compile(graphRoot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Scaffolded graph at ${graphRoot} failed to compile:\n  ${msg}\n` +
        `This is a scaffolder bug — please file an issue with the output of:\n` +
        `  spandrel compile ${graphRoot}`,
    );
  }
}

export interface PluginScaffoldOptions extends InitOptions {
  withHook?: boolean;
}

export const PLUGIN_GITIGNORE = `node_modules/
dist/
.env*
.DS_Store
_audit/
_notes/
.claude/settings.json
.claude/settings.local.json
.claude/worktrees/
skills/*/assets/node_modules/
skills/*/assets/.venv/
knowledge/_audit/
knowledge/_notes/
`;

export function scaffoldPlugin(absDir: string, opts: PluginScaffoldOptions): InitResult {
  if (opts.mode && opts.mode !== "plugin") {
    throw new Error(`scaffoldPlugin called with mode=${opts.mode}`);
  }

  fs.mkdirSync(absDir, { recursive: true });

  const filesWritten: string[] = [];
  const write = (rel: string, contents: string, mode?: number) => {
    const full = path.join(absDir, rel);
    if (fs.existsSync(full)) return; // never overwrite
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents, mode != null ? { mode } : undefined);
    filesWritten.push(rel);
  };

  const manifestInput: PluginManifestInput = {
    name: opts.name,
    description: opts.description,
    author: opts.author,
    repo: opts.repo,
  };

  write(".claude-plugin/plugin.json", buildPluginJson(manifestInput));
  write(".claude-plugin/marketplace.json", buildMarketplaceJson(manifestInput));
  write(".mcp.json", buildMcpJson(opts.name));
  write("README.md", buildPluginReadme({ name: opts.name, description: opts.description }));
  write("AGENTS.md", buildPluginAgentsMd({ name: opts.name, description: opts.description }));
  write(".gitignore", PLUGIN_GITIGNORE);
  write("skills/README.md", buildSkillsReadme());

  // Deployment skills — shipped in every plugin so the brain is operational
  // on install: orientation (using-knowledge) and explicit-edit handling
  // (authoring). Static content; graph specifics are discovered at runtime.
  write("skills/using-knowledge/SKILL.md", buildUsingKnowledgeSkill());
  write("skills/authoring/SKILL.md", buildAuthoringSkill());

  if (opts.withHook) {
    write("hooks/hooks.json", HOOKS_JSON);
    write("hooks/bootstrap-skills.sh", BOOTSTRAP_SCRIPT, 0o755);
  }

  if (opts.withPublish) {
    write(".github/workflows/publish.yml", PUBLISH_WORKFLOW);
    write("CNAME", "");
  }

  // Scaffold the nested graph under knowledge/.
  const knowledgeRoot = path.join(absDir, "knowledge");
  const inner = scaffoldInit(knowledgeRoot, {
    name: opts.name,
    description: opts.description,
    publishWorkflow: false,
    readme: false,
    seedCollections: ["reference"],
  });
  for (const f of inner.filesWritten) {
    filesWritten.push(path.join("knowledge", f));
  }

  return { filesWritten, alreadyInitialized: false };
}

export interface ParsedInitArgs {
  targetDir: string | undefined;
  opts: Partial<InitOptions>;
}

/**
 * Parse `spandrel init` argv into a (targetDir, opts) pair.
 *
 * Positional argument is captured as `targetDir`. The CLI handler decides
 * whether to treat it as a name (creating a subdir) or a path (--here flow).
 */
export function parseInitArgs(argv: string[]): ParsedInitArgs {
  let targetDir: string | undefined;
  const opts: Partial<InitOptions> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--name") opts.name = argv[++i] ?? "";
    else if (a.startsWith("--name=")) opts.name = a.slice("--name=".length);
    else if (a === "--description") opts.description = argv[++i] ?? "";
    else if (a.startsWith("--description=")) opts.description = a.slice("--description=".length);
    else if (a === "--mode") opts.mode = argv[++i] as InitMode;
    else if (a.startsWith("--mode=")) opts.mode = a.slice("--mode=".length) as InitMode;
    else if (a === "--here") opts.here = true;
    else if (a === "--force") opts.force = true;
    else if (a === "--with-publish") opts.withPublish = true;
    else if (a === "--no-publish") opts.noPublish = true;
    else if (a === "--author") opts.author = argv[++i] ?? "";
    else if (a.startsWith("--author=")) opts.author = a.slice("--author=".length);
    else if (a === "--repo") opts.repo = argv[++i] ?? "";
    else if (a.startsWith("--repo=")) opts.repo = a.slice("--repo=".length);
    else if (!targetDir && !a.startsWith("--")) targetDir = a;
  }
  return { targetDir, opts };
}

/**
 * Validate that a project name is kebab-case and within length bounds.
 * Throws on invalid input.
 */
export function validateName(name: string): void {
  if (!name || name.length === 0) {
    throw new Error("Name is required.");
  }
  if (name.length > 64) {
    throw new Error(`Name length must be ≤64 chars (got ${name.length}).`);
  }
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) {
    throw new Error(
      `Name must be kebab-case (lowercase letters, digits, single hyphens; no leading/trailing hyphen). Got: "${name}".`
    );
  }
}

/**
 * Baseline link-type vocabulary seeded into every new Spandrel graph.
 * Ordered by rough semantic weight — structural types first, semantic
 * reference types in the middle, authored_by and the catchall last.
 * Descriptions lean on contrast: each draws a line against its nearest
 * neighbor so an agent can disambiguate "owns vs part-of",
 * "derived-from vs cites", etc.
 */
export const BASELINE_LINK_TYPES: Array<{ stem: string; description: string; followChanges?: false }> = [
  {
    stem: "owns",
    description:
      "The source has operational, legal, or editorial control of the target. Use for account ownership, stewardship, or responsibility — situations where the source can change, retire, or reassign the target. Prefer this over `part-of` when the relationship is about authority rather than composition.",
  },
  {
    stem: "depends-on",
    description:
      "The source cannot function, ship, or be understood without the target. Use for hard technical, procedural, or logical prerequisites — if the target breaks or is removed, the source is affected. Contrast with `relates-to`, which implies only thematic adjacency, and with `mentions`, which is a passing reference.",
  },
  {
    stem: "part-of",
    description:
      "The source is a constituent piece of a larger whole named by the target. Use for composition and membership (a module of a system, a chapter of a book, a person on a team). Prefer `part-of` when the source only exists meaningfully in the context of the target; prefer `owns` when the emphasis is on authority, not structure.",
  },
  {
    stem: "mentions",
    description:
      "The source makes a passing reference to the target somewhere in its prose. This is the default link type the compiler emits for inline markdown links and carries no claim of dependency or authority. Use it when the reference is incidental; promote to a typed frontmatter link when the relationship is load-bearing.",
  },
  {
    stem: "supersedes",
    followChanges: false,
    description:
      "The source replaces the target as the current authoritative version. Use when a newer document, decision, or artifact makes the older one historical — readers should prefer the source over the target going forward. Contrast with `derived-from`, which implies lineage without obsolescence.",
  },
  {
    stem: "derived-from",
    description:
      "The source was produced by transforming, extracting, or building on the target. Use for outputs generated from inputs — summaries, forks, compiled artifacts, analyses. Contrast with `cites`, which marks an external reference used as evidence, and with `supersedes`, which implies the source replaces the target.",
  },
  {
    stem: "cites",
    description:
      "The source references the target as evidence, source material, or prior art. Use for bibliographic or attributive links — papers, standards, external documents the source relies on without being derived from them. Contrast with `derived-from`, which implies the source was materially produced from the target.",
  },
  {
    stem: "instance-of",
    description:
      "The source is a concrete instance or realization of the category, pattern, or type described by the target. Use to connect individuals to their class (this meeting → weekly standup template, this service → microservice pattern). Contrast with `part-of`, which is about composition rather than classification.",
  },
  {
    stem: "authored-by",
    followChanges: false,
    description:
      "The target is the person or team responsible for creating the source. Use to attribute documents, decisions, or artifacts to their authors. The compiler also emits an `authored_by` edge automatically from the `author` frontmatter field; this declared type covers cases where authorship is expressed as a link rather than a single-author field.",
  },
  {
    stem: "relates-to",
    description:
      "A generic, thematically relevant connection that does not fit a more specific type. Use this as the catchall when two Things are worth connecting but none of the stronger relationships (`depends-on`, `part-of`, `derived-from`, etc.) apply. Prefer a more specific type whenever one fits — `relates-to` should be the last resort, not the first reach.",
  },
];

function frontmatter(name: string, description: string): string {
  // YAML-safe: quote if the value contains characters that trip the parser.
  const needsQuote = (s: string) => /[:#\-\[\]{}&*!|>'"%@`]/.test(s) || s.startsWith(" ") || s.endsWith(" ");
  const q = (s: string) => (needsQuote(s) ? JSON.stringify(s) : s);
  return `---\nname: ${q(name)}\ndescription: ${q(description)}\n---\n`;
}

// YAML-safe: quote if the value contains characters that trip the parser.
const needsQuote = (s: string) => /[:#\-\[\]{}&*!|>'"%@`]/.test(s) || s.startsWith(" ") || s.endsWith(" ");
const q = (s: string) => (needsQuote(s) ? JSON.stringify(s) : s);

export interface PluginManifestInput {
  name: string;
  description: string;
  author?: string;
  repo?: string;
}

function parseAuthor(s: string | undefined): { name: string; email: string } {
  if (!s) return { name: "TODO", email: "TODO" };
  const m = s.match(/^(.+?)\s*<(.+?)>\s*$/);
  return m ? { name: m[1], email: m[2] } : { name: s, email: "TODO" };
}

export function buildPluginJson(input: PluginManifestInput): string {
  return (
    JSON.stringify(
      {
        name: input.name,
        version: "0.1.0",
        description: input.description,
        author: parseAuthor(input.author),
        repository: input.repo ?? "TODO",
        license: "UNLICENSED",
      },
      null,
      2,
    ) + "\n"
  );
}

export function buildMarketplaceJson(input: PluginManifestInput): string {
  const owner = parseAuthor(input.author).name;
  return (
    JSON.stringify(
      {
        name: input.name,
        owner: { name: owner },
        plugins: [
          { name: input.name, source: "./", description: input.description },
        ],
      },
      null,
      2,
    ) + "\n"
  );
}

export function buildMcpJson(pluginName: string): string {
  return (
    JSON.stringify(
      {
        mcpServers: {
          [pluginName]: {
            command: "npx",
            args: ["-y", "spandrel", "mcp", "${CLAUDE_PLUGIN_ROOT}/knowledge"],
          },
        },
      },
      null,
      2,
    ) + "\n"
  );
}

export function buildPluginAgentsMd(input: { name: string; description: string }): string {
  return `---
name: "Agents — ${input.name}"
description: ${q(input.description + " — operational guide for agents working in this repo.")}
---

# Agents — ${input.name}

## 1. Dual nature

This repo is both a **Spandrel graph** and a **Claude Code plugin**. The two consumers are complementary and non-conflicting:

- Spandrel reads markdown under \`knowledge/\` as graph content.
- Claude Code's plugin loader reads \`.claude-plugin/plugin.json\`, \`skills/*/SKILL.md\`, \`.mcp.json\`, and (optionally) \`hooks/\`.

Spandrel ignores dotfiles and JSON configs; the plugin loader ignores arbitrary markdown outside its recognized directories.

## 2. Procedural/knowledge split

Top-level is the **procedural shell** (skills, hooks, manifests). \`knowledge/\` is the **graph**.

Internal links inside graph nodes use **graph-root-relative** paths (\`/positioning/foo\`), **not** \`/knowledge/positioning/foo\`. The \`.mcp.json\` already points at \`\${CLAUDE_PLUGIN_ROOT}/knowledge\` as the graph root.

## 3. Skill placement

Plugin skills live at \`./skills/<name>/SKILL.md\` (procedural, outside the graph).

Canonical layout: \`skills/<name>/SKILL.md\` + \`skills/<name>/assets/\` (code, with \`package.json\` and/or \`requirements.txt\` for the bootstrap hook) + content directories at the skill root (\`prompts/\`, \`_data/\`, etc.). The bootstrap hook only scans \`assets/\`.

## 4. MCP tool naming

Claude Code namespaces plugin-loaded MCP tools as \`mcp__plugin_<plugin>_<server>__<tool>\`. Skill prose should refer to "the attached Spandrel MCP" semantically rather than naming exact tools — exact names differ between plugin install and project-level \`.mcp.json\` install.

## 5. Validation

Before commit: \`npx spandrel compile ./knowledge\`. The compile-check operates on the graph root, not the plugin root.

## 6. Plugin-as-format is Claude Code-only

SKILL.md content and the MCP server travel to Cowork, Claude Desktop, and third-party clients independently, but the plugin install path does not.

## 7. Structural-change propagation

Renaming a \`knowledge/\` collection may require updating:

- \`.mcp.json\` (paths)
- \`.claude-plugin/plugin.json\` (descriptions or path-aware references)
- \`.claude-plugin/marketplace.json\` (description)

Recheck these three when restructuring.

## 8. Link vocabulary

TODO — list the typed edges this graph uses (defined in \`knowledge/_links/config.yaml\`). Don't invent new types without flagging the team.

## 9. Conventions

TODO — casing, frontmatter, link paths, gitignore specifics.

## 10. Red lines

TODO — graph-wide guardrails this repo enforces.

## 11. When in doubt

1. Check the domain \`AGENT.md\` for the collection you're touching (if one exists).
2. Query this plugin's MCP for graph context.
3. Query the public \`spandrel-docs\` MCP for framework reference: \`claude mcp add --transport http spandrel-docs https://mcp.spandrel.org/mcp\`.
4. Run \`spandrel compile ./knowledge\` to see what the parser sees.
5. Ask the user.

## Forward-looking

Per-collection \`AGENT.md\` files can extend this repo-wide \`AGENTS.md\` as craft layers mature (e.g. \`/positioning/AGENT\`, \`/marketing/AGENT\`).
`;
}

export function buildPluginReadme(input: { name: string; description: string }): string {
  return `# ${input.name}

${input.description}

> Repo access is by invitation. Contents may be confidential — do not redistribute outside the engagement.

## Install (Claude Code)

\`\`\`
/plugin marketplace add <owner>/${input.name}
/plugin install ${input.name}@${input.name}
\`\`\`

After install, this plugin's MCP server (\`${input.name}\`) attaches automatically and exposes the graph at \`\${CLAUDE_PLUGIN_ROOT}/knowledge\`.

## Local development

\`\`\`bash
spandrel dev ./knowledge       # local viewer at http://127.0.0.1:4000
spandrel compile ./knowledge   # one-shot compile, prints warnings
\`\`\`

## Layout

- \`.claude-plugin/\` — plugin and marketplace manifests
- \`.mcp.json\` — wires this plugin's MCP server
- \`skills/\` — Claude Code skills (procedural)
- \`hooks/\` — (optional) per-skill bootstrap on SessionStart
- \`knowledge/\` — the Spandrel graph (the body of work)
- \`AGENTS.md\` — operational guide for agents working in this repo

## Update discipline

Recipients only see new skills, hooks, or graph content when \`.claude-plugin/plugin.json\`'s \`version\` field bumps. Suggested semver:

- \`0.1.0 → 0.1.1\` — content additions
- \`0.2.0\` — new skill, hook, or breaking content rename
- \`1.0.0\` — first stable release

Third-party marketplaces have auto-update **off by default**, so recipients may need to run \`/plugin marketplace update ${input.name}\` to pull a bumped version.
`;
}

export function buildSkillsReadme(): string {
  return `# Skills

This directory holds Claude Code skills that ship with this plugin.

## Layout

Each skill is a directory at \`skills/<name>/\`:

- \`SKILL.md\` — the manifest the Claude Code plugin loader reads (required)
- \`assets/\` — (optional) code-bearing dependencies for the skill
- \`prompts/\`, \`_data/\`, ... — content directories at the skill root

The bootstrap hook (if enabled, at \`hooks/bootstrap-skills.sh\`) only scans \`assets/\`. Skill content (prompts, fixtures, etc.) stays at the skill root.

## SKILL.md frontmatter

Use a lowercase name (letters, digits, hyphens; ≤64 chars). Description framed around *when* to invoke. Optional \`when_to_use\` for trigger phrases. Optional \`allowed-tools\` to pre-approve tools.

\`\`\`yaml
---
name: lowercase-name
description: "..."
when_to_use: "..."
allowed-tools: [Bash, Read]
---
\`\`\`

## Invocation

Plugin-loaded skills are invoked as \`/<plugin-name>:<skill-name>\`. With this plugin named \`my-plugin\` and a skill named \`generate-report\`, the invocation is \`/my-plugin:generate-report\`.

## MCP tool namespacing

When this plugin attaches its MCP server, tools are namespaced \`mcp__plugin_<plugin>_<server>__<tool>\`. With matching plugin and server names that becomes e.g. \`mcp__plugin_my-plugin_my-plugin__context\`.

If the same MCP is attached at the project level via a top-level \`.mcp.json\` (not as a plugin), tools are namespaced \`mcp__<server>__<tool>\` — different namespace, same server.

**Refer to the attached MCP semantically in skill prose** (e.g. "the attached Spandrel MCP") rather than naming exact tools. Skill authors who *do* need exact tool names (e.g. in \`allowed-tools\` frontmatter) should account for the namespace difference between install modes.

## What belongs in this plugin vs. a separate toolkit

This plugin is a **client/knowledge plugin**: it ships knowledge + the MCP + knowledge-only skills (authoring helpers, smoke tests).

**Asset-production skills** — LinkedIn carousels, blog writers, slide decks, etc. — typically belong in a **separate content-toolkit plugin** (e.g. \`ea-content\`) rather than being bundled here. Reasons: the client doesn't need the agency's content-production IP, and the toolkit shouldn't be duplicated per-client.
`;
}

/**
 * The `using-knowledge` deployment skill. Static across every plugin —
 * everything graph-specific (purpose, collections, link vocabulary) is
 * discovered at runtime via the attached MCP, so there is nothing to
 * substitute. An orientation pointer, not a procedure: it tells the agent the
 * brain is attached and how to look inside, and hands off writes to
 * `authoring`.
 */
export function buildUsingKnowledgeSkill(): string {
  const description =
    "Use when starting a task in a repo with a Spandrel knowledge graph attached over MCP — orient to what the organization knows before answering from memory or reading files.";
  return `---
name: using-knowledge
description: ${q(description)}
---

# Using knowledge

An organization's canonical knowledge is attached to this session as a Spandrel graph, served over the attached MCP server. Before answering from memory, orient: call \`context("/")\` on it to learn the graph's purpose, its top-level collections, and the link vocabulary, then follow edges to the atoms relevant to the task. Compose your artifacts and actions from what you find there rather than generating from scratch, so the output stays grounded in the organization's knowledge. When the user asks you to write to the graph — add or change content — use the \`authoring\` skill.
`;
}

/**
 * The `authoring` deployment skill. Static across every plugin — the graph's
 * conventions are discovered at runtime, not baked in. v1 scope: handle
 * explicit edit requests by writing directly to the working tree and leaving
 * the commit to the user. No branches, worktrees, or commits by the agent.
 */
export function buildAuthoringSkill(): string {
  const description =
    "Use when the user explicitly asks to add, edit, create, or update content in the attached Spandrel knowledge graph (a new persona, a decision record, an updated node).";
  return `---
name: authoring
description: ${q(description)}
---

# Authoring

Make the graph change the user asked for, in the working tree, and leave the commit to them. For read-only orientation, use \`using-knowledge\` instead.

## 1. Pre-flight

- Inspect the working tree with \`git status\`. If it is dirty, warn the user that your changes will land on top of their uncommitted work — but do not block; proceed unless they stop you.
- Discover this graph's conventions at runtime; do not assume them:
  - \`context("/")\` on the attached MCP for the top-level structure and what the graph is about.
  - Read \`_links/config.yaml\` for the link-type vocabulary this graph uses.
  - Read any \`DESIGN.md\` in the collection you are touching for what a well-formed member looks like.

## 2. Edit

- Make one logical change per request, directly in the working tree. No branches, no worktrees, and do not commit — the user owns commits.
- Use the graph's existing link vocabulary. Do not invent new link types on your own; if none fits, surface that to the user.
- Follow the graph's existing conventions for naming, directory structure, and frontmatter shape. Every Thing needs a \`name\` and a \`description\`.

## 3. Verify

- Run \`npx -y spandrel compile <graph-root>\` (e.g. \`./knowledge\` in a plugin repo, \`.\` in a standalone graph) to confirm the graph still compiles. The first run installs spandrel via npx (10–30s); later runs are cached.
- If compilation fails, report the error. Fix it when the cause is clear; otherwise surface it for the user to resolve. Never leave the graph in a non-compiling state silently.

## 4. Report

- Summarize what changed, where, and why.
- Tell the user how to review: \`git diff\` for edits, and \`git status\` to see any new files you added.
- Tell the user how to discard: \`git checkout .\` reverts edits to tracked files, but files you *created* are untracked and survive it — list those paths explicitly so the user can delete them.
- Leave committing to the user.
`;
}

export const HOOKS_JSON =
  JSON.stringify(
    {
      hooks: {
        SessionStart: [
          {
            matcher: "*",
            hooks: [
              {
                type: "command",
                command: "${CLAUDE_PLUGIN_ROOT}/hooks/bootstrap-skills.sh",
              },
            ],
          },
        ],
      },
    },
    null,
    2,
  ) + "\n";

export const BOOTSTRAP_SCRIPT = `#!/usr/bin/env bash
# Per-skill bootstrap on SessionStart. Idempotent; quiet on the happy path.
# Handles Node (package.json → npm install) and Python (requirements.txt → venv + pip).
set -euo pipefail

ROOT="\${CLAUDE_PLUGIN_ROOT:-$(cd "$(dirname "\${BASH_SOURCE[0]}")/.." && pwd)}"

for skill_assets in "$ROOT"/skills/*/assets; do
  [ -d "$skill_assets" ] || continue

  if [ -f "$skill_assets/package.json" ] && [ ! -d "$skill_assets/node_modules" ]; then
    (cd "$skill_assets" && npm install --no-fund --no-audit --silent) || true
  fi

  if [ -f "$skill_assets/requirements.txt" ] && [ ! -d "$skill_assets/.venv" ]; then
    (
      cd "$skill_assets" \\
        && python3 -m venv .venv \\
        && ./.venv/bin/pip install --quiet -r requirements.txt
    ) || true
  fi
done
`;

export function buildGraphReadme(name: string, description: string): string {
  return `# ${name}

${description}

## Quickstart

\`\`\`bash
spandrel dev .          # local viewer at http://127.0.0.1:4000
spandrel compile .      # one-shot compile, prints warnings
spandrel mcp .          # MCP server for agent clients (stdio)
\`\`\`

## What this is

A Spandrel knowledge graph. Markdown files are nodes; frontmatter \`links\` define typed edges. See https://spandrel.org for the framework reference.

## Authoring

- Every file has \`name\` and \`description\` in frontmatter.
- Directories with \`index.md\` are composite nodes (containers).
- Standalone \`.md\` files are leaf nodes.

## Publishing

Push to a GitHub repo. The included \`.github/workflows/publish.yml\` deploys the graph as a static site on GitHub Pages.
`;
}

export function buildLinksConfig(): string {
  return (
    `# Link-type registry. The YAML key is the canonical type name (the\n` +
    `# stem that frontmatter \`links[].type:\` values reference). Descriptions\n` +
    `# are optional — type names should be self-explanatory.\n` +
    `#\n` +
    `# \`follow_changes: false\` on a type says that a change to the linked page\n` +
    `# does not concern the page that links to it.\n` +
    `#\n` +
    `# Governance (both default off):\n` +
    `#   enforce: true       — warn on any type used in the graph but absent below\n` +
    `#   min_uses: N         — warn when a type appears in fewer than N edges\n` +
    `\n` +
    `enforce: false\n` +
    `min_uses: 0\n` +
    `\n` +
    `types:\n` +
    BASELINE_LINK_TYPES.map(
      (lt) => `  ${lt.stem}:\n    description: ${q(lt.description)}\n${lt.followChanges === false ? "    follow_changes: false\n" : ""}`
    ).join("")
  );
}

export function scaffoldInit(absDir: string, opts: InitOptions): InitResult {
  const rootIndex = path.join(absDir, "index.md");
  if (fs.existsSync(rootIndex) && !opts.force) {
    return { filesWritten: [], alreadyInitialized: true };
  }

  fs.mkdirSync(absDir, { recursive: true });

  const filesWritten: string[] = [];
  const write = (rel: string, contents: string) => {
    const full = path.join(absDir, rel);
    if (fs.existsSync(full)) return; // never overwrite
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents);
    filesWritten.push(rel);
  };

  // index.md — optionally enumerate seed collections in body to avoid
  // `unlisted_child` warnings on first compile.
  const seeds = opts.seedCollections ?? [];
  const indexBody =
    seeds.length > 0
      ? `\n## Collections\n\n${seeds
          .map((s) => `- [\`${s}/\`](./${s}) — *placeholder, delete if not needed*`)
          .join("\n")}\n`
      : "\n";
  write("index.md", frontmatter(opts.name, opts.description) + indexBody);
  if (opts.readme !== false) {
    write("README.md", buildGraphReadme(opts.name, opts.description));
  }

  write(".gitignore", "node_modules/\ndist/\n.env*\n.DS_Store\n_audit/\n_notes/\n");
  write("_links/config.yaml", buildLinksConfig());

  // Optional seed collections — empty index.md placeholders.
  for (const stem of seeds) {
    write(
      `${stem}/index.md`,
      frontmatter(stem, `${stem} collection — placeholder, delete if not needed.`) +
        "\n"
    );
  }

  // Publish workflow + CNAME default ON, suppressed by publishWorkflow: false
  // (plugin mode uses this for the nested knowledge/ subtree).
  if (opts.publishWorkflow !== false) {
    write(".github/workflows/publish.yml", PUBLISH_WORKFLOW);
    write("CNAME", "");
  }

  return { filesWritten, alreadyInitialized: false };
}

/**
 * GitHub Actions workflow that publishes the graph to GitHub Pages on every
 * push to `main`. Installs spandrel globally (so the workflow doesn't need a
 * checked-in node project), then runs `spandrel publish` with `--base` set
 * to the repo name so project pages resolve assets correctly.
 *
 * Users flip the Pages source to "GitHub Actions" in the repo settings; no
 * other configuration is required.
 */
export const PUBLISH_WORKFLOW = `name: Publish

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  publish:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "20"
      - run: npm install -g spandrel
      - name: Publish graph
        run: |
          REPO="\${GITHUB_REPOSITORY##*/}"
          spandrel publish . --out _site --base "/\${REPO}/"
      - uses: actions/upload-pages-artifact@v3
        with:
          path: _site
      - id: deployment
        uses: actions/deploy-pages@v4
`;
