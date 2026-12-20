import fs from "node:fs";
import path from "node:path";
import type {
  SpandrelNode,
  SpandrelEdge,
  ValidationWarning,
  HistoryEntry,
  LinkTypeInfo,
} from "./types.js";
import type { GraphStore } from "../storage/graph-store.js";
import { InMemoryGraphStore } from "../storage/in-memory-graph-store.js";
import { matchCompanionFile, isCompanionFile } from "./companion-files.js";
import { INLINE_MENTION_LINK_TYPE, linksInText } from "../links/inline.js";
import { readDeclaredLinks, textIn } from "../links/declared.js";
import { parsePage, type PageFile } from "../page-file.js";
import { UnsafeDataError } from "../safe-data.js";
import { LEADS_OUTSIDE, realPathInside } from "../graph-folder.js";
import { loadLinksConfig } from "../links/config.js";
import type { LinkRegistry } from "../links/types.js";

/**
 * Strip fenced code blocks (```…```) and inline code spans (`…`) from
 * markdown so link extraction sees only prose. The patterns docs use
 * `[Acme](/clients/acme)` inside fenced examples to *illustrate* the link
 * syntax — those aren't real edges. Treat code spans the same way: a
 * literal `` `[label](/path)` `` in prose is documenting the syntax, not
 * declaring a relationship.
 */
function stripCodeFromMarkdown(content: string): string {
  return content
    // Strip fenced code blocks (```lang … ``` or ~~~ … ~~~). The closing
    // fence has to match the opening, but for our purposes the simple
    // non-greedy match is sufficient — markdown's own parser is more
    // permissive and we don't need perfect parity here.
    .replace(/```[\s\S]*?```/g, "")
    .replace(/~~~[\s\S]*?~~~/g, "")
    // Strip inline code spans (`…`). Greedy on backticks per CommonMark
    // (a span runs until a matching backtick run); single-backtick is
    // overwhelmingly the common form in our content.
    .replace(/`[^`\n]*`/g, "");
}

/** Folders that hold no pages. */
const SKIPPED_FOLDERS = new Set(["node_modules", "dist", "src"]);

/** Max file size in bytes — files larger than this are skipped with a warning */
export const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10MB

/** Max compile time per node in ms — nodes that take longer are skipped with a warning */
export const COMPILE_TIMEOUT_MS = 30_000; // 30 seconds

/**
 * Read and parse one page's file. Returns null when the page must be left out,
 * with a warning that says why: one bad file must not stop the rest of the graph.
 */
function readPage(rootDir: string, filePath: string, nodePath: string, warnings?: ValidationWarning[]): PageFile | null {
  const skip = (type: ValidationWarning["type"], reason: string): null => {
    const message = `Skipping ${filePath}: ${reason}`;
    if (warnings) warnings.push({ path: nodePath, type, message });
    else console.warn(`[spandrel] ${message}`);
    return null;
  };

  const startTime = Date.now();
  const realFile = realPathInside(rootDir, filePath);
  if (realFile === null) {
    const warning = outsideLink(filePath, nodePath);
    if (!warnings) return skip(warning.type, LEADS_OUTSIDE);
    warnings.push(warning);
    return null;
  }
  let raw: string;
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > MAX_FILE_SIZE_BYTES) {
      return skip("file_too_large", `file size ${stat.size} bytes exceeds ${MAX_FILE_SIZE_BYTES} byte limit`);
    }
    if (!stat.isFile()) return skip("invalid_frontmatter", "it is not a file");
    raw = fs.readFileSync(realFile, "utf-8");
  } catch (err) {
    return skip("invalid_frontmatter", `it cannot be opened (${(err as NodeJS.ErrnoException).code ?? "unknown error"})`);
  }

  let parsed: PageFile;
  try {
    parsed = parsePage(raw);
  } catch (err) {
    if (err instanceof UnsafeDataError) return skip("invalid_frontmatter", err.reason);
    return skip("invalid_frontmatter", `malformed frontmatter — ${err instanceof Error ? err.message : String(err)}`);
  }

  const elapsed = Date.now() - startTime;
  if (elapsed > COMPILE_TIMEOUT_MS) return skip("compile_timeout", `compile took ${elapsed}ms, exceeded ${COMPILE_TIMEOUT_MS}ms limit`);
  return parsed;
}

function outsideLink(filePath: string, nodePath: string): ValidationWarning {
  return {
    path: nodePath,
    type: "invalid_frontmatter",
    subkind: "outside_link",
    message: `[invalid_frontmatter.outside_link] Skipping ${filePath}: ${LEADS_OUTSIDE}`,
  };
}

/**
 * Linked folders and linked pages other than `index.md` are never followed.
 * Those that lead outside the graph are reported, since they cannot be meant
 * for it. A link that goes nowhere is no page, as before.
 */
function reportOutsideLinks(rootDir: string, dir: string, nodePath: string, warnings: ValidationWarning[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isSymbolicLink() || /^[._]/.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    const isPage = entry.name.toLowerCase().endsWith(".md");
    if (entry.name === "index.md" || realPathInside(rootDir, file) !== null) continue;
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat || (!isPage && (!stat.isDirectory() || SKIPPED_FOLDERS.has(entry.name)))) continue;
    const at = !isPage ? dirToNodePath(rootDir, file) : isCompanionFile(entry.name) ? companionFileToNodePath(nodePath, file) : leafFileToNodePath(rootDir, file);
    warnings.push(outsideLink(file, at));
  }
}

/** The fields of a page that are left out because their value is of a kind that cannot be used. */
function fieldsLeftOut({ frontmatter, kind }: SpandrelNode): string[] {
  const fields = ["name", "description", "author"].filter((f) => textIn(frontmatter[f]) === null);
  if (kind !== undefined && (frontmatter.kind ?? kind) !== kind) fields.push("kind");
  return [...fields.map((f) => `\`${f}\``), ...readDeclaredLinks(frontmatter.links).leftOut];
}

