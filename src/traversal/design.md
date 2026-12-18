# Traversal module (`src/traversal/`)

System One guided graph traversal for one-shot context-pack assembly. Spec: `specs/2026-12-10-jev-context-traversal.md`.

## Responsibilities

- **`decision-provider.ts`** — Minimal `DecisionProvider` interface (`noul` and `score` primitives) plus `createJevProvider`, a zero-dependency `fetch` adapter for TypeSafe AI's `POST /v1/systemone`. Uses an injectable `fetchImpl` test seam matching `src/audit/embedding-provider.ts`.
- **`fit-pack.ts`** — Trims a pack to the MCP size limit (`MAX_PACK_CHARS`, 45,000). Claude Code replaces a tool result over about 50,000 characters with a 2KB preview (measured on 2.1.346), so an oversized pack never reaches the model. Only the MCP tool applies it; library callers get the untrimmed pack.
- **`collect-context.ts`** — Core `collectContext(store, policy, actor, provider, options)` engine. Walks the graph from caller-chosen `start` path(s) toward `goal`, reading node descriptions and typed edge metadata only, then opens selected node bodies at the end with an optional body-triage pass when over budget.

## Opt-in

The engine runs only when a host passes a `DecisionProvider`. The CLI builds one only for `spandrel mcp --jev` (`src/cli-mcp.ts`). We rejected enabling it whenever `TYPESAFE_API_KEY` is present: the key may be in the environment for unrelated work, and the feature sends graph content to a third party. `--jev` without a key warns and degrades to the standard tools, so a plugin shipped with the flag still serves its graph to recipients who have no key.

## Key invariants

1. **System Two picks entry + goal; System One walks.** The consuming agent chooses `start` and `goal`; Jev makes parallel per-hop `open`, `walk`, and comparative `done` judgments.
2. **Recall-biased exploration.** Cheap Jev hops use low `traverseThreshold` (`0.25`), moderate `openThreshold` (`0.45`), and high `doneThreshold` (`0.85`). Stopping is evaluated only *between* hops so fan-out queries inspect every sibling in the current frontier.
3. **Access policy enforced before any external call.** Nodes below `"description"` never enter Jev's `state`, `coverage`, or `runnerUps`. Full bodies are gated at `"content"` before packing. Hop 0 is seeded with nodes matching the goal's keywords (two or more for multi-word goals), so a walk from a broad start can reach a deep node. Seeds match on path, name and description, and on the body only where the actor has `"content"`; they never use edge text or snippets. Seeding on a body or edge the actor cannot read would tell the provider, and the pack, where a word appears. Matching the whole goal as one phrase was rejected: a natural-language goal almost never appears verbatim, so it seeded nothing.
4. **Negative-proof coverage, with its limits stated.** `coverage.bySource` records inspected neighborhoods so an empty `nodes` array still gives the main model evidence of what was checked. Caps report what they cut (`edgesOmitted`, `inspectedOmitted`, `frontierDropped`); a silent cap would turn "not listed" into a false "not there".
5. **Boundary edges stay in the pack.** Typed links from packed nodes and runner-ups to unopened nodes are kept, ranked by the relevance of the node they touch. Keeping only edges with both ends opened was rejected: when the token budget dropped a node, the relationship the walk had followed disappeared with it, and the agent re-fetched references one node at a time.
6. **Links into a packed node are listed on that node.** Each packed node carries `incoming` with the full visible count, at most 15 listed, and `more` (the exact `get_references` call) whenever the list is partial; `edges` keeps only links that do not point at a packed node. Incoming lists and `edges` share one 60-link budget in relevance order, so the pack size is unchanged. In a flat list the agent could not tell whether a node's links were complete, and called `get_references` on each node to check. Asking the decision model to choose which incoming links to keep was rejected: "where is X used" asks for all of them, and a filtered list would not be trusted.
7. **Never return an empty pack by running out of hops.** If nothing has been opened when `maxHops` is reached and there is still somewhere to walk, the walk continues up to the hard cap of 6. An empty pack sends the main model back to walking the graph itself.
8. **Body triage is bounded.** Only the strongest `2 × maxNodes` opened nodes are triaged, and their excerpts share a 40,000-character budget. An unbounded request (40+ bodies of 6,000 characters) was rejected by the provider and failed the whole call.
9. **Graceful degradation.** If body triage fails, the pack is cut by the walk's own confidence instead. Other provider errors surface as structured fallback guidance on the MCP surface rather than crashing the server.
