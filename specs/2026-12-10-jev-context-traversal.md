# One-shot context traversal via Jev (System One)

Working spec for an opt-in, Jev-backed graph traversal primitive (`collect_context`) that lets a consuming agent hand off starting path(s) and a goal and receive a grounded, pruned context pack in one MCP call.

## The problem

Today, progressive disclosure over Spandrel's MCP surface (`context("/")` → `navigate()` → `context()` → `get_references()` → `get_content()`) runs inside the consuming frontier LLM's own turn loop. On real graphs like EA-OS (`test/fixtures/task-sets/ea-os.json`), answering a single synthesis question takes **4–8 sequential MCP calls**. Each hop pays:

1. **Frontier-model round-trip latency** (seconds per hop, serial).
2. **Context-window accumulation** — intermediate directory listings, dead-end branches, and navigation scaffolding persist in the main model's conversation history even after the right nodes are found.
3. **Expensive System Two reasoning spent on System One triage** — most hops are simple routing judgments (*"based on this description and edge, is this worth following or opening?"*).

Spandrel's graph model (`name` → `description` → typed `linkType` / `linkDescription` → `content`) is already shaped for fast, description-based routing. The missing piece is a lightweight traversal layer that runs the walk behind a single call and returns only the salient context pack.

## Division of labor

Split traversal along the System Two / System One boundary:

- **Main model (System Two) chooses `start` + `goal`.** It already has the conversation history and sees the graph's top-level collections in MCP server instructions (`src/server/mcp.ts:buildInstructions`). It decides *where to enter* (`start: string[]`) and *what it needs* (`goal: string`).
- **Jev (System One) runs the walk.** Starting from `start`, Jev walks children, outgoing links, and incoming backlinks (`resolveNavigate`), reading **only** node metadata (`path`, `name`, `description`) and edge metadata (`relation`, `linkType`, `linkDescription`). On each hop, one parallel Jev call evaluates the entire frontier (~200–500ms, billed on input tokens only) to decide:
  1. **Open?** — Is this node worth opening into the context pack?
  2. **Walk?** — Should we expand edges/children from this node on the next hop?
  3. **Done?** — Comparing what's already selected against what remains on the frontier, do we have the best possible collection of nodes?
- **Deterministic Spandrel runtime** enforces `AccessPolicy`, prevents cycles, tracks inspected coverage (for negative proofs), opens bodies at the end, runs an optional Jev body-triage pass *only* if the opened set exceeds the token/node budget, and returns one clean context pack.

### Exploration bias

Jev calls are cheap and fast; missing a load-bearing node is expensive (forces the main model into follow-up calls or produces an ungrounded answer). Traversal therefore **biases toward exploration and reading**:

- Low threshold for walking edges (`traverseThreshold = 0.25`) so promising branches are not prematurely pruned.
- Moderate threshold for opening nodes (`openThreshold = 0.45`) so relevant supporting atoms are included rather than dropped.
- High threshold for stopping early (`doneThreshold = 0.85`), evaluated only *between* hops — never mid-frontier — so fan-out / "list all X" queries inspect every sibling before deciding whether to stop.
- Body-triage pruning at the end catches over-reading whenever the pack exceeds budget.

## Scope

**In scope:**
- A zero-dependency `DecisionProvider` interface and Jev HTTP adapter (`src/traversal/decision-provider.ts`) modeled on `src/audit/embedding-provider.ts`.
- Core `collectContext()` traversal engine (`src/traversal/collect-context.ts`) operating directly on `GraphStore` + `AccessPolicy`.
- Opt-in `collect_context` MCP tool in `src/server/mcp.ts`, registered alongside existing read-only tools only when a `decisionProvider` is configured.
- Explicit activation in `spandrel mcp --jev` (`src/cli-mcp.ts`), with a `--jev-model` flag. Revised 2026-12-11: the first draft auto-enabled on `TYPESAFE_API_KEY`.
- Public exports in `src/index.ts` (and `PUBLIC-API.md`) so hosted consumers (e.g., Context Cannon) can embed or supply a custom provider.
- A/B benchmarking support (`--traverser standard|jev`) in the task-fidelity harness (`test/fidelity/run.ts` and `test/fidelity/mcp-config.ts`).

