import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { GraphStore } from "../storage/graph-store.js";
import type { AccessPolicy } from "../access/policy.js";
import { accessLevelAtLeast } from "../access/policy.js";
import type { Actor, AccessLevel, ShapedNode } from "../access/types.js";
import { shapeWarnings } from "../access/warnings.js";
import {
  resolveNode,
  resolveContext,
  resolveReferences,
  resolveSearch,
  resolveNavigate,
  resolveGraph,
  MAX_GRAPH_DEPTH,
  type RichReference,
  type SearchResult,
} from "../graph-ops.js";
import {
  createThing,
  updateThing,
  resolveSourcePath,
} from "./writer.js";
import { recompileNode } from "../compiler/compiler.js";
import { moveThing, deleteThingWithReferrers } from "./mutations.js";
import { storeToGraph } from "../storage/store-to-graph.js";
import { stripNulls } from "./strip-nulls.js";
import type { HistoryEntry, SpandrelEdge } from "../compiler/types.js";
import type { DecisionProvider } from "../traversal/decision-provider.js";
import { collectContext, type ContextPack } from "../traversal/collect-context.js";
import { fitPack } from "../traversal/fit-pack.js";
import { packToYaml } from "../traversal/agent-view.js";

export interface McpServerOptions {
  store: GraphStore;
  policy: AccessPolicy;
  /** Inbound actor; defaults to anonymous when not supplied. */
  actor?: Actor;
  /** Filesystem root — required for the three write tools. */
  rootDir?: string;
  /** Optional git history accessor for the `get_history` tool. */
  getHistory?: (rootDir: string, nodePath: string) => Promise<HistoryEntry[]>;
  /**
   * Optional System One decision provider (e.g. Jev). When supplied, registers
   * the `collect_context` tool alongside the standard read-only tools.
   */
  decisionProvider?: DecisionProvider;
}

/** Body budget that leaves room for edges and coverage under `MAX_PACK_CHARS`. */
const MAX_MCP_PACK_TOKENS = 8_000;

const ANONYMOUS_ACTOR: Actor = { tier: "anonymous" };

export interface BuildInstructionsOptions {
  hasCollectContext?: boolean;
}

export async function buildInstructions(
  graph?: GraphStore,
  opts?: BuildInstructionsOptions,
): Promise<string> {
  const root = graph ? await graph.getNode("/") : undefined;
  const name = root?.name ?? "Knowledge Graph";
  const description = root?.description ?? "";
  const nodeCount = graph?.nodeCount ?? 0;
  const edgeCount = graph ? (await graph.getEdges({ type: "link" })).length : 0;

  const collections: string[] = [];
  if (root && graph) {
    const childMap = await graph.getNodes(root.children);
    for (const childPath of root.children) {
      const child = childMap.get(childPath);
      if (child) {
        collections.push(`${child.name} (${childPath})`);
      }
    }
  }

  const collectionsLine = collections.length > 0
    ? `\nCollections: ${collections.join(", ")}.`
    : "";

  // With collect_context, it is the first move; without it, context("/") is.
  const firstSteps = opts?.hasCollectContext
    ? `- Call collect_context first for most questions: pass the question as goal and start at "/" (or the most specific path you already know). One call returns the nodes that best answer it with their content, the other candidates it found, the links pointing at each node, and what was checked. Use the other tools only for what the pack leaves open.
- To browse rather than answer a question, start with context("/") and follow edges.`
    : `- Start with context("/") to orient. Follow edges to discover content.`;

  return `Spandrel is a structured knowledge graph: "${name}" — ${description}
${nodeCount} nodes, ${edgeCount} typed edges.${collectionsLine}

How to use:
${firstSteps}
- Use context() for traversal and relationship questions — answers live in edges, not keyword matches.
- Use search() as a fallback when you don't know where to start. Search matches node names, descriptions, and bodies, plus link types and link descriptions — but it ranks keywords, it does not follow relationships.
- For "who owns X" or "what connects to Y", use get_references() or context() — not search.

When to use: Consult this graph proactively for questions about ${collections.length > 0 ? collections.map(c => c.replace(/ \(.*/, "").toLowerCase()).join(", ") : "the domain it covers"}.`;
}

/**
 * Run the default keyword-search behaviour against an AccessPolicy-shaped
 * graph. Hosts that register their own `search` tool (e.g. to layer vector
 * search on top for paid tiers) can call this to fall through to keyword
 * behaviour when the caller is on a lower tier.
 *
 * Access gating happens inside `resolveSearch`: results need `description`,
 * body matches and snippets need `content`, and edge matches need the far
 * endpoint at `exists` or higher.
 */
export async function runKeywordSearch(
  store: GraphStore,
  policy: AccessPolicy,
  actor: Actor,
  args: { query: string; path?: string }
): Promise<SearchResult[]> {
  return resolveSearch(store, args.query, args.path, { policy, actor });
}