/**
 * Legacy export retained for backwards compatibility with any external code
 * that imported the skip list directly. Companion files now compile as
 * document nodes (see `./companion-files.ts`); the set still represents the
 * names that bypass leaf-node compilation, but the matching is case-
 * insensitive at the call site.
 *
 * @deprecated Use `isCompanionFile` from `./companion-files.js` instead.
 */
export const EXCLUDED_LEAF_MD_FILES = new Set([
  "design.md",
  "SKILL.md",
  "AGENT.md",
  "README.md",
]);

export async function compile(rootDir: string): Promise<GraphStore> {
  const nodes = new Map<string, SpandrelNode>();
  const edges: SpandrelEdge[] = [];
  const warnings: ValidationWarning[] = [];
  const linkRegistry = loadLinksConfig(rootDir);

  // Legacy advisory: graph still has /linkTypes/ Things from < 0.9.0?
  const legacyDir = path.join(rootDir, "linkTypes");
  const newConfig = path.join(rootDir, "_links", "config.yaml");
  if (fs.existsSync(legacyDir) && !fs.existsSync(newConfig)) {
    console.log(
      `[spandrel] Note: /linkTypes/ Things found, but link-type declarations now live in _links/config.yaml (see CHANGELOG for 0.9.0).`
    );
  }

  walkTree(rootDir, rootDir, nodes, edges, warnings);
  validate(nodes, edges, linkRegistry, warnings);

  const store = new InMemoryGraphStore();
  for (const node of nodes.values()) await store.setNode(node);
  await store.replaceEdges(edges);
  await store.replaceWarnings(warnings);

  const linkTypes = new Map<string, LinkTypeInfo>();
  for (const [stem, entry] of linkRegistry.types) {
    linkTypes.set(stem, { stem, ...entry });
  }
  await store.replaceLinkTypes(linkTypes);

  return store;
}