**Explicitly out of scope (v1):**
- REST endpoint for `collect_context` (MCP + TypeScript library first; REST can wrap `collectContext` later if needed).
- Caching Jev decisions across turns (graphs are live-edited in dev; measure latency first).
- Replacing or hiding existing MCP tools (`context`, `navigate`, `get_node`, `get_content`, `get_references`, `search`) — those remain available as fallbacks.
- Whole-graph single-shot skeleton mode (potential v2 optimization for tiny graphs once hop latency is measured).
- Adding `@typesafe-ai/sdk` as a runtime dependency — direct `fetch` against `POST /v1/systemone` matches `createOpenAIProvider` in `src/audit/embedding-provider.ts` and keeps `package.json` dependency-free.

## Design

### 1. Decision provider (`src/traversal/decision-provider.ts`)

Follows the injectable-provider pattern established by `EmbeddingProvider` (`src/audit/embedding-provider.ts`):

```ts
export type DecisionQuestion =
  | { type: "noul"; instructions: string }
  | { type: "score"; instructions: string; criteria: string[] };

export type DecisionAnswer =
  | { type: "noul"; probability: number }
  | { type: "score"; index: number; probabilities: number[]; confidence: number };

export interface DecisionRequest {
  state: unknown;
  questions: Record<string, DecisionQuestion>;
}

export interface DecisionResponse {
  answers: Record<string, DecisionAnswer>;
  latencyMs: number;
  inputTokens?: number;
}

export interface DecisionProvider {
  readonly model: string;
  decide(req: DecisionRequest): Promise<DecisionResponse>;
}
```

#### `createJevProvider(opts?)`

- `apiKey`: defaults to `process.env.TYPESAFE_API_KEY` (throws clearly if missing).
- `model`: defaults to `process.env.SPANDREL_JEV_MODEL ?? "jev-latest"`.
- `endpoint`: defaults to `"https://api.typesafe.ai/v1/systemone"`.
- `timeoutMs`: defaults to `15_000` (per HTTP call via `AbortSignal.timeout`).
- `fetchImpl`: defaults to `globalThis.fetch` (test seam for deterministic unit tests).

Wire format sent to `POST /v1/systemone`:
```json
{
  "model": "jev-latest",
  "state": { ... },
  "questions": {
    "open_0": { "type": "noul", "instructions": "..." },
    "walk_0": { "type": "noul", "instructions": "..." },
    "__done": { "type": "noul", "instructions": "..." }
  }
}
```

Response parsing normalizes Jev's `answers` object into `DecisionAnswer` (`noul` float in `[0, 1]`; `score` level index + probability vector + confidence). Any non-2xx status, network failure, or malformed JSON throws a typed `DecisionProviderError` so the MCP handler can degrade gracefully.

### 2. Core traversal engine (`src/traversal/collect-context.ts`)

#### Input options

```ts
export interface CollectContextOptions {
  /** Entry node path(s) chosen by the main model (e.g. ["/clients/acme"]). */
  start: string[];
  /** What the main model needs to know or accomplish. */
  goal: string;
  /** Max traversal hops from start. Default 3, hard cap 6. */
  maxHops?: number;
  /** Max opened nodes in final pack. Default 8, hard cap 20. */
  maxNodes?: number;
  /** Approximate token budget for opened bodies (chars / 4). Default 8000, hard cap 32000. */
  maxTokens?: number;
  /** Max nodes expanded per hop. Default 6. */
  beamWidth?: number;
  /** Probability threshold to follow edges/children out of a node. Default 0.25. */
  traverseThreshold?: number;
  /** Probability threshold to open a node's body into the pack. Default 0.45. */
  openThreshold?: number;
  /** Probability threshold for early stopping between hops. Default 0.85. */
  doneThreshold?: number;
  /** Union top keyword search hits into hop 0 as body-fact insurance. Default true. */
  seedWithSearch?: boolean;
  /** Include navigable: false companion files. Default false. */
  includeNonNavigable?: boolean;
}
```

Server defaults apply when omitted; caller-supplied overrides are clamped to hard caps (`maxHops <= 6`, `maxNodes <= 20`, `maxTokens <= 32_000`) so a runaway call cannot stall or overflow context.

#### Output shape (`ContextPack`)

```ts
export interface PackedNode {
  path: string;
  name: string;
  description: string;
  content: string;
  confidence: number;
  via?: string; // e.g. "start" or "/clients/initech —[outgoing:led-by]→ /people/jane"
}

export interface PackedEdge {
  from: string;
  to: string;
  linkType: string | null;
  description: string | null;
}

export interface FrontierSummary {
  path: string;
  name: string;
  description: string;
  confidence: number;
  via?: string;
}

export interface CoverageEntry {
  source: string;
  inspected: string[]; // paths only (revised 2026-12-15)
}

export interface ContextPack {
  goal: string;
  start: string[];
  nodes: PackedNode[];
  edges: PackedEdge[];
  runnerUps: FrontierSummary[];
  coverage: {
    hopsRun: number;
    nodesInspected: number;
    jevCalls: number;
    stoppedReason: "done" | "frontier_exhausted" | "max_hops" | "budget_reached";
    bodyTriageRan: boolean;
    /** Compact record of inspected neighborhoods (vital for negative proofs). */
    bySource: CoverageEntry[];
  };
}
```