export interface RegisterReadOnlyToolsOptions {
  /**
   * When true, skip registering the default keyword `search` tool. Hosts that
   * want to provide their own search implementation (e.g. vector search on a
   * paid tier) can pass `{ skipSearch: true }` and then register their own
   * `search` tool directly on the server after this call. This is the
   * supported extension point; do not reach into `server._registeredTools`.
   */
  skipSearch?: boolean;
}

export async function createMcpServer(options: McpServerOptions): Promise<McpServer> {
  const server = new McpServer(
    { name: "spandrel", version: "0.1.0" },
    {
      instructions: await buildInstructions(options.store, {
        hasCollectContext: Boolean(options.decisionProvider),
      }),
    },
  );

  registerReadOnlyTools(server, options);
  if (options.rootDir) {
    registerWriteTools(server, options);
  }
  return server;
}

export async function startMcpServer(options: McpServerOptions): Promise<void> {
  const server = await createMcpServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// --- Helpers shared by tools ---------------------------------------------

interface BoundContext {
  store: GraphStore;
  policy: AccessPolicy;
  actor: Actor;
}

function bind(opts: McpServerOptions): BoundContext {
  return {
    store: opts.store,
    policy: opts.policy,
    actor: opts.actor ?? ANONYMOUS_ACTOR,
  };
}

async function filterReadable<T extends { path: string }>(
  store: GraphStore,
  policy: AccessPolicy,
  actor: Actor,
  items: T[],
  minLevel: AccessLevel = "exists"
): Promise<T[]> {
  const nodeMap = await store.getNodes(items.map((i) => i.path));
  return items.filter((item) => {
    const n = nodeMap.get(item.path);
    const level = policy.resolveLevel(actor, item.path, n?.frontmatter ?? {});
    return accessLevelAtLeast(level, minLevel);
  });
}

/** Resolve the actor's level on each path (with node frontmatter for deny rules). */
async function levelsFor(ctx: BoundContext, paths: string[]): Promise<Map<string, AccessLevel>> {
  const unique = Array.from(new Set(paths));
  const nodeMap = await ctx.store.getNodes(unique);
  const levels = new Map<string, AccessLevel>();
  for (const p of unique) {
    levels.set(p, ctx.policy.resolveLevel(ctx.actor, p, nodeMap.get(p)?.frontmatter ?? {}));
  }
  return levels;
}

/** Inline `[text](/path)` body links compile to link edges with this type. */
const MENTIONS = "mentions";

/**
 * Most incoming link entries `context` and `get_node` return inline. The
 * full list is always available from `get_references(path, "incoming")`.
 */
const INCOMING_LINK_CAP = 20;

type LinkDirection = "outgoing" | "incoming";

interface LinkRuleOptions {
  /** The node whose links are being listed. */
  nodePath: string;
  /** The actor's level on that node. */
  nodeLevel: AccessLevel;
  /**
   * Whether outgoing `mentions` may be listed at all. False when the
   * node's body is in the same response — the mentions are already there.
   */
  outgoingMentions: boolean;
  /** Collapse a `mentions` entry when a declared link to the same neighbour exists. */
  dedupe: boolean;
}

/**
 * Apply the MCP link-visibility rules to a list of link entries and return
 * each surviving entry with the actor's level on its far endpoint.
 *
 * - The far endpoint must be at least `exists`.
 * - A `mentions` edge is derived from its source's body, so it is visible
 *   only to an actor who can read that body (≥ content on the source).
 *   Outgoing mentions are additionally suppressed when `outgoingMentions`
 *   is false (the body is already in the response).
 * - With `dedupe`, a `mentions` entry is dropped when a declared link to
 *   the same neighbour in the same direction is listed, and repeated
 *   mentions of one neighbour collapse to the first. Declared links are
 *   never dropped.
 */
async function applyLinkRules<T>(
  ctx: BoundContext,
  items: T[],
  key: (item: T) => { path: string; linkType: string | null; direction: LinkDirection },
  opts: LinkRuleOptions
): Promise<Array<{ item: T; level: AccessLevel }>> {
  const levels = await levelsFor(ctx, items.map((i) => key(i).path));

  const visible: Array<{ item: T; level: AccessLevel }> = [];
  for (const item of items) {
    const { path: p, linkType, direction } = key(item);
    const level = levels.get(p) ?? "none";
    // Access: the policy's edge rule (endpoint visibility, and for the
    // reference policy the body-derived mentions rule). Routing through
    // shapeEdge lets a stricter custom policy apply here as on REST.
    const edge: SpandrelEdge =
      direction === "outgoing"
        ? { from: opts.nodePath, to: p, type: "link", linkType: linkType ?? undefined }
        : { from: p, to: opts.nodePath, type: "link", linkType: linkType ?? undefined };
    const shaped =
      direction === "outgoing"
        ? ctx.policy.shapeEdge(edge, opts.nodeLevel, level)
        : ctx.policy.shapeEdge(edge, level, opts.nodeLevel);
    if (!shaped) continue;
    // Presentation: outgoing mentions are omitted when the body is in the
    // same response.
    if (linkType === MENTIONS && direction === "outgoing" && !opts.outgoingMentions) continue;
    visible.push({ item, level });
  }
  if (!opts.dedupe) return visible;

  const declared = new Set<string>();
  for (const v of visible) {
    const k = key(v.item);
    if (k.linkType !== MENTIONS) declared.add(`${k.direction}\u0000${k.path}`);
  }
  const mentioned = new Set<string>();
  return visible.filter((v) => {
    const k = key(v.item);
    if (k.linkType !== MENTIONS) return true;
    const pair = `${k.direction}\u0000${k.path}`;
    if (declared.has(pair) || mentioned.has(pair)) return false;
    mentioned.add(pair);
    return true;
  });
}

/**
 * Cap an incoming list: declared links before mentions, then stable by
 * neighbour path. Returns the kept entries and the pre-cap total.
 */
function capIncoming<T>(
  items: T[],
  key: (item: T) => { path: string; linkType: string | null }
): { items: T[]; total: number } {
  const rank = (t: T) => (key(t).linkType === MENTIONS ? 1 : 0);
  const sorted = [...items].sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    const pa = key(a).path;
    const pb = key(b).path;
    return pa < pb ? -1 : pa > pb ? 1 : 0;
  });
  return { items: sorted.slice(0, INCOMING_LINK_CAP), total: items.length };
}