export async function recompileNode(
  store: GraphStore,
  rootDir: string,
  filePath: string
): Promise<void> {
  const nodePath = filePathToNodePath(rootDir, filePath);

  // Remove old node and its edges
  await store.deleteNode(nodePath);
  const edges = (await store.getEdges()).filter(
    (e) => e.from !== nodePath && e.to !== nodePath
  );

  // Re-parse if file still exists
  const compileWarnings: ValidationWarning[] = [];
  if (fs.existsSync(filePath)) {
    const basename = path.basename(filePath);
    let node: SpandrelNode | null = null;

    if (basename === "index.md") {
      const dir = path.dirname(filePath);
      node = parseNode(rootDir, dir, filePath, compileWarnings);
    } else if (isCompanionFile(basename)) {
      // Companion files live alongside a composite — the parent path is the
      // directory's node path, not the would-be leaf path.
      const dir = path.dirname(filePath);
      const parentNodePath = dirToNodePath(rootDir, dir);
      node = parseCompanionNode(rootDir, filePath, parentNodePath, compileWarnings);
    } else if (basename.toLowerCase().endsWith(".md")) {
      node = parseLeafNode(rootDir, filePath, compileWarnings);
    }

    if (node) {
      await store.setNode(node);
      extractEdges(node, edges);

      if (node.parent) {
        edges.push({
          from: node.parent,
          to: node.path,
          type: "hierarchy",
        });
      }
    }
  }

  await store.replaceEdges(edges);

  // Rebuild children lists
  await rebuildChildren(store);

  // Re-validate (merge compile warnings with validation warnings)
  const warnings: ValidationWarning[] = [...compileWarnings];
  const allNodes = new Map<string, SpandrelNode>();
  for (const node of await store.getAllNodes()) allNodes.set(node.path, node);
  const linkRegistry = loadLinksConfig(rootDir);
  validate(allNodes, await store.getEdges(), linkRegistry, warnings);
  await store.replaceWarnings(warnings);
}

function filePathToNodePath(rootDir: string, filePath: string): string {
  const basename = path.basename(filePath);
  const companionMatch = matchCompanionFile(basename);

  if (companionMatch) {
    // Companion files: parent dir's node path + uppercase canonical stem.
    const parentDir = path.dirname(filePath);
    const parentNodePath = dirToNodePath(rootDir, parentDir);
    return parentNodePath === "/"
      ? "/" + companionMatch.stem
      : parentNodePath + "/" + companionMatch.stem;
  }

  let rel = path.relative(rootDir, filePath);
  // Strip index.md from end (directory-based node)
  if (rel.endsWith(path.sep + "index.md") || rel === "index.md") {
    rel = rel.replace(/[/\\]?index\.md$/, "");
  } else if (rel.toLowerCase().endsWith(".md")) {
    // Leaf .md file — strip extension
    rel = rel.replace(/\.md$/i, "");
  }
  const nodePath = "/" + rel.split(path.sep).filter(Boolean).join("/");
  return nodePath === "/" ? "/" : nodePath;
}

function walkTree(
  rootDir: string,
  currentDir: string,
  nodes: Map<string, SpandrelNode>,
  edges: SpandrelEdge[],
  warnings: ValidationWarning[]
): void {
  const indexPath = findIndexMd(currentDir);
  const nodePath = dirToNodePath(rootDir, currentDir);

  if (indexPath) {
    const node = parseNode(rootDir, currentDir, indexPath, warnings);
    if (node) {
      nodes.set(node.path, node);
      extractEdges(node, edges);
    }
  } else if (nodePath !== "/") {
    // Directory without index.md — create a minimal node
    const children = getContentSubdirs(currentDir);
    const generatedDesc = children.length > 0
      ? `Contains: ${children.map((c) => path.basename(c)).join(", ")}`
      : "Empty directory";

    const node: SpandrelNode = {
      path: nodePath,
      name: path.basename(currentDir),
      description: generatedDesc,
      nodeType: children.length > 0 ? "composite" : "leaf",
      depth: nodePath.split("/").filter(Boolean).length,
      parent: parentPath(nodePath),
      children: [],
      content: "",
      frontmatter: {},
      created: null,
      updated: null,
      author: null,
    };
    nodes.set(node.path, node);

    warnings.push({
      path: nodePath,
      type: "missing_index",
      message: `Directory ${nodePath} has no index.md`,
    });
  }

  // Build hierarchy edge
  if (nodePath !== "/") {
    const parent = parentPath(nodePath);
    if (parent !== null) {
      edges.push({ from: parent, to: nodePath, type: "hierarchy" });
    }
  }

  // Recurse into subdirectories
  const subdirs = getContentSubdirs(currentDir);
  for (const subdir of subdirs) {
    walkTree(rootDir, subdir, nodes, edges, warnings);
  }

  // Process leaf .md files in this directory
  const leafFiles = getLeafMdFiles(currentDir);
  for (const leafFile of leafFiles) {
    const leafNode = parseLeafNode(rootDir, leafFile, warnings);
    if (!leafNode) continue;
    nodes.set(leafNode.path, leafNode);
    extractEdges(leafNode, edges);

    if (leafNode.parent !== null) {
      edges.push({ from: leafNode.parent, to: leafNode.path, type: "hierarchy" });
    }
  }

  // Process companion files in this directory — DESIGN.md, SKILL.md, etc.
  // become `kind: document, navigable: false` children of this composite.
  const companionFiles = getCompanionFiles(currentDir);
  for (const companionFile of companionFiles) {
    const companionNode = parseCompanionNode(rootDir, companionFile, nodePath, warnings);
    if (!companionNode) continue;
    nodes.set(companionNode.path, companionNode);
    extractEdges(companionNode, edges);
    edges.push({ from: nodePath, to: companionNode.path, type: "hierarchy" });
  }

  reportOutsideLinks(rootDir, currentDir, nodePath, warnings);

  // After recursion, set children on this node
  const node = nodes.get(nodePath);
  if (node) {
    const subdirChildren = subdirs.map((d) => dirToNodePath(rootDir, d));
    const leafChildren = leafFiles.map((f) => leafFileToNodePath(rootDir, f));
    const companionChildren = companionFiles.map((f) => companionFileToNodePath(nodePath, f));
    node.children = [...subdirChildren, ...leafChildren, ...companionChildren];
    if (node.children.length > 0) {
      node.nodeType = "composite";
    }
  }
}