#### Step-by-step algorithm

1. **Normalize & seed (Hop 0):**
   - Normalize `start` paths (dedupe, ensure leading `/`, default to `["/"]` if empty).
   - Build the initial candidate list from:
     - Each valid `start` node itself (`via: "start"`).
     - Immediate neighbors of each `start` node via `resolveNavigate(store, startPath, undefined, undefined, { includeNonNavigable })` — children, outgoing links, and incoming backlinks.
     - If `seedWithSearch` is true, up to 5 nodes matching the goal's keywords (`via: "search-seed"`), deduplicated against existing candidates. Stopwords are dropped and multi-word goals need two matching terms. Path, name and description always count; the body counts only where the actor has `content`, so seeding reveals nothing the actor can't read. This guards against facts buried in bodies whose descriptions are thin.
     - Inline body links (`mentions`) are followed, and their anchor text quoted in `via`, only where the actor has `content` on the node whose body holds the link.
   - **Access gate (pre-Jev):** Filter every candidate through `policy.resolveLevel(actor, path, node.frontmatter)`. Drop anything below `"description"`. Unauthorized nodes never enter `state`, `coverage`, or `runnerUps`.

2. **Hop loop (`hop = 0 .. maxHops - 1`):**
   - Deduplicate `frontier` against `evaluated` (a `Set<string>` of already-scored paths). If empty, set `stoppedReason = "frontier_exhausted"` and break.
   - Cap a single hop's frontier batch at `MAX_FRONTIER_PER_HOP = 40` (prioritizing `start`, then typed links and search seeds, then children) so per-request Jev context stays compact and fast.
   - Build Jev `state` (descriptions + edge metadata **only**, never bodies):
     ```json
     {
       "goal": "...",
       "already_selected": [
         { "path": "/core/services/seo-content", "name": "...", "description": "..." }
       ],
       "frontier": [
         { "id": 0, "path": "/clients/initech", "name": "...", "description": "...", "via": "/core/services/seo-content —[outgoing:applied-to: ...]→ /clients/initech" }
       ]
     }
     ```
   - Build Jev `questions` in one parallel batch:
     - For each candidate `i` in `frontier`:
       - `open_${i}` (`noul`): *"Given its name, description, and how we reached it (`via`), should we open candidate `${i}` (`${c.path}`) and include its full content in the context pack for `goal`?"*
       - `walk_${i}` (`noul`): *"Should we follow children, outgoing links, or incoming backlinks from candidate `${i}` (`${c.path}`) to find more nodes needed for `goal`? Say yes for hubs, collections, or bridge nodes even if we don't need to open their own body."*
     - If any candidate in the batch has not been expanded yet:
       - `__done` (`noul`): *"Comparing `already_selected` plus the relevant items in `frontier` against whether another hop beyond `frontier` is needed, will we have the complete best set of nodes for `goal` after processing this `frontier` without expanding further?"*
   - Execute `provider.decide({ state, questions })` (1 HTTP call per hop).
   - Process **all** candidates in the batch (never short-circuit mid-frontier):
     - Record every candidate in `coverage.bySource` (grouped by its parent/source node) and mark as `evaluated`.
     - If `open_i >= openThreshold`, add/update in `selected` with `{ confidence: open_i, via }`.
     - Else track in `runnerUps` pool with `confidence: open_i`.
     - If `walk_i >= traverseThreshold` and node not yet expanded, add to `expandCandidates` with score `walk_i`.
   - **Stop check (between hops only):**
     - If `expandCandidates` is empty → `stoppedReason = "frontier_exhausted"`, break.
     - If `__done >= doneThreshold` AND the max `walk_i` in `expandCandidates` is `< 0.75` AND `selected.size > 0` → `stoppedReason = "done"`, break.
     - If `selected.size >= maxNodes * 2` → `stoppedReason = "budget_reached"`, break (leaves headroom for body triage to select the best `maxNodes`).
     - If `hop === maxHops - 1` → if nothing has been selected yet, extend the hop limit by one (up to a hard cap of 6) so the pack isn't empty; otherwise `stoppedReason = "max_hops"`, break.
   - **Expand next frontier:**
     - Take top `beamWidth` nodes from `expandCandidates` (sorted by `walk_i` descending).
     - For each, call `resolveNavigate(store, p, undefined, undefined, { includeNonNavigable })`.
     - Format `via` as `${p} —[${n.relation}${n.linkType ? `:${n.linkType}` : ""}${n.linkDescription ? `: ${n.linkDescription}` : ""}]→ ${n.path}` (or `${p} —[child]→ ${n.path}`).
     - Filter unseen neighbors through `AccessPolicy` (`description` level) to form the next hop's `frontier`.