/**
 * A context link entry: the neighbour's address and name plus the edge's
 * own type and description. The neighbour's node description is omitted —
 * it is one context() call away and repeating it per edge dominated
 * response size on real graphs.
 */
function slimReference(r: RichReference): Omit<RichReference, "description"> {
  return {
    path: r.path,
    name: r.name,
    linkType: r.linkType,
    linkDescription: r.linkDescription,
    direction: r.direction,
  };
}

/**
 * Self-describing truncation markers for a capped incoming list. Returns
 * `{ <prefix>Omitted, <prefix>More }` only when entries were cut, and an
 * empty object otherwise so the fields are absent from the response.
 */
function truncationFields(
  prefix: "incoming" | "referencedBy",
  nodePath: string,
  kept: number,
  total: number
): Record<string, number | string> {
  if (total <= kept) return {};
  const quoted = nodePath.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  return {
    [`${prefix}Omitted`]: total - kept,
    [`${prefix}More`]: `get_references('${quoted}', 'incoming')`,
  };
}

/**
 * Shape node summaries by each node's level: a node the actor sees only at
 * `exists` is reduced to `{ path, name }` (AccessPolicy.shapeNode's exists
 * shape — no description, type, depth, or child paths). A summary's own
 * `children` path list keeps only paths the actor can see (≥ exists).
 */
async function shapeChildren<T extends { path: string; name: string; children?: string[] }>(
  ctx: BoundContext,
  children: T[]
): Promise<T[]> {
  const levels = await levelsFor(ctx, [
    ...children.map((c) => c.path),
    ...children.flatMap((c) => c.children ?? []),
  ]);
  const visible = (p: string) => accessLevelAtLeast(levels.get(p) ?? "none", "exists");
  return children.map((c) => {
    if (!accessLevelAtLeast(levels.get(c.path) ?? "none", "description")) {
      return { path: c.path, name: c.name } as unknown as T;
    }
    return c.children ? { ...c, children: c.children.filter(visible) } : c;
  });
}

function asTextResult(value: unknown): { content: Array<{ type: "text"; text: string }> } {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(stripNulls(value), null, 2) }],
  };
}

// --- Read-only tools -----------------------------------------------------