/**
 * List companion files (DESIGN.md, SKILL.md, AGENT.md, README.md, CLAUDE.md,
 * AGENTS.md) in a directory — case-insensitive. Returned as absolute paths.
 */
function getCompanionFiles(dir: string): string[] {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && isCompanionFile(d.name))
    .map((d) => path.join(dir, d.name))
    .sort();
}

/**
 * Map a companion-file path to its graph path. The path segment is the
 * canonical uppercase stem regardless of the on-disk file's case, so paths
 * stay stable across the lowercase→uppercase migration.
 */
function companionFileToNodePath(parentNodePath: string, filePath: string): string {
  const basename = path.basename(filePath);
  const match = matchCompanionFile(basename);
  if (!match) {
    // Shouldn't reach here — getCompanionFiles already filtered. Keep safe fallback.
    return parentNodePath === "/" ? "/" + basename : parentNodePath + "/" + basename;
  }
  return parentNodePath === "/" ? "/" + match.stem : parentNodePath + "/" + match.stem;
}

function parseCompanionNode(
  rootDir: string,
  filePath: string,
  parentNodePath: string,
  warnings?: ValidationWarning[]
): SpandrelNode | null {
  const basename = path.basename(filePath);
  const match = matchCompanionFile(basename);
  if (!match) return null;

  const nodePath = companionFileToNodePath(parentNodePath, filePath);

  if (!match.isCanonical) {
    throw new Error(
      `Companion file ${path.relative(rootDir, filePath)} uses a deprecated lowercase form. Rename to ${match.stem}.md — lowercase support was removed in 0.6.0.`,
    );
  }

  const file = readPage(rootDir, filePath, nodePath, warnings);
  if (!file) return null;
  const { data, content } = file;

  // Defaults: companion files are documents and non-navigable. Frontmatter
  // can override (`navigable: true` to surface in default child listings,
  // `kind: node` to treat as regular content — unusual but allowed).
  const kind = data.kind === "node" ? "node" : "document";
  const navigable = data.navigable === undefined ? false : Boolean(data.navigable);

  // Default name: the canonical stem capitalized as a label, e.g.
  // "DESIGN" → "Design", "AGENTS" → "Agents". Frontmatter `name` wins.
  const fallbackName = match.stem.charAt(0) + match.stem.slice(1).toLowerCase();
  // Default description per filename — generic but better than empty.
  const fallbackDescription = defaultDescription(match.stem);

  return {
    path: nodePath,
    name: textIn(data.name) ?? fallbackName,
    description: textIn(data.description) ?? fallbackDescription,
    nodeType: "leaf",
    depth: nodePath === "/" ? 0 : nodePath.split("/").filter(Boolean).length,
    parent: parentNodePath,
    children: [],
    content: content.trim(),
    frontmatter: data,
    created: null,
    updated: null,
    author: textIn(data.author) ?? null,
    kind,
    navigable,
  };
}