3. **Resolve bodies & optional body triage:**
   - For each node in `selected` (sorted by `confidence` desc):
     - Fetch `SpandrelNode` from `store`.
     - Re-check `accessLevelAtLeast(policy.resolveLevel(actor, p, node.frontmatter), "content")`. Nodes that only have `"description"` access stay out of `nodes` (and move to `runnerUps` without content).
   - Estimate total body tokens: `sum(Math.ceil(node.content.length / 4))`.
   - **Fast path (within budget):** If `opened.length <= maxNodes` AND `estimatedTokens <= maxTokens`, keep all `opened` directly (`bodyTriageRan = false`). Zero extra Jev calls.
   - **Over-budget path (`bodyTriageRan = true`):** Run **one** final Jev call over the opened bodies (each body capped at `6_000` chars in `state` so total state fits cleanly):
     - For each opened node `i`, ask a 4-level `score`:
       ```ts
       {
         type: "score",
         instructions: `How essential is the actual body of ${n.path} for answering the goal?`,
         criteria: [
           "Irrelevant — description over-promised; body does not help",
           "Tangential — minor background, safe to drop",
           "Supporting — useful context if budget allows",
           "Load-bearing — directly answers or anchors the goal",
         ],
       }
       ```
     - Compute final priority score `p[3] * 1.0 + p[2] * 0.6 + p[1] * 0.2`, drop `index === 0` ("Irrelevant"), and greedily pack in descending order until `maxNodes` or `maxTokens` is reached. Any dropped nodes move into `runnerUps` so the main model still knows they existed.

4. **Attach connecting edges & compact coverage:**
   - Collect all non-`mentions` `link` edges where both `from` and `to` are in the final packed `nodes` set, then typed (non-`mentions`) edges that touch a packed node or runner-up, filtered so both endpoints pass `AccessPolicy` `"exists"`. Rank by the relevance of the touched node, cap at 60, and report the rest as `edgesOmitted`. (Revised 2026-12-11; the first version kept only fully in-pack edges. Revised 2026-12-15: prose `mentions` are dropped even between packed nodes, because the packed bodies already contain them.) This preserves relational facts stored on edges (`led-by`, `applied-to`, etc.).
   - Trim `runnerUps` to the top 10 un-opened nodes by `confidence`.
   - Keep `coverage.bySource` concise (paths only, since 2026-12-15: the decision model already read the descriptions, and repeating them cost about a quarter of each pack; cap at 50 entries total, with `inspectedOmitted` and `frontierDropped` counting what is missing) so negative proofs stay lightweight in tokens while proving what neighborhoods were checked.

### 3. MCP wire surface (`src/server/mcp.ts` & `src/cli.ts`)

#### `McpServerOptions`

Extend `McpServerOptions` (`src/server/mcp.ts:29-38`):
```ts
export interface McpServerOptions {
  store: GraphStore;
  policy: AccessPolicy;
  actor?: Actor;
  rootDir?: string;
  getHistory?: (rootDir: string, nodePath: string) => Promise<HistoryEntry[]>;
  /**
   * Optional System One decision provider (e.g. Jev). When supplied,
   * registers the `collect_context` tool alongside the standard read tools.
   */
  decisionProvider?: DecisionProvider;
}
```

#### Tool registration (`registerReadOnlyTools`)

When `options.decisionProvider` is defined, register `collect_context`:
- **Description:** *"Walk the graph from one or more starting paths using a fast traversal model, reading descriptions and edges to return a grounded context pack in one shot. Use when you know where to start and want all relevant nodes + connecting edges for a goal. Check `runnerUps` or fall back to `get_content`, `navigate`, or `search` if anything looks missing."*
- **Input schema (Zod):**
  - `start`: `z.array(z.string()).min(1)` — starting node path(s), e.g. `["/clients/acme"]`
  - `goal`: `z.string().min(1)` — what you need to know or do
  - `maxHops`: `z.number().int().min(1).max(6).optional()`
  - `maxNodes`: `z.number().int().min(1).max(20).optional()`
  - `maxTokens`: `z.number().int().min(500).optional()`, capped at 8,000
  - `includeNonNavigable`: `z.boolean().optional()`
