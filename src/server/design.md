# Server — Design

The server layer hosts the MCP wire surface and the filesystem writer. Both the MCP server and the [REST surface](../rest/design.md) call the same [AccessPolicy](../access/design.md) — neither enforces access on its own.

## MCP server

The MCP server in `mcp.ts` exposes the knowledge graph to AI agents via the Model Context Protocol. Each tool call:

1. Constructs an Actor from the connection (passed in at server construction; for stdio, set from an env var by the CLI).
2. Calls `AccessPolicy.resolveLevel` for reads or `canWrite` for writes.
3. Reads from the `GraphStore` directly via the helpers in `src/graph-ops.ts`.
4. Calls `AccessPolicy.shapeNode` / `shapeEdge` to trim the result.
5. Returns JSON-encoded text content.

The same factory works for stdio (local development) and streamable HTTP (hosted MCP). Pass `{ store, policy, rootDir, getHistory, decisionProvider }` to `createMcpServer`.

### Tool surface

Read-only (registered for every server):

- **get_node** — read a node with optional depth and content
- **get_content** — return the markdown body
- **context** — full node context: content, children, outgoing, incoming (capped at 20, with `incomingTotal`, plus `incomingOmitted` / `incomingMore` when cut)
- **get_references** — typed link edges for a node, optionally filtered by direction; uncapped, with neighbour descriptions
- **search** — keyword search across node text and edge metadata, gated per match source: results need `description` on the node, body matches and body snippets need `content`, and link-metadata matches need the far endpoint at `exists` or higher (the same rule `context` and `get_references` use to list a link). The gating lives in `resolveSearch` (`src/graph-ops.ts`) so MCP and REST cannot drift
- **navigate** — filtered one-hop traversal
- **get_graph** — dump nodes and edges in a subtree
- **validate** — return the validation warnings the actor may see
- **get_history** — return git history for a node

Guided traversal (registered only when `decisionProvider` is supplied):

- **collect_context** — walk several hops from `start` toward `goal` and return a context pack. See [`src/traversal/design.md`](../traversal/design.md).

Write (registered only when `rootDir` is supplied):

- **create_thing** — create a new node
- **update_thing** — update an existing node
- **delete_thing** — delete a node and its subtree
- **move_thing** — rename or move a node, cascading frontmatter rewrites

That is thirteen standard tools — nine read, four write — plus the opt-in `collect_context`. Hosts that want to layer their own search (e.g. vector search on a paid tier) can pass `{ skipSearch: true }` when registering and supply their own `search` tool, falling back to `runKeywordSearch` for free-tier callers. `runKeywordSearch` applies the same access gating as the built-in tool; host-supplied search tools are responsible for their own gating (pass `{ policy, actor }` to `resolveSearch` if building on it).

### Tool description principles

Tool descriptions are the primary mechanism for guiding agent behavior. An effective description:

1. **Prevents misuse** — explicitly states what NOT to do ("Do not dump all content at once — use get_node with depth=1 first, then drill into specific paths").
2. **Redirects to related tools** — tells the agent when a different tool is more appropriate ("If you need relationships, use context instead of get_node + get_references separately").
3. **Documents navigation strategy** — establishes the traversal-first pattern ("Start at root, read children, then traverse. Search is a fallback, not the primary navigation method").
4. **Includes per-parameter examples** — every parameter should describe its type, default, and at least one example value.
5. **States defaults and limits** — "depth defaults to 1", "search returns at most 20 results".

Descriptions should be under 2048 characters. Longer descriptions waste tokens in the system prompt without improving agent behavior.

### Agent ergonomics

How response formatting affects agent performance, informed by retrieval and context research:

**Root context includes a full tree (design target — not yet implemented).** Today `context("/")` returns the root like any other node: its content, children, and links. The target: when `context("/")` is called, the response includes a compact tree listing of every node in the graph — path + name + one-line description. For graphs under ~200 nodes, this costs fewer tokens than the incremental navigation it replaces (each tool call has overhead). The agent sees the entire graph in one call and can jump directly to any node. Above ~200 nodes, the tree should be depth-limited with deeper nodes discoverable via traversal.

**Orientation first, reference second.** Structure the root context response in two parts: (1) the node's own content, children, and links — the structured orientation that helps the agent understand the domain's shape, and (2) the flat tree listing as a scannable reference for direct path lookup. This mirrors the CLAUDE.md pattern: conceptual map at the top, pointers to details below.