function defaultDescription(stem: string): string {
  switch (stem) {
    case "DESIGN":
      return "Design and implementation notes for the containing node";
    case "SKILL":
      return "Agent-readable skill: traversal recipes for the containing node";
    case "AGENT":
      return "Agent-readable instructions for working with the containing node";
    case "AGENTS":
      return "Agent-readable instructions for working with the containing node";
    case "README":
      return "Human-readable orientation for the containing node";
    case "CLAUDE":
      return "Claude-Code agent instructions for working with the containing node";
    default:
      return "Companion document for the containing node";
  }
}

function findIndexMd(dir: string): string | null {
  const indexPath = path.join(dir, "index.md");
  if (fs.existsSync(indexPath)) return indexPath;
  // Check if dir itself is an index.md (for root)
  if (dir.endsWith("index.md") && fs.existsSync(dir)) return dir;
  return null;
}

function getContentSubdirs(dir: string): string[] {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(
      (d) =>
        d.isDirectory() &&
        !d.name.startsWith("_") &&
        !d.name.startsWith(".") &&
        !SKIPPED_FOLDERS.has(d.name)
    )
    .map((d) => path.join(dir, d.name))
    .sort();
}

function getLeafMdFiles(dir: string): string[] {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
  const subdirNames = new Set(
    fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
  );
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(
      (d) =>
        d.isFile() &&
        d.name.toLowerCase().endsWith(".md") &&
        d.name.toLowerCase() !== "index.md" &&
        !d.name.startsWith("_") &&
        !d.name.startsWith(".") &&
        !isCompanionFile(d.name) &&
        !subdirNames.has(d.name.replace(/\.md$/i, ""))
    )
    .map((d) => path.join(dir, d.name))
    .sort();
}

function leafFileToNodePath(rootDir: string, filePath: string): string {
  const rel = path.relative(rootDir, filePath);
  const withoutExt = rel.replace(/\.md$/, "");
  return "/" + withoutExt.split(path.sep).join("/");
}

function parseLeafNode(
  rootDir: string,
  filePath: string,
  warnings?: ValidationWarning[]
): SpandrelNode | null {
  const nodePath = leafFileToNodePath(rootDir, filePath);

  const file = readPage(rootDir, filePath, nodePath, warnings);
  if (!file) return null;
  const { data, content } = file;

  const stem = path.basename(filePath, ".md");
  return {
    path: nodePath,
    name: textIn(data.name) ?? stem,
    description: textIn(data.description) ?? "",
    nodeType: "leaf",
    depth: nodePath.split("/").filter(Boolean).length,
    parent: parentPath(nodePath),
    children: [],
    content: content.trim(),
    frontmatter: data,
    created: null,
    updated: null,
    author: textIn(data.author) ?? null,
  };
}

function dirToNodePath(rootDir: string, dir: string): string {
  const rel = path.relative(rootDir, dir);
  if (rel === "" || rel === ".") return "/";
  return "/" + rel.split(path.sep).join("/");
}

function parentPath(nodePath: string): string | null {
  if (nodePath === "/") return null;
  const parts = nodePath.split("/").filter(Boolean);
  if (parts.length <= 1) return "/";
  return "/" + parts.slice(0, -1).join("/");
}

function parseNode(
  rootDir: string,
  dir: string,
  indexPath: string,
  warnings?: ValidationWarning[]
): SpandrelNode | null {
  const nodePath = dirToNodePath(rootDir, dir);

  const file = readPage(rootDir, indexPath, nodePath, warnings);
  if (!file) return null;
  const { data, content } = file;

  const subdirs = getContentSubdirs(dir);
  return {
    path: nodePath,
    name: textIn(data.name) ?? path.basename(dir),
    description: textIn(data.description) ?? "",
    nodeType: subdirs.length > 0 ? "composite" : "leaf",
    depth: nodePath === "/" ? 0 : nodePath.split("/").filter(Boolean).length,
    parent: parentPath(nodePath),
    children: [], // filled in after recursion
    content: content.trim(),
    frontmatter: data,
    created: null, // filled in by git integration
    updated: null,
    author: textIn(data.author) ?? null,
  };
}