- **Serialization:** compact JSON with `stripNulls`, trimmed by `fitPack` to 45,000 characters. `maxTokens` above 8,000 is capped. (Revised 2026-12-11: packs over about 50,000 characters never reached the model in Claude Code.)
- **Error handling:** if `decisionProvider.decide` throws (timeout, rate limit, 5xx), catch and return `{ error: "...", fallback: "Use context(), navigate(), or search() directly." }` via `asTextResult` — never crash the stdio MCP server.

#### `buildInstructions`

Accept an optional `{ hasCollectContext?: boolean }` flag. When true, add one line under `How to use:`:
- *"When you know where to start (e.g. a collection or entity path), prefer `collect_context(start, goal)` to assemble a grounded context pack in one call."*

#### CLI activation (`src/cli.ts`)

In `mcp(argv)`, via `src/cli-mcp.ts`:
- Parse optional `--jev` and `--jev-model <name>` flags.
- With `--jev` and `TYPESAFE_API_KEY`, construct the Jev provider, pass it into `createMcpServer({ ..., decisionProvider })`, and log to `stderr` that the tool is enabled and that graph content is sent to the TypeSafe API.
- With `--jev` and no key, warn and serve without `collect_context`.
- Without `--jev`, `decisionProvider` is `undefined` and `spandrel mcp` behaves identically to v0.13.0, whether or not a key is present.

### 4. Fidelity harness A/B support (`test/fidelity/`)

Extend `test/fidelity/mcp-config.ts` and `test/fidelity/run.ts`:

- `McpConfigOptions`: add `traverser?: "standard" | "jev"` and `jevModel?: string`.
  - When `"standard"`: pass no Jev flags. An ambient `TYPESAFE_API_KEY` cannot contaminate baseline runs because the CLI requires `--jev`.
  - When `"jev"`: require `process.env.TYPESAFE_API_KEY` (fail fast if missing), forward it to the MCP subprocess `env`, and pass `--jev` plus `--jev-model` if set.
- `RunOptions` / CLI: add `--traverser standard|jev` (default `"standard"`) and `--jev-model <name>`.
- `SYSTEM_PROMPT`: when `traverser === "jev"`, include `collect_context` in the listed MCP tools.
- `RunReport`: record `traverser: "standard" | "jev"` at top level so diffing baseline vs. Jev reports is unambiguous.

## Access policy & security invariants

1. **Pre-Jev visibility boundary:** No node with resolved access level `"none"` or `"exists"` ever has its `name`, `description`, or edges serialized into Jev's `state` or returned in `coverage` / `runnerUps`.
2. **Body gate:** A node with `"description"` access may be traversed through (helping find reachable `"content"` nodes or proving structure), but its `content` is never opened into `nodes`.
3. **Edge leak prevention:** `edges` in the returned `ContextPack` only include edges whose endpoints are both visible to `actor` at `"exists"` or higher.
4. **No secret leakage:** `TYPESAFE_API_KEY` is never logged to stdout/stderr or included in error responses.

## Tests

### Unit tests — `test/jev-provider.test.ts`
- Serializes `noul` and `score` questions into the `/v1/systemone` payload shape.
- Parses valid Jev responses into normalized `DecisionResponse`.
- Throws `DecisionProviderError` on missing API key, HTTP 4xx/5xx, malformed JSON, and timeout.
- Uses injected `fetchImpl` — zero network calls.

