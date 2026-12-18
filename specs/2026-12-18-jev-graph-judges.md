# Jev graph judges — `spandrel audit --judge`

Status: in progress (2026-12-18). Code: `src/audit/judge/`. Contract: `src/audit/judge/types.ts`.

## Goal

Use Jev (TypeSafe System One) to make the narrow language judgments the regex heuristics in `src/audit/heuristics.ts` and the cosine threshold in `src/audit/missing-links.ts` can only approximate: whether an edge is valid, whether a description is any good, whether two nodes should link, duplicate each other, or conflict. Findings stay advisory `ValidationWarning`s; `spandrel audit --judge` is opt-in and needs `TYPESAFE_API_KEY`.

## Rules (all judges)

1. **Bundling rule: every judgment about one object goes in one Jev request.** Object types: edge, node, candidate pair. Validity and description quality of an edge are one request; should-link, link type, duplicate and conflict for a pair are one request. Structural via `ObjectJudge.buildRequest(obj) → one DecisionRequest`.
2. **Judgments from Jev, decisions in code.** Questions are narrow and observable. Each judge's `interpret` is a truth table in plain code; every combination of answers — including a Noul in the unsettled band (0.3–0.7) — has a defined outcome.
3. **Wording and thresholds in one module per object type**: `src/audit/judge/questions/{edge,node,pair}.ts`. No question text anywhere else.
4. **State passes the human test**: names not raw ids where possible, only the fields the questions need, bodies trimmed deliberately (cut at paragraph boundaries, with a recorded budget), no empty lists.
5. **A failed call is an error, not a no.** `runJudge` collects `JudgeFailure`s; the CLI reports them and exits non-zero if any occurred.
6. **Choice is always paired with a companion Noul** asking whether any option fits.
7. **Never assert exact probabilities in tests.** Tests use a mock `DecisionProvider` and assert the truth table: given these answers, these warnings.
8. **No live API calls from tests or agents** without explicit user approval (cost + private graph content).

## Judges

### 1. Edge judge (`judge/edges.ts`, `questions/edge.ts`) — impact #1 + #2

Object: one `link`-type `SpandrelEdge` (hierarchy and `authored_by` edges are skipped).

State: `source` {path, name, description, body excerpt}, `target` {path, name, description, body excerpt}, `link` {type, type_description (from `_links/config.yaml` when declared), description}.

Questions (one request): target plays the role the link claims; edge description says why the target matters to the source; description is specific to this pair (not generic); description agrees with what the target says. Warnings: `link_mismatch` (validity fails), `weak_edge_description` with `[weak_edge_description.judged_<subkind>]` (quality fails). Edges with no description skip the description questions (the cheap heuristic already flags them).

### 2. Node judge (`judge/nodes.ts`, `questions/node.ts`) — impact #3

Object: one node (`kind !== "document"`).

State: the node {path, name, description, body excerpt}, its parent {name, description}, sibling {name, description} list, child names for composites.

Questions (one request): description states a claim about the thing (not a list of contents, not a topic label); a reader could tell this node from its siblings by description alone; description agrees with the body; description says what the node is for / when to open it. Warnings: `weak_description` with `[weak_description.judged_<subkind>]`.

### 3. Candidate pairs (`judge/candidates.ts`) — impact #4

TF-IDF over name + description + body (frontmatter stripped, collection-common terms down-weighted), top-k cosine neighbours per node, pure and offline. `mergeCandidatePairs` unions TF-IDF pairs with embedding pairs (from `findMissingLinks` output when `--semantic` is on), dedupes unordered pairs, records each generator's score, and marks `linked`.

### 4. Pair judge (`judge/pairs.ts`, `questions/pair.ts`) — impact #5 + #6 + #7

Object: one `CandidatePair`.

State: `a` and `b` {path, name, description, body excerpt}, declared link types.

Questions (one request): A refers to what B describes; B refers to what A describes; someone acting on A would need B (and vice versa); Choice of link type A→B over declared types + companion Noul "any type fits"; A and B describe the same entity; A and B state contradictory facts about the same subject. Warnings: `missing_link` (judged; only when `!linked`), `duplicate_node`, `content_conflict`. Conflict v1 is pair-level; claim-level extraction is a follow-up.

## CLI (integration, after the four judges land)

`spandrel audit --judge [--judge-scope edges,nodes,pairs] [--judge-concurrency N]`. Default scope: all. Prints a request count before running; failures reported separately.