**Keep decision sets small, reference sets unlimited.** When the agent must *choose* between items (which child to explore, which link to follow), keep the set under 20 items. When items are reference material the agent scans for a known target (the tree listing, search results), larger sets are fine — the agent is pattern-matching, not deliberating.

**Position matters.** Items in the middle of a long list receive less attention than items at the beginning or end (the "lost in the middle" effect). When ordering matters — search results, ranked recommendations — put the most relevant items first. For unordered listings like the tree, alphabetical or structural ordering is fine since the agent scans by path, not position.

**One call per orientation.** An agent's first interaction with the graph should fully orient it. Multi-hop discovery (call root → pick a child → call that → pick again) wastes tool calls on navigation boilerplate and pollutes the agent's context with intermediate results it won't need again. The root context response should make a second orientation call unnecessary.

### Link entries

Link lists are the largest part of most node reads, so the MCP read tools shape them for the reader rather than repeating graph data:

- **Neighbour descriptions are not repeated.** `context` outgoing/incoming entries carry `path`, `name`, `linkType`, `linkDescription`, `direction` — not the neighbour node's own `description`. `navigate` drops the neighbour description on linked (non-child) neighbours. The edge's `linkDescription` is what tells an agent whether to follow it; the neighbour's description is one `context()` call away. Child listings keep their descriptions (they are this node's own outline). `get_references` is the explicit link-detail tool and keeps neighbour descriptions.
- **Mentions belong to the body.** Inline `[text](/path)` links compile to `mentions` edges whose description is the anchor text. An outgoing mention is listed only when the actor can read the body (≥ `content`) *and* the body is not in the same response — so `context` never lists outgoing mentions, and `get_node` lists them only without `includeContent`. An incoming mention is derived from the source's body, so it needs ≥ `content` on the source. The same access rule applies in `get_references` and `navigate`.
- **Declared links win over mentions.** When a node both declares a link to a neighbour and mentions it inline, `context` and `get_node` list only the declared link (repeated mentions of one neighbour collapse too). Declared links are never dropped. `get_references` lists every visible edge.
- **Incoming is capped.** `context.incoming` and `get_node.referencedBy` hold at most 20 entries — declared links before mentions, then by neighbour path — with `incomingTotal` / `referencedByTotal` giving the full count. Only when entries were cut, the response also carries `incomingOmitted` / `referencedByOmitted` (how many were left out) and `incomingMore` / `referencedByMore` (the exact follow-up call, e.g. `get_references('/people/jane', 'incoming')`), so the truncation explains itself without the tool description. Counts are taken after access filtering and dedupe. `get_references(path, "incoming")` is uncapped.
- **Exists-level nodes keep path and name only.** A node the actor sees only at `exists` contributes nothing beyond `path` and `name` — not as the requested node in `context`/`get_node` (no description, type, depth, parent, or history), not as a child summary, not as a `navigate` neighbour (no description or `nodeType`), and not as a link endpoint (no description in `get_references`). `created`, `updated`, and `author` additionally require `content`. This matches `AccessPolicy.shapeNode` and REST's `shapeNodeAsJson`. Every child path list (a child summary's `children`, `get_node` with `depth`, `get_graph` nodes) keeps only paths the actor can see at `exists` or higher. `get_graph` also applies the exists rule to its nodes and `AccessPolicy.shapeEdge` (endpoint visibility plus the mentions rule) to its edges.
- **Filters never read what the actor cannot.** `navigate`'s `keyword` matches a neighbour's description only when the actor holds `description` on it; below that it matches name, path, and the edge's own description. `validate` and `get_history` resolve levels with node frontmatter, so metadata deny rules apply. Warnings, in `validate` and in write results, go through `shapeWarnings`: the actor gets one only if they may see everything it says ([`src/access/design.md`](../access/design.md#warnings)).

The presentation rules (slim entries, dedupe, the incoming cap, omitting outgoing mentions when the body is present) are MCP-side shaping in `src/server/mcp.ts`; the `graph-ops` helpers still return full data and REST does not apply them. The access rules are shared: MCP routes every link entry through `AccessPolicy.shapeEdge`, the same gate REST uses, so a custom policy's edge rule applies on both surfaces. REST output changed only through those access fixes — mentions need `content` on their source, exists-level nodes are path + name, and child path lists drop hidden paths.

### MCP vs REST hygiene divergence

MCP and REST emit different wire shapes for the same underlying graph data. This is intentional, optimized per consumer.