### Unit tests — `test/collect-context.test.ts`
Using a deterministic mock `DecisionProvider` against synthetic fixture graphs:
- **Basic walk:** starts at `/clients/acme`, follows `led-by` edge to `/people/jane`, opens both, includes connecting edge.
- **Open vs. walk separation:** traverses *through* a collection hub (`walk: 0.9, open: 0.1`) without putting the hub body into `nodes`, while opening its relevant child (`walk: 0.1, open: 0.9`).
- **Exhaustive fan-out:** scores all siblings in a frontier batch before evaluating `__done`, opening all 3 matching clients instead of stopping after 1.
- **Backlinks (`incoming`):** follows incoming `applies-pattern` edges from `/patterns/seo` to deployed client nodes.
- **Negative-proof coverage:** when Jev opens 0 nodes, returns `nodes: []` plus populated `coverage.bySource` listing inspected siblings.
- **Body triage (over budget):** when opened nodes exceed `maxTokens` or `maxNodes`, triggers the final `score` pass, drops `Irrelevant` nodes, packs within budget, and moves dropped nodes to `runnerUps`.
- **Fast path (under budget):** skips the body-triage call when within `maxNodes` and `maxTokens` (`bodyTriageRan === false`).
- **Search seeding:** finds a node whose description is vague when `seedWithSearch: true` surfaces it via body keyword match.
- **Cycle safety & hard caps:** handles cyclic links without infinite loops; clamps caller-supplied `maxHops`/`maxNodes`/`maxTokens` to hard caps.
- **AccessPolicy enforcement:** verifies `"none"` and `"exists"` nodes never appear in `DecisionProvider` `state` calls; `"description"`-only nodes are traversed but never opened for `content`.
- **Non-navigable filtering:** skips `navigable: false` companions unless `includeNonNavigable: true`.

### MCP integration tests — extend `test/mcp.test.ts`
- `collect_context` is **not** listed/registered when `decisionProvider` is omitted.
- `collect_context` **is** registered when `decisionProvider` is passed, returns `stripNulls`-cleaned JSON, and includes the hint in `buildInstructions`.
- Provider errors return a graceful fallback payload rather than throwing an unhandled MCP error.

### Empirical calibration — `test/fidelity/run.ts`
Run A/B comparison on three fixtures:
1. `test/fixtures/task-sets/ea-os.json` (mature graph, baseline `0.96`)
2. `test/fixtures/task-sets/reference-graph.json` (clean synthetic graph)
3. `test/fixtures/task-sets/anti-reference.json` (debt-heavy graph — tests fallback + honesty)

**Acceptance criteria for graduating defaults:**
- EA-OS mean task score holds within `>= 0.94` (no meaningful fidelity regression vs. `0.96` baseline).
- Mean main-model MCP calls per task drops by `>= 50%` (from ~5–8 down to ~1–2).
- Negative-proof tasks (`negative-european-healthcare`, `strategic-vs-growth`) maintain 100% hard-gate pass rate (no false positives or hallucinated absences).
- Anti-reference honesty tasks do not degrade.

## File map

| File | Role |
|---|---|
| `src/traversal/decision-provider.ts` | `DecisionProvider` interface + `createJevProvider` (`fetch`-based) |
| `src/traversal/collect-context.ts` | `collectContext()` engine + types + budget/triage/coverage logic |
| `src/traversal/fit-pack.ts` | Trims a pack to the MCP size limit |
| `src/traversal/design.md` | Module design note (thresholds, System One/Two split, failure modes) |
| `src/server/mcp.ts` | Optional `decisionProvider` on `McpServerOptions`, `collect_context` tool, `buildInstructions` line |
| `src/cli-mcp.ts` & `src/cli.ts` | Explicit `--jev` opt-in and `--jev-model` for `spandrel mcp` |
| `src/index.ts` & `PUBLIC-API.md` | Public exports for library and host consumers |
| `test/fidelity/mcp-config.ts` & `test/fidelity/run.ts` | `--traverser standard\|jev` A/B benchmarking mode |
| `test/jev-provider.test.ts` & `test/collect-context.test.ts` | Deterministic unit tests (no network) |

## Open questions (resolve during calibration)

1. **Threshold tuning:** Starting defaults (`traverseThreshold = 0.25`, `openThreshold = 0.45`, `doneThreshold = 0.85`) are intentionally recall-biased. Calibrate empirically against `ea-os.json` and log the calibration table in this spec once the first A/B run completes.
2. **Exact Jev response field names:** Verify the live `POST /v1/systemone` response schema for `noul` and `score` against `docs.typesafe.ai` during implementation (specifically whether `score` returns `{ score, probabilities, confidence }` or `{ level, ... }`) and lock it in `test/jev-provider.test.ts`.
3. **Hop-0 start-node handling:** When the main model passes `start: ["/clients"]` (a collection), it usually wants to walk *into* `/clients` rather than only open `/clients/index.md`. Including both `start` and its immediate `resolveNavigate` neighbors in Hop 0 saves a full Jev round-trip; verify whether Hop 0 should skip asking `walk` on `start` itself since we already expanded it.

## Status