export function registerReadOnlyTools(
  server: McpServer,
  options: McpServerOptions,
  registerOpts: RegisterReadOnlyToolsOptions = {}
): void {
  const ctx = bind(options);

  server.tool(
    "get_node",
    "Returns a node's metadata, children, and links. Use depth to preview children. Names and descriptions at each level tell you whether to go deeper. links lists declared links plus inline body links (linkType 'mentions') when content is not included; with includeContent=true the inline links are in the content instead. referencedBy is capped at 20 (declared links first); referencedByTotal is the full count; when the list was cut, referencedByOmitted gives how many were left out and referencedByMore gives the exact get_references call for the complete list.",
    {
      path: z.string().describe("Path to the node (e.g. '/' or '/clients/acme')"),
      depth: z.number().optional().describe("How many levels of children to include"),
      includeContent: z.boolean().optional().describe("Include the full markdown content inline"),
    },
    async ({ path: nodePath, depth, includeContent }) => {
      const node = await ctx.store.getNode(nodePath);
      if (!node) return asTextResult(null);

      const level = ctx.policy.resolveLevel(ctx.actor, nodePath, node.frontmatter);
      if (level === "none") return asTextResult(null);
      // `exists` reveals path + name only (AccessPolicy.shapeNode).
      if (!accessLevelAtLeast(level, "description")) {
        return asTextResult({ path: node.path, name: node.name });
      }

      const wantContent = !!includeContent && accessLevelAtLeast(level, "content");
      const result = await resolveNode(ctx.store, nodePath, depth, wantContent);
      if (!result) return asTextResult(null);

      // Filter children + links + backlinks by visibility. Outgoing
      // mentions are listed only when the body is not in this response.
      result.children = await shapeChildren(
        ctx,
        await filterReadable(ctx.store, ctx.policy, ctx.actor, result.children)
      );
      const linkKey = (dir: LinkDirection) => (l: { to: string; type: string | null }) => ({
        path: l.to,
        linkType: l.type,
        direction: dir,
      });
      result.links = (
        await applyLinkRules(ctx, result.links, linkKey("outgoing"), {
          nodePath,
          nodeLevel: level,
          outgoingMentions: !wantContent,
          dedupe: true,
        })
      ).map((v) => v.item);
      const incoming = capIncoming(
        (
          await applyLinkRules(ctx, result.referencedBy, linkKey("incoming"), {
            nodePath,
          nodeLevel: level,
            outgoingMentions: false,
            dedupe: true,
          })
        ).map((v) => v.item),
        linkKey("incoming")
      );
      result.referencedBy = incoming.items;
      let referencedByTotal = incoming.total;

      // Strip fields the actor's level doesn't permit: `exists` reveals
      // path + name only; created/updated/author need `content` (as REST).
      const canDescribe = accessLevelAtLeast(level, "description");
      const canRead = accessLevelAtLeast(level, "content");
      const referencedBy = canDescribe ? result.referencedBy : [];
      if (!canDescribe) referencedByTotal = 0;
      return asTextResult({
        path: result.path,
        name: result.name,
        description: canDescribe ? result.description : "",
        nodeType: canDescribe ? result.nodeType : null,
        depth: canDescribe ? result.depth : null,
        parent: canDescribe ? result.parent : null,
        children: canDescribe ? result.children : [],
        links: canDescribe ? result.links : [],
        referencedBy,
        referencedByTotal,
        ...truncationFields("referencedBy", nodePath, referencedBy.length, referencedByTotal),
        content: canRead ? result.content : null,
        created: canRead ? result.created : null,
        updated: canRead ? result.updated : null,
        author: canRead ? result.author : null,
      });
    }
  );

  server.tool(
    "get_content",
    "Returns the markdown body of a node without structural metadata.",
    {
      path: z.string().describe("Path to the node"),
    },
    async ({ path: nodePath }) => {
      const node = await ctx.store.getNode(nodePath);
      if (!node) {
        return { content: [{ type: "text" as const, text: "Node not found" }] };
      }
      const level = ctx.policy.resolveLevel(ctx.actor, nodePath, node.frontmatter);
      if (!accessLevelAtLeast(level, "content")) {
        return { content: [{ type: "text" as const, text: "Node not found" }] };
      }
      return { content: [{ type: "text" as const, text: node.content }] };
    }
  );

  server.tool(
    "context",
    "Full node context in one call: content, children, outgoing links, and incoming backlinks. Start at '/' and follow edges to discover answers. Each link entry gives the neighbour's path and name plus the edge's linkType and linkDescription; call context() on a path for the neighbour itself. Markdown links in content like [text](/some/path) use graph paths you can pass straight to context(); those inline links are not repeated in outgoing. incoming is capped at 20 (declared links first); incomingTotal is the full count; when the list was cut, incomingOmitted gives how many were left out and incomingMore gives the exact get_references call for the complete list. Companion documents (DESIGN, SKILL, AGENT, README, CLAUDE, AGENTS) are excluded by default; pass includeNonNavigable=true to surface them.",
    {
      path: z.string().describe("Path to the node"),
      includeNonNavigable: z
        .boolean()
        .optional()
        .describe(
          "Include non-navigable nodes (companion documents) in child listings. Default false."
        ),
    },
    async ({ path: nodePath, includeNonNavigable }) => {
      const node = await ctx.store.getNode(nodePath);
      if (!node) return asTextResult(null);

      const level = ctx.policy.resolveLevel(ctx.actor, nodePath, node.frontmatter);
      if (level === "none") return asTextResult(null);
      // `exists` reveals path + name only (AccessPolicy.shapeNode).
      if (!accessLevelAtLeast(level, "description")) {
        return asTextResult({ path: node.path, name: node.name });
      }

      const result = await resolveContext(ctx.store, nodePath, {
        includeNonNavigable: includeNonNavigable ?? false,
      });
      if (!result) return asTextResult(null);

      const children = await shapeChildren(
        ctx,
        await filterReadable(ctx.store, ctx.policy, ctx.actor, result.children)
      );
      const refKey = (r: Pick<RichReference, "path" | "linkType" | "direction">) => ({
        path: r.path,
        linkType: r.linkType,
        direction: r.direction,
      });
      // The body is always in a context response (or withheld from the
      // actor entirely), so outgoing mentions are never listed here.
      const outgoing = (
        await applyLinkRules(ctx, result.outgoing, refKey, {
          nodePath,
          nodeLevel: level,
          outgoingMentions: false,
          dedupe: true,
        })
      ).map((v) => slimReference(v.item));
      const incoming = capIncoming(
        (
          await applyLinkRules(ctx, result.incoming, refKey, {
            nodePath,
          nodeLevel: level,
            outgoingMentions: false,
            dedupe: true,
          })
        ).map((v) => slimReference(v.item)),
        refKey
      );

      // `exists` reveals path + name only; created/updated/author need
      // `content` (matches REST's shapeNodeAsJson).
      const canDescribe = accessLevelAtLeast(level, "description");
      const canRead = accessLevelAtLeast(level, "content");
      return asTextResult({
        path: result.path,
        name: result.name,
        description: canDescribe ? result.description : "",
        nodeType: canDescribe ? result.nodeType : null,
        depth: canDescribe ? result.depth : null,
        parent: canDescribe ? result.parent : null,
        content: canRead ? result.content : null,
        children: canDescribe ? children : [],
        outgoing: canDescribe ? outgoing : [],
        incoming: canDescribe ? incoming.items : [],
        incomingTotal: canDescribe ? incoming.total : 0,
        ...(canDescribe
          ? truncationFields("incoming", nodePath, incoming.items.length, incoming.total)
          : {}),
        created: canRead ? result.created : null,
        updated: canRead ? result.updated : null,
        author: canRead ? result.author : null,
      });
    }
  );

  server.tool(
    "get_references",
    "Returns typed link edges for a node — who owns what, what connects where — with each neighbour's name and description. Uncapped: use it for the full incoming list when context() reports incomingTotal above what it listed. Direction: outgoing (default), incoming, or both.",
    {
      path: z.string().describe("Path to the node"),
      direction: z.enum(["outgoing", "incoming", "both"]).optional().describe("Which direction of links to return"),
    },
    async ({ path: nodePath, direction }) => {
      const node = await ctx.store.getNode(nodePath);
      const level = ctx.policy.resolveLevel(ctx.actor, nodePath, node?.frontmatter ?? {});
      if (!accessLevelAtLeast(level, "description")) return asTextResult([]);

      const refs = await resolveReferences(ctx.store, nodePath, direction ?? "outgoing");
      const visible = await applyLinkRules(
        ctx,
        refs,
        (r) => ({ path: r.path, linkType: r.linkType, direction: r.direction }),
        { nodePath, nodeLevel: level, outgoingMentions: true, dedupe: false }
      );
      // Far endpoints the actor sees only at `exists` keep path + name but
      // not their description (matches REST's NodeReference shaping).
      return asTextResult(
        visible.map(({ item, level: farLevel }) =>
          accessLevelAtLeast(farLevel, "description") ? item : { ...item, description: "" }
        )
      );
    }
  );

  if (!registerOpts.skipSearch) {
    server.tool(
      "search",
      "Keyword search across node text and edge metadata. Use ONLY for discovery — when you don't know where to look. For relationship or structural questions ('what links to X', 'who owns Y', 'what's under /clients'), prefer context() or get_references() — answers live in edges, not keyword matches. Follow any search hit with context() on the result path to get the full picture.",
      {
        query: z.string().describe("Search query string"),
        path: z.string().optional().describe("Scope search to this subtree path"),
      },
      async ({ query: q, path: scopePath }) => {
        const results = await runKeywordSearch(ctx.store, ctx.policy, ctx.actor, { query: q, path: scopePath });
        return asTextResult(results);
      }
    );
  }

  server.tool(
    "navigate",
    "Filtered one-hop traversal: returns children and linked nodes, optionally narrowed by keyword or edge type (e.g. 'owns_client'). Call repeatedly to walk the graph. Companion documents are excluded by default; pass includeNonNavigable=true to surface them.",
    {
      path: z.string().describe("Starting node path (e.g. '/' or '/clients')"),
      keyword: z.string().optional().describe("Filter neighbors by keyword (matches name, description, or edge description)"),
      edgeType: z.string().optional().describe("Filter to edges of this type only (e.g. 'owns_client', 'leads_execution')"),
      includeNonNavigable: z
        .boolean()
        .optional()
        .describe("Include non-navigable nodes (companion documents) as neighbors. Default false."),
    },
    async ({ path: nodePath, keyword, edgeType, includeNonNavigable }) => {
      const node = await ctx.store.getNode(nodePath);
      const level = ctx.policy.resolveLevel(ctx.actor, nodePath, node?.frontmatter ?? {});
      if (!accessLevelAtLeast(level, "description")) return asTextResult(null);

      // Mentions are body-derived: an outgoing mention needs ≥ content on
      // this node, an incoming one ≥ content on its source. Filter edges
      // before resolveNavigate de-duplicates neighbours so a hidden
      // mention never shadows a visible declared link.
      // Gate edges through the policy's shapeEdge before resolveNavigate
      // de-duplicates neighbours, so a hidden edge never shadows a visible
      // one to the same neighbour. Keyword matching may only use a
      // neighbour's description when the actor can read it.
      const inEdges = await ctx.store.getEdges({ to: nodePath, type: "link" });
      const outEdges = await ctx.store.getEdges({ from: nodePath, type: "link" });
      const nearLevels = await levelsFor(ctx, [
        ...(node?.children ?? []),
        ...inEdges.map((e) => e.from),
        ...outEdges.map((e) => e.to),
      ]);
      const levelOf = (p: string): AccessLevel => (p === nodePath ? level : nearLevels.get(p) ?? "none");
      const result = await resolveNavigate(ctx.store, nodePath, keyword, edgeType, {
        includeNonNavigable: includeNonNavigable ?? false,
        edgeFilter: (edge) =>
          ctx.policy.shapeEdge(
            { ...edge, type: "link" } as SpandrelEdge,
            levelOf(edge.from),
            levelOf(edge.to)
          ) !== null,
        canMatchDescription: (p) => accessLevelAtLeast(levelOf(p), "description"),
      });
      if (!result) return asTextResult(null);

      const readable = await filterReadable(ctx.store, ctx.policy, ctx.actor, result.neighbors);
      const levels = await levelsFor(ctx, readable.map((n) => n.path));
      // Linked neighbours carry the edge's description, not the neighbour's
      // own; children keep theirs (unless the actor sees them only at exists).
      // An exists-level neighbour also loses its nodeType (path + name only).
      const neighbors = readable.map((n) => {
        const edge = { relation: n.relation, linkType: n.linkType, linkDescription: n.linkDescription };
        if (!accessLevelAtLeast(levels.get(n.path) ?? "none", "description")) {
          return { path: n.path, name: n.name, ...edge };
        }
        const description = n.relation === "child" ? n.description : "";
        return { path: n.path, name: n.name, description, nodeType: n.nodeType, ...edge };
      });
      return asTextResult({ ...result, neighbors });
    }
  );

  server.tool(
    "get_graph",
    "Dumps all nodes and edges in a subtree. Can be large — use context() or navigate() to explore incrementally instead.",
    {
      path: z.string().optional().describe("Root path (defaults to '/')"),
      depth: z.number().optional().describe("How many levels deep"),
    },
    async ({ path: nodePath, depth }) => {
      const requestedDepth = depth ?? MAX_GRAPH_DEPTH;
      if (requestedDepth > MAX_GRAPH_DEPTH) {
        throw new Error(
          `Depth ${requestedDepth} exceeds maximum allowed depth of ${MAX_GRAPH_DEPTH}`
        );
      }

      const result = await resolveGraph(ctx.store, nodePath ?? "/", requestedDepth);
      const readable = await filterReadable(ctx.store, ctx.policy, ctx.actor, result.nodes);
      const visiblePaths = new Set(readable.map((n) => n.path));
      // exists-level nodes shrink to path + name; child path lists drop
      // invisible paths.
      const visibleNodes = await shapeChildren(ctx, readable);
      const levels = await levelsFor(ctx, Array.from(visiblePaths));
      // Endpoint visibility plus the body-derived mentions rule (shapeEdge).
      const visibleEdges = result.edges.filter(
        (e) =>
          visiblePaths.has(e.from) &&
          visiblePaths.has(e.to) &&
          ctx.policy.shapeEdge(e, levels.get(e.from) ?? "none", levels.get(e.to) ?? "none") !== null
      );
      return asTextResult({ nodes: visibleNodes, edges: visibleEdges });
    }
  );

  server.tool(
    "validate",
    "Returns warnings: broken links, missing descriptions, unlisted children.",
    {
      path: z.string().optional().describe("Scope validation to a subtree"),
    },
    async ({ path: nodePath }) => {
      const warnings = await ctx.store.getWarnings();
      // Levels resolve with each node's frontmatter so metadata deny rules
      // apply; every warning needs `content` on its own node.
      const levels = await levelsFor(ctx, [
        ...(nodePath ? [nodePath] : []),
        ...warnings.map((w) => w.path),
      ]);
      const readable = (p: string) => accessLevelAtLeast(levels.get(p) ?? "none", "content");

      if (nodePath) {
        if (!readable(nodePath)) return asTextResult([]);
        return asTextResult(
          await shapeWarnings(
            ctx,
            warnings.filter(
              (w) => (w.path === nodePath || w.path.startsWith(nodePath + "/")) && readable(w.path)
            )
          )
        );
      }

      return asTextResult(await shapeWarnings(ctx, warnings.filter((w) => readable(w.path))));
    }
  );

  server.tool(
    "get_history",
    "Returns git history for a node.",
    {
      path: z.string().describe("Path to the node"),
    },
    async ({ path: nodePath }) => {
      const node = await ctx.store.getNode(nodePath);
      const level = ctx.policy.resolveLevel(ctx.actor, nodePath, node?.frontmatter ?? {});
      if (!accessLevelAtLeast(level, "content")) return asTextResult([]);

      if (options.getHistory && options.rootDir) {
        const entries = await options.getHistory(options.rootDir, nodePath);
        return asTextResult(entries);
      }
      return asTextResult([]);
    }
  );

  if (options.decisionProvider) {
    const decisionProvider = options.decisionProvider;
    server.tool(
      "collect_context",
      "Answer a question from the graph in one call: use this first, before context, search, or get_references. Pass the question as goal and start at '/' or the most specific path you know. A fast traversal model walks names, descriptions, and typed links from start, then reads the best candidates side by side. It returns YAML. nodes holds the one to three nodes that best answer the goal, with their content. candidates lists the other relevant nodes it found, best first, with descriptions: call get_content on one if you need its body. Each node lists the typed links pointing at it under incoming (where it is used): incoming.total is the full count, and when the list is shorter, incoming.more gives the one get_references call for the rest. edges holds the other typed links, one per line. answer_found: false means no candidate looked like it holds the answer, so no body was opened. A coverage field ending in _omitted or _dropped means the walk was partial: do not conclude something is absent without checking.",
      {
        start: z
          .array(z.string().min(1))
          .min(1)
          .describe("Starting node path(s), e.g. ['/clients/acme'] or ['/clients']"),
        goal: z
          .string()
          .min(1)
          .describe("What you need to know or accomplish from the graph"),
        maxHops: z
          .number()
          .int()
          .min(1)
          .max(6)
          .optional()
          .describe("Max traversal hops from start (default 3, max 6)"),
        maxNodes: z
          .number()
          .int()
          .min(1)
          .max(20)
          .optional()
          .describe("Max opened nodes in final pack (default 8, max 20)"),
        maxTokens: z
          .number()
          .int()
          .min(500)
          .optional()
          .describe("Approximate token budget for opened bodies (default and max 8000; larger values are capped so the result fits in one tool response)"),
        includeNonNavigable: z
          .boolean()
          .optional()
          .describe("Include non-navigable companion documents (default false)"),
      },
      async ({ start, goal, maxHops, maxNodes, maxTokens, includeNonNavigable }) => {
        try {
          const pack = await collectContext(ctx.store, ctx.policy, ctx.actor, decisionProvider, {
            start,
            goal,
            maxHops,
            maxNodes,
            maxTokens: Math.min(maxTokens ?? MAX_MCP_PACK_TOKENS, MAX_MCP_PACK_TOKENS),
            includeNonNavigable,
          });
          const serialize = (p: ContextPack) => packToYaml(p);
          return { content: [{ type: "text" as const, text: serialize(fitPack(pack, serialize)) }] };
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          return asTextResult({
            error: message,
            fallback: "Use context(), navigate(), get_content(), or search() directly.",
          });
        }
      }
    );
  }
}