- **MCP tool responses** drop fields whose value is `null`, `undefined`, or `""` before serialization. The single `stripNulls` pass at `asTextResult` (`src/server/mcp.ts`) walks every JSON tool response and omits absent keys. `false`, `0`, empty arrays, and empty objects are preserved — those carry meaning. LLM consumers reading the response see only meaningful keys; no context-window tokens are spent on `field: null` markers.
- **REST responses** keep explicit `null` markers on the same fields. Typed REST consumers (Cannon, downstream TypeScript clients) treat the schema as part of the contract — `field: null` distinguishes "checked, no value" from "field omitted." Stripping it would break consumers that read `field === null` or rely on stable schema shape for typed parsing.

Same data, two surfaces, two consumers. The framework optimizes for each rather than forcing one shape on both. Spec: `specs/2026-05-11-context-pack-hygiene.md`.

If a future MCP tool ever needs to preserve explicit nulls in its response (e.g., a diagnostic tool whose output schema is the value), it routes around `asTextResult` and serializes manually — `stripNulls` is the default for the JSON-tool path, not a global serialization policy.

## Writer

The writer in `writer.ts` handles file operations for mutations: creating markdown files with frontmatter, updating existing files, and deleting files. It operates on the file system, not on the storage layer — mutations write to markdown files, then the compiler recompiles the affected node.

This keeps the markdown files as the source of truth. The storage layer is always a derived artifact, and the AccessPolicy gates only wire writes — local edits via an editor or `git pull` are unconstrained.

## Mutations primitive

`src/server/mutations.ts` provides graph-aware mutations: `moveThing` (rename / relocate a node, cascading frontmatter rewrites across all referrers) and `deleteThingWithReferrers` (delete with explicit cascade-or-refuse policy on inbound declared links). Both are consumed by every write surface — CLI (`spandrel mv`, `spandrel rm`), MCP (`move_thing`, `delete_thing`), REST (`POST /node/{path}/move`, `DELETE /node/{path}?cascade=remove-link`), and by extension any host (Cannon) that consumes the same code.

### Contract

- Inputs: `rootDir`, source/target paths, a current `SpandrelGraph` snapshot. Caller is responsible for snapshot freshness; the primitive does not recompile.
- The primitive is *single-writer*. Hosts that admit concurrent writers (e.g. multi-user deployments) wrap the call in their own write lock.
- Two-phase: precompute and validate the full edit list (file moves + per-referrer frontmatter rewrites), then apply. Validation catches root mutations, missing sources, target collisions, and circular composite moves.
- Apply order: rewrite referrers first, then move/delete the source. Referrers stay valid through the transition.
- No rollback. If apply crashes mid-sequence, the filesystem is in a partial state; the watcher recompiles, broken-link warnings surface, the author resolves manually.

### Path resolution and `nodeType` ambiguity

Filesystem paths for nodes are derived from the graph node's `nodeType`. The compiler assigns `nodeType: "leaf" | "composite"` based on whether the node has children (`children.length > 0`), not on the underlying source file's shape — so a directory-backed node (`dir/index.md`) with no children gets `nodeType: "leaf"`. To disambiguate, `buildEditList` does a targeted `fs.existsSync(<dir>/index.md)` check on the leaf-typed source. This is the one I/O concession in an otherwise pure compute step. A future improvement would be to add a `sourceIsDir: boolean` field to `SpandrelNode` populated by the compiler, eliminating the need for the FS check at mutation time.

### Frontmatter normalization on write

The primitive uses a `parsePage` / `stringifyPage` round-trip (parse → mutate `links` array → serialize) to rewrite each referrer. **This reformats the entire frontmatter block of every touched file** — key ordering, quoting style, and YAML comments are not preserved. Spandrel treats frontmatter as machine-edited; authors who want stylistic stability shouldn't hand-format it. This applies to every write surface.

Both check every file with `src/graph-folder.ts` before the first change, so a link or a `..` in a path cannot lead them out of the graph's folder. Deleting checks only the folder the page is in, since it removes a link and not its target.

Both `writer.ts` and `mutations.ts` read and write pages through `src/page-file.ts`. Do not call gray-matter directly: it runs a `---js` header as a program, and its cache can return a page whose first parse failed as one without fields.

### Inline mentions are not auto-rewritten