- **Implemented (`2026-12-10`)**: `src/traversal/decision-provider.ts`, `src/traversal/collect-context.ts`, `src/traversal/design.md`, MCP/CLI/Public API wiring, fidelity harness `--traverser standard|jev`, and deterministic unit + MCP integration tests.
- **Revised (`2026-12-11`)**: explicit `--jev` opt-in, boundary edges, omission counters, the 45,000-character pack limit, and search snippets removed from provider state.
- **Calibrated (`2026-12-16`)**, see the log below. The 50% call-reduction criterion is met on the reference fixture but not on the agency graph, so the feature stays opt-in and experimental.

### Calibration log

**2026-12-11, EA-OS, 3 of 10 tasks, 3 runs per mode.** Sonnet 5.5 answering and judging, graph tools only (`--tools ""`). Graph state: 314 nodes, 541 audit warnings. All hard gates passed in every mode.

| Mode | Judge score (0-10) | Calls per task |
|---|---|---|
| standard | 9.5 | 15.9 |
| `collect_context`, first version | 9.6 | 15.1 |
| `collect_context`, revised | 9.6 | 14.1 |

Calls by task, standard vs. revised: `definite-positioning-collapses` 4.0 vs. 2.0, `negative-european-healthcare` 9.3 vs. 11.7, `seo-patterns-deployed` 34.3 vs. 28.7.

What this supports:

- Answer quality is unchanged.
- The call reduction is 11%, against a target of 50%. Only the focused lookup improved in every run. The other two tasks vary too much between runs to call.
- On broad "list all X and where" and "is there any X" questions, the agent still re-checks the pack by hand. Returning boundary edges and omission counts did not stop that.

Earlier single runs showed larger gains. They used a harness that gave the agent shell access and counted tool-loading calls, so they are not comparable.

**Next:** find out why the agent re-checks a complete pack on broad questions, then run all ten EA-OS tasks and the anti-reference set in both modes.

**2026-12-15, pack size, 6 goals (3 on the agency graph, 3 on a product-positioning graph), one replay each, start `/`.** Measured the MCP-fitted pack before and after two changes: `coverage.bySource` lists paths only, and prose `mentions` are left out of `edges` even between packed nodes.

| Pack section | Before (chars) | After (chars) |
|---|---|---|
| Coverage | 4,091–10,472 | 773–1,831 |
| Edges | 8,155–11,074 | 8,248–11,631 |
| Total, where Jev opened the same nodes | 39,805 / 43,755 | 32,040 / 35,573 |

Coverage was about a quarter of every pack and is now about 4%. Totals fall about 20% where the opened set matched. One product-positioning pack had been trimmed to the 45,000 limit before; it now fills the freed space with edges (42 to 60) instead of shrinking. Edges are now the largest part of a pack after node bodies. Not yet measured: whether this changes answer quality or call counts.

**2026-12-16, full calibration.** Sonnet 5.5 answering and judging, graph tools only, 3 runs per task. Agency graph: 314 nodes, all 10 tasks. Reference and anti-reference fixtures: 3 tasks each. All hard gates passed in every arm.

| Task set | Standard: score / calls | `collect_context` walk: score / calls | Calls |
|---|---|---|---|
| Agency graph (10 tasks) | 9.06 / 6.0 | 8.97 / 4.4 | −27% |
| Reference fixture | 9.33 / 2.6 | 9.22 / 1.0 | −62% |
| Anti-reference fixture | 7.37 / 4.1 | 7.37 / 2.9 | −29% |

The 50% target is met on the well-built reference fixture only. On the agency graph, focused lookups roughly halve (account lead 2.0 → 1.3, positioning collapses 4.0 → 2.0, ops tools 3.7 → 1.7); broad listing tasks barely move (`seo-patterns-deployed` 18.7 → 16.0). The anti-reference fixture scores equally low with both, so the tool does not mask a weak graph.

**2026-12-16, strategy comparison, agency graph, 10 tasks × 3 runs.**

| Arm | Score | Calls |
|---|---|---|
| Standard tools | 9.06 | 6.0 |
| Walk, keyword seeds (default) | 9.02 | 4.3 |
| Walk, semantic seeds (`--jev-seeds semantic`) | 9.03 | 4.1 |
| Scan (`--jev-strategy scan`) | 8.92 | 3.9 |

The three strategies are within run-to-run noise of each other. Scan costs about twice the provider calls (one per 40 nodes); semantic seeds cost ~20 s on first use while the local model embeds the graph.

What the call logs show about the remaining fan-out: it is not caused by incomplete packs. Scan inspects every node, yet on `negative-european-healthcare` the agent still runs 3–4 keyword searches ("health", "medical", "Europe") to confirm the negative, and on `seo-patterns-deployed` it opens each pattern or calls `get_references` on it to find where it was used. The pack states which nodes matched, but not, per node, the incoming typed links that answer "where is it used".

