import type { SpandrelNode } from "./compiler/types.js";
import type { GraphStore } from "./storage/graph-store.js";
import type { AccessPolicy } from "./access/policy.js";
import { accessLevelAtLeast } from "./access/policy.js";
import type { AccessLevel, Actor } from "./access/types.js";

/**
 * Pure graph-traversal helpers shared by every wire surface (MCP, REST,
 * any other consumer). Operate on a GraphStore — no access shaping; the
 * caller applies AccessPolicy.shapeNode / shapeEdge to the results.
 *
 * Exception: `resolveSearch` accepts an optional `{ policy, actor }` and
 * gates matching itself, because *why* a node matched (name, body, edge)
 * determines what it may reveal and is lost once results are returned.
 *
 * Kept as plain async functions so each wire surface decides its own
 * response shape without re-implementing search ranking, pagination, or
 * backlink computation.
 */

// --- Pagination ----------------------------------------------------------

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
export const MAX_GRAPH_DEPTH = 10;
const QUERY_TIMEOUT_MS = 10_000;

export function encodeCursor(index: number): string {
  return Buffer.from(`i:${index}`).toString("base64");
}

export function decodeCursor(cursor: string): number {
  try {
    const decoded = Buffer.from(cursor, "base64").toString("utf-8");
    const m = decoded.match(/^i:(\d+)$/);
    return m ? parseInt(m[1], 10) : -1;
  } catch {
    return -1;
  }
}

export interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

export interface Page<T> {
  items: T[];
  pageInfo: PageInfo;
}