function extractEdges(node: SpandrelNode, edges: SpandrelEdge[]): void {
  // Link edges from frontmatter
  for (const { to, type, description } of readDeclaredLinks(node.frontmatter.links).links) {
    edges.push({ from: node.path, to, type: "link", linkType: type, description });
  }

  // Authored_by edge from author field
  if (node.author) {
    edges.push({
      from: node.path,
      to: node.author,
      type: "authored_by",
    });
  }

  // Inline markdown links to internal paths — typed as "mentions" to distinguish
  // from declared frontmatter links. Mentions are implicit prose references.
  // Skip fenced code blocks and inline code spans so illustrative examples
  // (`[Acme](/clients/acme)` inside ```…``` blocks) don't become real edges.
  const prose = stripCodeFromMarkdown(node.content);
  for (const { label, href } of linksInText(prose)) {
    if (href.startsWith("/")) {
      edges.push({
        from: node.path,
        to: href,
        type: "link",
        linkType: INLINE_MENTION_LINK_TYPE,
        description: label || undefined,
      });
    }
  }
}

async function rebuildChildren(store: GraphStore): Promise<void> {
  for (const node of await store.getAllNodes()) {
    node.children = [];
  }

  for (const edge of await store.getEdges({ type: "hierarchy" })) {
    const parent = await store.getNode(edge.from);
    if (parent && !parent.children.includes(edge.to)) {
      parent.children.push(edge.to);
    }
  }

  for (const node of await store.getAllNodes()) {
    node.nodeType = node.children.length > 0 ? "composite" : "leaf";
  }
}

/**
 * Emit `unknown_link_type` warnings for any linkType used on an edge but
 * absent from the registry's `types:` map, ONLY when `enforce: true`.
 *
 * Replaces the previous `/linkTypes/index.md` `enforce: strict | [list]`
 * mechanism. The list-mode is dropped — in a single-registry world a type
 * is either declared or it isn't.
 */
function emitUnknownLinkTypeWarnings(
  edges: SpandrelEdge[],
  registry: LinkRegistry,
  warnings: ValidationWarning[]
): void {
  if (!registry.enforce) return;
  const seen = new Set<string>();
  for (const edge of edges) {
    if (edge.type !== "link" || !edge.linkType) continue;
    if (edge.linkType === INLINE_MENTION_LINK_TYPE) continue; // Spandrel's own type
    if (registry.types.has(edge.linkType)) continue;
    const key = `${edge.from} ${edge.linkType}`;
    if (seen.has(key)) continue;
    seen.add(key);
    warnings.push({
      path: edge.from,
      type: "unknown_link_type",
      linkType: edge.linkType,
      message: `Link edge uses linkType "${edge.linkType}" which is not declared in _links/config.yaml. Add it to the registry, or use an existing type.`,
    });
  }
}

/**
 * Emit `underused_link_type` warnings for any linkType that appears in
 * the graph fewer than `registry.minUses` times. Reuse-discipline as a
 * quality lever — denoising is the actual GraphRAG-anti-pattern guardrail.
 *
 * Counts only types that ARE used. Declared-but-unused types are out of
 * scope (scaffolding ahead is allowed).
 */
function emitUnderusedLinkTypeWarnings(
  edges: SpandrelEdge[],
  registry: LinkRegistry,
  warnings: ValidationWarning[]
): void {
  if (registry.minUses <= 1) return;
  const counts = new Map<string, { count: number; samplePath: string }>();
  for (const edge of edges) {
    if (edge.type !== "link" || !edge.linkType) continue;
    if (edge.linkType === INLINE_MENTION_LINK_TYPE) continue; // Spandrel's own type
    const cur = counts.get(edge.linkType);
    if (cur) {
      cur.count++;
    } else {
      counts.set(edge.linkType, { count: 1, samplePath: edge.from });
    }
  }
  for (const [stem, { count, samplePath }] of counts) {
    if (count >= registry.minUses) continue;
    warnings.push({
      path: samplePath,
      type: "underused_link_type",
      linkType: stem,
      data: { uses: count },
      message: `Link type "${stem}" used ${count} time${count === 1 ? "" : "s"} across the graph (min_uses: ${registry.minUses}). Consider reusing an existing type or extending the registry.`,
    });
  }
}