**Decision (2026-12-16):** the scan and semantic-seed strategies were removed (commit history keeps them); neither beat the walk, and each adds a flag, code, and cost. Tuning stops here: the remaining idea (grouping incoming typed links per packed node) was suggested by a single benchmark task and would need held-out tasks to avoid fitting the test. `collect_context` ships as experimental at the measured level: equal quality, about a quarter fewer calls on the agency graph, about 60% fewer on the reference fixture.

**2026-12-18, grouped incoming links and first-call wording.** Sonnet 5.5 answering and judging, graph tools only, 3 runs per task. Eight new held-out "where is X used" tasks were written before the change existed, against counts read from the compiled graphs: 5 on a product-positioning graph and 3 on the agency graph, covering complete lists, lists over the 15-link cap, and a negative. Those task sets name client data, so they are kept out of this repository. Arms: A standard tools; B 0.14.0 pack (flat `edges`); C incoming links grouped on each packed node (`nodes[].incoming`); D = C plus the first-call tool description and server instructions. "F" means the agent was told its first call must be `collect_context` (`SPANDREL_FIDELITY_JEV_FIRST=1`).

| Comparison | Runs per arm | Score | Calls per task | `get_references` per task |
|---|---|---|---|---|
| Held-out, pack shape: BF vs CF | 24 | 0.72 vs 0.79 | 3.1 vs 2.8 | 0.92 vs 1.04 |
| Held-out, tool vs none: A vs BF | 24 | 0.58 vs 0.72 | 4.5 vs 3.1 | 0.88 vs 0.92 |
| Agency graph (10 tasks): B vs C vs D | 30 | judge 8.37 / 8.64 / 8.35 | 6.5 / 5.4 / 3.5 | 0.87 / 0.57 / 0.67 |

What this supports:

- Grouping incoming links does not reduce `get_references` calls; agents make about one either way. It is size-neutral (same packs within 5% on 7 replayed goals), passed every hard gate when the pack was used (24/24 vs 22/24), and scored slightly higher. It ships as a clearer shape, not a measured saving.
- Adoption was the larger gap. With the 0.14.0 wording the agent called `collect_context` in 13 of 54 unprompted runs (0 of 24 held-out); with D's wording, 51 of 54. On the agency graph that cut calls 47% against B and tokens 10%, at equal judge scores. On the held-out tasks D used fewer calls than A (4.3 vs 4.5) but more tokens (234k vs 155k), and kept checking the pack where the forced arm, told to use the pack first, did not (2.8 calls).
- Two hard gates failed correct answers and were replaced: `acme-account-lead` rejected any mention of Rahim, which the richer pack made the agent cite as Globex's lead (now a judged signal), and `seo-patterns-deployed` required "SEO Analysis Routine" after the graph renamed the node to "Analysis routine".

**2026-12-18, final ranking with fewer bodies.** The cookbooks for choosing among many candidates (TypeSafe's infinite-cardinality choice and skill suggestion) suggested replacing body triage: re-read the strongest candidates with longer text, decide with one Choice question, and pair it with a per-candidate "fits" Noul so code can open nothing. Arms: B = the merged pack (#63); R = the final ranking (open 1 body at Choice ≥ 0.8, else up to 3, none if no candidate fits ≥ 0.3), hop questions naming their candidate, YAML on the MCP surface. Eleven new held-out tasks were written before R existed (6 on the agency graph, 5 on this repository's docs graph): 5 focused lookups (two answerable only from a body), 2 where-used, 2 relational, 2 negatives. Sonnet 5.5 answering and judging, `collect_context` forced first, 5 runs per task.

| Arm | Score | Judge (0–10) | Calls per task | Agent tokens per task | Hard gates |
|---|---|---|---|---|---|
| B | 0.847 | 8.45 | 1.29 | 90k | 54/55 |
| R | 0.845 | 8.42 | 1.16 | 66k | 54/55 |

R matches B on every task type, including the two lookups whose answer is only in a body, with 27% fewer tokens (23% on the agency graph, 31% on the docs graph); calls fell most on the negatives. The final request takes about 0.2 s and 28k input tokens on the docs graph. Two name gates rejected correct answers (an abbreviation for a client's name, and "code-repo" for "Code repo") and were removed before a re-run of those two tasks in both arms. In 3 of 5 re-runs per arm, the agent wrote its first tool call as text and made no calls; this affects both arms equally.