The compiler emits two link kinds: declared frontmatter `links` (the canonical edge surface) and inline markdown `[text](/path)` mentions in body content (compiler.ts:573-574, edge type `mentions`). The mutations primitive **only rewrites declared links**. Inline mentions are detected during precompute via a regex pass that strips fenced code blocks first (matching the 0.7.1 compiler honesty pass), surfaced as `danglingMentions: { in, to }[]` in the result, and left alone in the body content. After a move, those mentions become `broken_link` warnings on the next compile — the author resolves them by hand.

### `delete` cascade policy

`deleteThingWithReferrers` refuses by default when inbound declared-link referrers exist. Callers must pass `cascade: "remove-link"` explicitly to remove the dead link entries from every referrer as part of the deletion. This is intentional — silent cascade-on-delete loses semantic content carried in `links[].description` strings, which often reflects intent that shouldn't auto-disappear.

### Wire-surface integration notes

- **CLI**: `spandrel mv` / `spandrel rm` always print an edit preview to stderr before applying. `--yes` is required to actually mutate (CI-safe default). `--dry-run` previews and exits 0.
- **MCP**: `move_thing` is a new tool (separate from `update_thing`). `delete_thing` was modified in place to accept the optional `cascade` parameter — *behavior change* for callers who previously deleted nodes with referrers (they now get a refusal instead of silent dangling-link side effects).
- **REST**: `POST /node/{path}/move` is a new endpoint; `DELETE /node/{path}` was modified to accept `?cascade=remove-link`. Same behavior change as MCP. Access policy gates writes via `canWrite` on both source and target paths for moves, source path for deletes.

### Known limitation — single-policy subtree assumption

Composite move and cascade-delete operate on the entire subtree rooted at the source path. The current implementation gates writes via `AccessPolicy.canWrite` on the source and target paths only, not on every descendant. Hosts with subtree-level differentiated policies (e.g. write access to `/clients/foo` but not `/clients/foo/private`) must enforce per-descendant checks at the request layer before delegating to the primitive. The reference implementation is correct for single-policy deployments; multi-tenant hosts (Cannon) wrap with their own descendant-iterating check.

### Known limitation — composite recompile is not subtree-aware

Wire surfaces (MCP, REST) recompile the source path, target path, and rewritten referrers individually after a mutation. For composite moves, descendants of the moved subtree are not explicitly recompiled — they appear under the new path on disk but the in-process store retains the old paths until the next watcher event (in `mcp` / `dev` modes) or until the next full compile. The CLI is unaffected (compile-then-mutate-then-exit). A `recompileSubtree(rootDir, fsDir)` helper in `src/compiler/compiler.ts` would close this; tracked as backlog. The existing `it.skip` test in `test/mcp.test.ts` documents the gap.

## Deployment

For local development, the MCP server runs over stdio (piped from Claude Desktop or Claude Code) and the REST surface runs over an HTTP server on a local port.

For production, the same factory works against the MCP SDK's streamable-HTTP transport. Pass the constructed server to whatever runtime hosts the request (Vercel Edge Function, Cloudflare Worker, Node):

```ts
import { createMcpServer } from "spandrel/server/mcp";
import { AccessPolicy } from "spandrel/access/policy";
import { readAccessConfig } from "spandrel/access/config";
import { RemoteGraphStore } from "spandrel/storage/remote-graph-store";

const store = new RemoteGraphStore({ bundleUrl: process.env.SPANDREL_BUNDLE_URL! });
const { config, problem } = readAccessConfig(process.env.ROOT_DIR ?? ".");
if (problem) throw new Error(`_access/config.yaml cannot be used: ${problem}`);
const policy = new AccessPolicy(config);
const mcp = await createMcpServer({ store, policy });
// Wire to the runtime's HTTP surface via the MCP SDK's
// StreamableHTTPServerTransport.
```

### Static-bundle deployment

The MCP server works unchanged against a published static bundle. The pattern:

1. `spandrel publish` writes the bundle (`graph.json` + per-node `.md`/`.json` files + SPA + optional prerendered HTML) to a directory.
2. Host the directory anywhere static files are served.
3. Deploy a thin HTTP handler that constructs a `RemoteGraphStore` pointed at the bundle URL and hands it to `createMcpServer`.

The handler ships as a single serverless function alongside the bundle it reads. No database, no compile step at request time, no runtime state except the in-memory cache of fetched node files. Per-request access shaping happens via the AccessPolicy layered on top — the same code path as the local server, so the same policy file works against either deployment.