function validate(
  nodes: Map<string, SpandrelNode>,
  edges: SpandrelEdge[],
  registry: LinkRegistry,
  warnings: ValidationWarning[]
): void {
  for (const node of nodes.values()) {
    const leftOut = fieldsLeftOut(node);
    if (leftOut.length > 0) {
      // Not the values: they may name pages the reader cannot see.
      const terms = leftOut.length > 10 ? [...leftOut.slice(0, 10), `${leftOut.length - 10} more`] : leftOut;
      warnings.push({
        path: node.path,
        type: "invalid_frontmatter",
        subkind: "ignored_fields",
        data: { terms },
        message: `[invalid_frontmatter.ignored_fields] Not used, because the value is of the wrong kind: ${terms.join(", ")}`,
      });
    }
    // Document nodes (companion files) have sensible default names and
    // descriptions derived from the filename; missing_name / missing_description
    // are author concerns for curated graph content, not for documents.
    if (node.kind === "document") continue;
    if (!node.frontmatter.name) {
      warnings.push({
        path: node.path,
        type: "missing_name",
        message: `Node ${node.path} is missing 'name' in frontmatter`,
      });
    }
    if (!node.description) {
      warnings.push({
        path: node.path,
        type: "missing_description",
        message: `Node ${node.path} is missing 'description' in frontmatter`,
      });
    }
  }

  // Check for broken links. Anchor fragments (`#section`) are stripped before
  // the path lookup — `[content-model/nodes](/content-model/nodes#anchor)`
  // resolves on the path; we don't yet validate fragments against headings.
  for (const edge of edges) {
    if (edge.type === "link") {
      if (edge.to.startsWith("http")) continue;
      const targetPath = edge.to.split("#", 1)[0];
      if (!nodes.has(targetPath)) {
        warnings.push({
          path: edge.from,
          type: "broken_link",
          relatedPath: edge.to,
          ...(edge.linkType && { linkType: edge.linkType }),
          message: `Node ${edge.from} links to ${edge.to} which does not exist`,
        });
      }
    }
  }

  emitUnknownLinkTypeWarnings(edges, registry, warnings);
  emitUnderusedLinkTypeWarnings(edges, registry, warnings);

  // Check for unlisted children. Skip `navigable: false` children — companion
  // documents (DESIGN, SKILL, etc.) and other intentionally non-navigable
  // nodes are by-design *not* part of the parent's surface, so requiring
  // them to be mentioned in the parent body inverts their purpose.
  for (const node of nodes.values()) {
    if (node.nodeType === "composite" && node.content) {
      for (const childPath of node.children) {
        const childNode = nodes.get(childPath);
        if (childNode) {
          if (childNode.navigable === false) continue;
          const childName = childNode.name;
          const childBasename = path.basename(childPath);
          // Check if the child is mentioned in the parent's content
          if (
            !node.content.includes(childPath) &&
            !node.content.includes(childName) &&
            !node.content.includes(childBasename)
          ) {
            warnings.push({
              path: node.path,
              type: "unlisted_child",
              relatedPath: childPath,
              message: `Node ${node.path} has child ${childPath} not mentioned in its content`,
            });
          }
        }
      }
    }
  }
}

/** Resolve a node path to its relative source file (index.md or leaf .md) */
export function resolveNodeSourceFile(rootDir: string, nodePath: string): string {
  if (nodePath === "/") return "index.md";
  const rel = nodePath.slice(1);
  const dirPath = rel + "/index.md";
  if (fs.existsSync(path.join(rootDir, dirPath))) return dirPath;
  return rel + ".md";
}

export async function addGitMetadata(
  store: GraphStore,
  rootDir: string
): Promise<void> {
  const { simpleGit } = await import("simple-git");
  const git = simpleGit(rootDir);

  const isRepo = await git.checkIsRepo().catch(() => false);
  if (!isRepo) return;

  for (const node of await store.getAllNodes()) {
    const filePath = resolveNodeSourceFile(rootDir, node.path);

    try {
      const log = await git.log({ file: filePath });
      if (log.all.length > 0) {
        node.created = log.all[log.all.length - 1].date;
        node.updated = log.all[0].date;
      }
    } catch {
      // File might not be tracked yet
    }
  }
}

export async function getHistory(
  rootDir: string,
  nodePath: string
): Promise<HistoryEntry[]> {
  const { simpleGit } = await import("simple-git");
  const git = simpleGit(rootDir);

  const isRepo = await git.checkIsRepo().catch(() => false);
  if (!isRepo) return [];

  const filePath = resolveNodeSourceFile(rootDir, nodePath);

  try {
    const log = await git.log({ file: filePath });
    return log.all.map((entry) => ({
      hash: entry.hash,
      date: entry.date,
      author: entry.author_name,
      message: entry.message,
    }));
  } catch {
    return [];
  }
}
