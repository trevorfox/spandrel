import fs from "node:fs";
import path from "node:path";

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
}

export interface InitResult {
  filesWritten: string[];
  alreadyInitialized: boolean;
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
export const BASELINE_LINK_TYPES: Array<{ stem: string; description: string }> = [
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

export function buildGraphReadme(name: string, description: string): string {
  return `# ${name}

${description}

## Quickstart

\`\`\`bash
spandrel dev .          # local viewer at http://localhost:4000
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
    `# Governance (both default off):\n` +
    `#   enforce: true       — warn on any type used in the graph but absent below\n` +
    `#   min_uses: N         — warn when a type appears in fewer than N edges\n` +
    `\n` +
    `enforce: false\n` +
    `min_uses: 0\n` +
    `\n` +
    `types:\n` +
    BASELINE_LINK_TYPES.map(
      (lt) => `  ${lt.stem}:\n    description: ${q(lt.description)}\n`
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
  write("README.md", buildGraphReadme(opts.name, opts.description));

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