// --- Write tools ---------------------------------------------------------

export function registerWriteTools(
  server: McpServer,
  options: McpServerOptions
): void {
  if (!options.rootDir) {
    throw new Error("registerWriteTools requires options.rootDir");
  }
  const rootDir: string = options.rootDir;
  const ctx = bind(options);

  async function executeMutation(thingPath: string, action: () => void) {
    if (!ctx.policy.canWrite(ctx.actor, thingPath)) {
      return { success: false, path: thingPath, message: "Write access denied", warnings: [] };
    }
    try {
      action();
      const { sourcePath } = resolveSourcePath(rootDir, thingPath);
      await recompileNode(ctx.store, rootDir, sourcePath);
      const warnings = await shapeWarnings(
        ctx,
        (await ctx.store.getWarnings()).filter((w) => w.path === thingPath || w.path.startsWith(thingPath + "/"))
      );
      return { success: true, path: thingPath, message: null, warnings };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return { success: false, path: thingPath, message, warnings: [] };
    }
  }

  server.tool(
    "create_thing",
    "Creates a new node with frontmatter and optional links. Parent path must already exist.",
    {
      path: z.string().describe("Path for the new Thing (e.g. '/clients/acme')"),
      name: z.string().describe("Name of the Thing"),
      description: z.string().describe("Description of the Thing"),
      content: z.string().optional().describe("Markdown body content"),
      links: z.array(z.object({
        to: z.string(),
        type: z.string().optional(),
        description: z.string().optional(),
      })).optional().describe("Links to other Things"),
      author: z.string().optional().describe("Author path or identifier"),
      tags: z.array(z.string()).optional().describe("Tags for categorization"),
    },
    async ({ path: thingPath, name, description, content, links, author, tags }) => {
      const result = await executeMutation(thingPath, () => {
        createThing(rootDir, thingPath, { name, description, content, links, author, tags });
      });
      return asTextResult(result);
    }
  );

  server.tool(
    "update_thing",
    "Updates a node. Only specified fields are changed; others are preserved.",
    {
      path: z.string().describe("Path to the Thing to update"),
      name: z.string().optional().describe("New name"),
      description: z.string().optional().describe("New description"),
      content: z.string().optional().describe("New markdown body content"),
      links: z.array(z.object({
        to: z.string(),
        type: z.string().optional(),
        description: z.string().optional(),
      })).optional().describe("Replace links (full replacement, not merge)"),
      author: z.string().optional().describe("New author"),
      tags: z.array(z.string()).optional().describe("Replace tags"),
    },
    async ({ path: thingPath, name, description, content, links, author, tags }) => {
      const result = await executeMutation(thingPath, () => {
        updateThing(rootDir, thingPath, { name, description, content, links, author, tags });
      });
      return asTextResult(result);
    }
  );

  server.tool(
    "delete_thing",
    "Deletes a node and its entire subtree. Refuses by default when inbound declared-link referrers exist; pass cascade='remove-link' to remove the dead link entries.",
    {
      path: z.string().describe("Path to the Thing to delete"),
      cascade: z.enum(["remove-link"]).optional().describe(
        "If set to 'remove-link', removes link entries pointing at this Thing from every referrer's frontmatter, then deletes.",
      ),
    },
    async ({ path: thingPath, cascade }) => {
      if (!ctx.policy.canWrite(ctx.actor, thingPath)) {
        return asTextResult({ success: false, path: thingPath, message: "Write access denied", warnings: [] });
      }
      try {
        // Resolve the source path before deletion so we can remove it from
        // the store after the filesystem operation completes. resolveSourcePath
        // checks disk — this must run before deleteThingWithReferrers removes it.
        const { sourcePath: deletedSourcePath } = resolveSourcePath(rootDir, thingPath);

        const graph = await storeToGraph(ctx.store);
        const deleteResult = deleteThingWithReferrers(rootDir, thingPath, graph, {
          cascade: cascade ?? "refuse",
        });

        // Recompile in order:
        // 1. Deleted node's source path — removes it from the store.
        // 2. Rewritten referrers — updates their link edges to remove the dead entry.
        await recompileNode(ctx.store, rootDir, deletedSourcePath);
        for (const fsPath of deleteResult.referrersRewritten) {
          await recompileNode(ctx.store, rootDir, fsPath);
        }

        const warnings = await shapeWarnings(
          ctx,
          (await ctx.store.getWarnings()).filter((w) => w.path === thingPath || w.path.startsWith(thingPath + "/"))
        );
        return asTextResult({
          success: true,
          path: thingPath,
          message: null,
          deleteResult,
          warnings,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return asTextResult({ success: false, path: thingPath, message, warnings: [] });
      }
    }
  );

  server.tool(
    "move_thing",
    "Renames or moves a Thing to a new path. Rewrites every referrer's declared frontmatter links. Inline markdown mentions are surfaced as warnings, not auto-rewritten.",
    {
      from: z.string().describe("Current path of the Thing"),
      to: z.string().describe("New path"),
    },
    async ({ from, to }) => {
      if (!ctx.policy.canWrite(ctx.actor, from)) {
        return asTextResult({ success: false, from, to, message: "Write access denied", warnings: [] });
      }
      if (!ctx.policy.canWrite(ctx.actor, to)) {
        return asTextResult({ success: false, from, to, message: "Write access denied on target path", warnings: [] });
      }
      try {
        // Resolve the old source path before the move so we can remove it from
        // the store after the filesystem rename completes. resolveSourcePath
        // checks disk — this must run before moveThing renames it.
        const { sourcePath: oldSourcePath } = resolveSourcePath(rootDir, from);

        const graph = await storeToGraph(ctx.store);
        const moveResult = moveThing(rootDir, from, to, graph);

        // Recompile in order:
        // 1. Old source path (now gone) — removes the old node from the store.
        // 2. New destination — adds the moved node under its new path.
        // 3. Rewritten referrers — updates their link edges.
        await recompileNode(ctx.store, rootDir, oldSourcePath);
        const { sourcePath: newSourcePath } = resolveSourcePath(rootDir, to);
        await recompileNode(ctx.store, rootDir, newSourcePath);
        for (const fsPath of moveResult.written) {
          await recompileNode(ctx.store, rootDir, fsPath);
        }

        const warnings = await shapeWarnings(
          ctx,
          (await ctx.store.getWarnings()).filter((w) => w.path === to || w.path.startsWith(to + "/"))
        );
        return asTextResult({
          success: true,
          from,
          to,
          message: null,
          moveResult,
          warnings,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return asTextResult({ success: false, from, to, message, warnings: [] });
      }
    }
  );
}

// Re-export ShapedNode for downstream consumers that build on this surface.
export type { ShapedNode };