export function paginateList<T>(
  items: T[],
  first?: number | null,
  after?: string | null
): Page<T> {
  const pageSize = Math.min(first ?? DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
  const startIndex = after != null ? decodeCursor(after) + 1 : 0;
  const sliced = items.slice(startIndex, startIndex + pageSize);
  const hasNextPage = startIndex + pageSize < items.length;
  const endCursor = sliced.length > 0
    ? encodeCursor(startIndex + sliced.length - 1)
    : null;
  return { items: sliced, pageInfo: { hasNextPage, endCursor } };
}

// --- Reference resolution ------------------------------------------------

export interface OutgoingLink {
  to: string;
  type: string | null;
  description: string | null;
}

export async function getOutgoingLinks(
  store: GraphStore,
  nodePath: string
): Promise<OutgoingLink[]> {
  return (await store.getEdges({ from: nodePath, type: "link" })).map((e) => ({
    to: e.to,
    type: e.linkType ?? null,
    description: e.description ?? null,
  }));
}

export async function getIncomingLinks(
  store: GraphStore,
  nodePath: string
): Promise<OutgoingLink[]> {
  return (await store.getEdges({ to: nodePath, type: "link" })).map((e) => ({
    to: e.from,
    type: e.linkType ?? null,
    description: e.description ?? null,
  }));
}

export interface RichReference {
  path: string;
  name: string;
  description: string;
  linkType: string | null;
  linkDescription: string | null;
  direction: "outgoing" | "incoming";
}

export async function resolveReferences(
  store: GraphStore,
  nodePath: string,
  direction: "outgoing" | "incoming" | "both"
): Promise<RichReference[]> {
  const results: RichReference[] = [];

  if (direction === "outgoing" || direction === "both") {
    const outEdges = await store.getEdges({ from: nodePath, type: "link" });
    const targetMap = await store.getNodes(outEdges.map((e) => e.to));
    for (const edge of outEdges) {
      const target = targetMap.get(edge.to);
      results.push({
        path: edge.to,
        name: target?.name ?? edge.to,
        description: target?.description ?? "",
        linkType: edge.linkType ?? null,
        linkDescription: edge.description ?? null,
        direction: "outgoing",
      });
    }
  }

  if (direction === "incoming" || direction === "both") {
    const inEdges = await store.getEdges({ to: nodePath, type: "link" });
    const sourceMap = await store.getNodes(inEdges.map((e) => e.from));
    for (const edge of inEdges) {
      const source = sourceMap.get(edge.from);
      results.push({
        path: edge.from,
        name: source?.name ?? edge.from,
        description: source?.description ?? "",
        linkType: edge.linkType ?? null,
        linkDescription: edge.description ?? null,
        direction: "incoming",
      });
    }
  }

  return results;
}

// --- Node + children -----------------------------------------------------

export interface NodeSummary {
  path: string;
  name: string;
  description: string;
  nodeType: SpandrelNode["nodeType"];
  depth: number;
  children: string[];
}

/**
 * `navigable: false` nodes (companion documents) are excluded from default
 * traversal. Pass `includeNonNavigable: true` to surface them — useful for
 * search, full-graph views, and explicit "show me everything" requests.
 */
export interface ChildResolutionOptions {
  includeNonNavigable?: boolean;
}

/**
 * Returns true if a node should appear in default child listings. A node is
 * navigable unless it explicitly opts out via `navigable: false` frontmatter.
 */
export function isNavigable(node: SpandrelNode): boolean {
  return node.navigable !== false;
}

export async function resolveChildren(
  store: GraphStore,
  nodePath: string,
  depth: number,
  options: ChildResolutionOptions = {}
): Promise<NodeSummary[]> {
  const node = await store.getNode(nodePath);
  if (!node || depth <= 0) return [];

  const childMap = await store.getNodes(node.children);

  const results = await Promise.all(
    node.children.map(async (cp) => {
      const child = childMap.get(cp);
      if (!child) return null;

      // Filter non-navigable children unless explicitly requested.
      if (!options.includeNonNavigable && !isNavigable(child)) return null;

      const grandchildren =
        depth > 1 ? await resolveChildren(store, cp, depth - 1, options) : [];

      return {
        path: child.path,
        name: child.name,
        description: child.description,
        nodeType: child.nodeType,
        depth: child.depth,
        children:
          grandchildren.length > 0
            ? grandchildren.map((gc) => gc.path)
            : options.includeNonNavigable
              ? child.children
              : child.children.filter((cp2) => {
                  const c = childMap.get(cp2);
                  return c ? isNavigable(c) : true;
                }),
      };
    })
  );

  return results.filter(Boolean) as NodeSummary[];
}

export interface ResolvedNode {
  path: string;
  name: string;
  description: string;
  nodeType: SpandrelNode["nodeType"];
  depth: number;
  parent: string | null;
  children: NodeSummary[];
  links: OutgoingLink[];
  referencedBy: OutgoingLink[];
  content: string | null;
  created: string | null;
  updated: string | null;
  author: string | null;
}

export async function resolveNode(
  store: GraphStore,
  nodePath: string,
  depth?: number,
  includeContent?: boolean,
  options: ChildResolutionOptions = {}
): Promise<ResolvedNode | null> {
  const node = await store.getNode(nodePath);
  if (!node) return null;

  const links = await getOutgoingLinks(store, nodePath);
  const referencedBy = await getIncomingLinks(store, nodePath);

  let children: NodeSummary[];
  if (depth !== undefined && depth > 0) {
    children = await resolveChildren(store, nodePath, depth, options);
  } else {
    const childMap = await store.getNodes(node.children);
    children = node.children
      .map((cp) => {
        const child = childMap.get(cp);
        if (!child) return null;
        if (!options.includeNonNavigable && !isNavigable(child)) return null;
        return child
          ? {
              path: child.path,
              name: child.name,
              description: child.description,
              nodeType: child.nodeType,
              depth: child.depth,
              children: child.children,
            }
          : null;
      })
      .filter(Boolean) as NodeSummary[];
  }

  return {
    path: node.path,
    name: node.name,
    description: node.description,
    nodeType: node.nodeType,
    depth: node.depth,
    parent: node.parent,
    children,
    links,
    referencedBy,
    content: includeContent ? node.content : null,
    created: node.created,
    updated: node.updated,
    author: node.author,
  };
}

export interface ResolvedContext {
  path: string;
  name: string;
  description: string;
  nodeType: SpandrelNode["nodeType"];
  depth: number;
  parent: string | null;
  content: string;
  children: NodeSummary[];
  outgoing: RichReference[];
  incoming: RichReference[];
  created: string | null;
  updated: string | null;
  author: string | null;
}

export async function resolveContext(
  store: GraphStore,
  nodePath: string,
  options: ChildResolutionOptions = {}
): Promise<ResolvedContext | null> {
  const node = await store.getNode(nodePath);
  if (!node) return null;

  const outgoing = await resolveReferences(store, nodePath, "outgoing");
  const incoming = await resolveReferences(store, nodePath, "incoming");

  const childMap = await store.getNodes(node.children);
  const children = node.children
    .map((cp) => {
      const child = childMap.get(cp);
      if (!child) return null;
      if (!options.includeNonNavigable && !isNavigable(child)) return null;
      return {
        path: child.path,
        name: child.name,
        description: child.description,
        nodeType: child.nodeType,
        depth: child.depth,
        children: child.children,
      };
    })
    .filter(Boolean) as NodeSummary[];

  return {
    path: node.path,
    name: node.name,
    description: node.description,
    nodeType: node.nodeType,
    depth: node.depth,
    parent: node.parent,
    content: node.content,
    children,
    outgoing,
    incoming,
    created: node.created,
    updated: node.updated,
    author: node.author,
  };
}

// --- Search --------------------------------------------------------------

export interface SearchResult {
  path: string;
  name: string;
  description: string;
  snippet: string | null;
  score: number;
}

/**
 * Actor + policy for access-gated search. When supplied to `resolveSearch`,
 * each match source is gated by the level it reveals:
 *
 * - Result floor: a node is only returned when the actor holds `description`
 *   or higher on it.
 * - Name / description matches: need `description` on the node.
 * - Body matches (and body snippets): need `content` on the node. Below that
 *   the body is not searched at all, so a hit is never an existence oracle
 *   for body text.
 * - Edge matches (link type / link description): attributed to an endpoint
 *   only when the actor holds `description` on that endpoint and at least
 *   `exists` on the other endpoint — the same rule `context`,
 *   `get_references`, and REST Node JSON `outgoing`/`incoming` use to decide
 *   whether a link is listed (see AccessPolicy.shapeEdge).
 */
export interface SearchAccess {
  policy: AccessPolicy;
  actor: Actor;
}

/**
 * Keyword search across node name, description, body, and link metadata.
 *
 * Wire surfaces must pass `access`. Without it the search is ungated and
 * results can carry body snippets and link endpoints from any node — only
 * appropriate for trusted, in-process callers (e.g. CLI tooling over a repo
 * the caller already owns).
 */
export async function resolveSearch(
  store: GraphStore,
  query: string,
  scopePath?: string,
  access?: SearchAccess
): Promise<SearchResult[]> {
  const q = query.toLowerCase();
  const results: SearchResult[] = [];
  const seen = new Set<string>();

  const levelCache = new Map<string, AccessLevel>();
  function levelOf(p: string, node: SpandrelNode | undefined): AccessLevel {
    if (!access) return "traverse";
    let level = levelCache.get(p);
    if (level === undefined) {
      level = access.policy.resolveLevel(access.actor, p, node?.frontmatter ?? {});
      levelCache.set(p, level);
    }
    return level;
  }

  function addResult(node: SpandrelNode, score: number, snippet: string | null) {
    if (seen.has(node.path)) {
      const existing = results.find((r) => r.path === node.path);
      if (existing && score > existing.score) {
        existing.score = score;
        if (snippet) existing.snippet = snippet;
      }
      return;
    }
    seen.add(node.path);
    results.push({
      path: node.path,
      name: node.name,
      description: node.description,
      snippet,
      score,
    });
  }

  function inScope(p: string): boolean {
    return !scopePath || p === scopePath || p.startsWith(scopePath + "/");
  }

  for (const node of await store.getAllNodes()) {
    if (!inScope(node.path)) continue;

    const level = levelOf(node.path, node);
    if (!accessLevelAtLeast(level, "description")) continue;
    const canReadBody = accessLevelAtLeast(level, "content");

    const nameExact = node.name.toLowerCase() === q;
    const nameMatch = node.name.toLowerCase().includes(q);
    const descMatch = node.description.toLowerCase().includes(q);
    const contentMatch = canReadBody && node.content.toLowerCase().includes(q);

    if (nameMatch || descMatch || contentMatch) {
      let score = 0;
      if (nameExact) score = 100;
      else if (nameMatch) score = 75;
      else if (descMatch) score = 50;
      else if (contentMatch) score = 25;

      let snippet: string | null = null;
      if (contentMatch) {
        const idx = node.content.toLowerCase().indexOf(q);
        const start = Math.max(0, idx - 50);
        const end = Math.min(node.content.length, idx + query.length + 50);
        snippet = (start > 0 ? "..." : "") +
          node.content.slice(start, end) +
          (end < node.content.length ? "..." : "");
      }
      addResult(node, score, snippet);
    }
  }

  for (const edge of await store.getEdges({ type: "link" })) {
    const linkTypeMatch = edge.linkType?.toLowerCase().includes(q);
    const linkDescMatch = edge.description?.toLowerCase().includes(q);

    if (linkTypeMatch || linkDescMatch) {
      const snippet = `${edge.from} —${edge.linkType ?? "link"}→ ${edge.to}: ${edge.description ?? ""}`;
      const nodeMap = await store.getNodes([edge.from, edge.to]);
      const fromNode = nodeMap.get(edge.from);
      const toNode = nodeMap.get(edge.to);
      const fromLevel = levelOf(edge.from, fromNode);
      const toLevel = levelOf(edge.to, toNode);

      const candidates: Array<[SpandrelNode | undefined, AccessLevel, AccessLevel]> = [
        [fromNode, fromLevel, toLevel],
        [toNode, toLevel, fromLevel],
      ];
      for (const [node, selfLevel, otherLevel] of candidates) {
        if (!node || !inScope(node.path)) continue;
        if (!accessLevelAtLeast(selfLevel, "description")) continue;
        if (!accessLevelAtLeast(otherLevel, "exists")) continue;
        addResult(node, linkTypeMatch ? 60 : 40, snippet);
      }
    }
  }

  results.sort((a, b) => b.score - a.score);
  return results;
}

// --- Navigate ------------------------------------------------------------

export interface NavigateNeighbor {
  path: string;
  name: string;
  description: string;
  nodeType: SpandrelNode["nodeType"];
  relation: "child" | "outgoing" | "incoming";
  linkType: string | null;
  linkDescription: string | null;
}

/**
 * Options for `resolveNavigate`. `edgeFilter` lets a wire surface drop link
 * edges (e.g. ones the actor may not see) *before* neighbour de-duplication,
 * so a filtered edge never shadows a visible edge to the same neighbour.
 */
export interface NavigateOptions extends ChildResolutionOptions {
  edgeFilter?: (
    edge: { from: string; to: string; linkType?: string; description?: string },
    relation: "outgoing" | "incoming"
  ) => boolean;
  /**
   * Whether `keyword` may match a neighbour's description. When it returns
   * false for a path (e.g. the reader sees that neighbour only at
   * `exists`), the keyword matches the neighbour's name and path only, so
   * the filter cannot be used to probe a description the reader may not
   * read. Defaults to always true.
   */
  canMatchDescription?: (path: string) => boolean;
}

export interface NavigateResult {
  path: string;
  name: string;
  description: string;
  neighbors: NavigateNeighbor[];
}

export async function resolveNavigate(
  store: GraphStore,
  nodePath: string,
  keyword?: string,
  edgeType?: string,
  options: NavigateOptions = {}
): Promise<NavigateResult | null> {
  const node = await store.getNode(nodePath);
  if (!node) return null;

  const kw = keyword?.toLowerCase();
  const neighbors: NavigateNeighbor[] = [];
  const seen = new Set<string>();

  function matchesKeyword(n: SpandrelNode, edgeDesc?: string): boolean {
    if (!kw) return true;
    if (options.canMatchDescription && !options.canMatchDescription(n.path)) {
      return (
        n.name.toLowerCase().includes(kw) ||
        n.path.toLowerCase().includes(kw) ||
        (edgeDesc?.toLowerCase().includes(kw) ?? false)
      );
    }
    return (
      n.name.toLowerCase().includes(kw) ||
      n.description.toLowerCase().includes(kw) ||
      (edgeDesc?.toLowerCase().includes(kw) ?? false)
    );
  }

  function matchesEdgeType(lt?: string): boolean {
    if (!edgeType) return true;
    return lt?.toLowerCase() === edgeType.toLowerCase();
  }

  if (!edgeType) {
    const childMap = await store.getNodes(node.children);
    for (const childPath of node.children) {
      const child = childMap.get(childPath);
      if (child && !seen.has(childPath) && matchesKeyword(child)) {
        if (!options.includeNonNavigable && !isNavigable(child)) continue;
        seen.add(childPath);
        neighbors.push({
          path: child.path,
          name: child.name,
          description: child.description,
          nodeType: child.nodeType,
          relation: "child",
          linkType: null,
          linkDescription: null,
        });
      }
    }
  }

  const outEdges = await store.getEdges({ from: nodePath, type: "link" });
  const outTargetMap = await store.getNodes(outEdges.map((e) => e.to));
  for (const edge of outEdges) {
    if (options.edgeFilter && !options.edgeFilter(edge, "outgoing")) continue;
    const target = outTargetMap.get(edge.to);
    if (target && !seen.has(edge.to) && matchesEdgeType(edge.linkType) && matchesKeyword(target, edge.description)) {
      seen.add(edge.to);
      neighbors.push({
        path: target.path,
        name: target.name,
        description: target.description,
        nodeType: target.nodeType,
        relation: "outgoing",
        linkType: edge.linkType ?? null,
        linkDescription: edge.description ?? null,
      });
    }
  }

  const inEdges = await store.getEdges({ to: nodePath, type: "link" });
  const inSourceMap = await store.getNodes(inEdges.map((e) => e.from));
  for (const edge of inEdges) {
    if (options.edgeFilter && !options.edgeFilter(edge, "incoming")) continue;
    const source = inSourceMap.get(edge.from);
    if (source && !seen.has(edge.from) && matchesEdgeType(edge.linkType) && matchesKeyword(source, edge.description)) {
      seen.add(edge.from);
      neighbors.push({
        path: source.path,
        name: source.name,
        description: source.description,
        nodeType: source.nodeType,
        relation: "incoming",
        linkType: edge.linkType ?? null,
        linkDescription: edge.description ?? null,
      });
    }
  }

  return {
    path: node.path,
    name: node.name,
    description: node.description,
    neighbors,
  };
}

// --- Graph subtree -------------------------------------------------------

export interface DecoratedEdge {
  from: string;
  to: string;
  type: "hierarchy" | "link" | "authored_by";
  linkType?: string;
  description?: string;
}

export interface GraphResult {
  nodes: NodeSummary[];
  edges: DecoratedEdge[];
}

export async function resolveGraph(
  store: GraphStore,
  rootPath: string,
  depth: number,
  options: ChildResolutionOptions = {}
): Promise<GraphResult> {
  const deadline = Date.now() + QUERY_TIMEOUT_MS;
  const collectedNodes = new Set<string>();
  const toVisit: Array<{ path: string; d: number }> = [{ path: rootPath, d: depth }];

  while (toVisit.length > 0) {
    if (Date.now() > deadline) break;
    const { path: p, d } = toVisit.pop()!;
    if (collectedNodes.has(p)) continue;
    collectedNodes.add(p);
    if (d <= 0) continue;
    const node = await store.getNode(p);
    if (!node) continue;
    for (const childPath of node.children) {
      // Skip non-navigable children unless explicitly requested. They're
      // still in the store and reachable via direct path lookup; the graph
      // walk just doesn't surface them by default.
      if (!options.includeNonNavigable) {
        const child = await store.getNode(childPath);
        if (child && !isNavigable(child)) continue;
      }
      toVisit.push({ path: childPath, d: d - 1 });
    }
  }

  const nodeMap = await store.getNodes(Array.from(collectedNodes));
  const nodes: NodeSummary[] = Array.from(collectedNodes)
    .map((p) => nodeMap.get(p))
    .filter(Boolean)
    .map((n) => ({
      path: n!.path,
      name: n!.name,
      description: n!.description,
      nodeType: n!.nodeType,
      depth: n!.depth,
      children: n!.children,
    }));

  const edgeBatch = await store.getEdgesBatch(Array.from(collectedNodes));
  const edges = Array.from(edgeBatch.values())
    .flat()
    .filter((e) => collectedNodes.has(e.to))
    .map((e) => ({
      from: e.from,
      to: e.to,
      type: e.type,
      linkType: e.linkType,
      description: e.description,
    }));

  return { nodes, edges };
}
