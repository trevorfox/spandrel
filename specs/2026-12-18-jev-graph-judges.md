# Jev graph judges — `spandrel audit --judge`

Status: implemented, not yet tuned against the live API (2026-12-18). Code: `src/audit/judge/`. Contract: `src/audit/judge/types.ts`.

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

## Decisions made at merge

- **Yes/no definitions go in Noul `criteria`**, not inline in the question text. `DecisionProvider` gained the optional `criteria: { true, false }` field the API accepts.
- **Node judge: one question per sibling** (`fits_sibling_<i>`, sibling named in the question) instead of one "distinct from siblings" question over a sibling list in state. The warning names the confusable sibling(s); siblings are no longer in state.
- **Edge judge: two validity questions.** `target_fits_link_type` (is the target the right kind of thing) and `relationship_contradicted` (does either page rule this specific relationship out). Contradiction framing so links whose relationship is simply unstated are not flagged. Subkinds: `link_mismatch.judged_wrong_kind`, `link_mismatch.judged_contradicted`.
- **Pair judge: linked pairs skip the should-link and link-type questions** (code knows `linked` before the request, so they can't change the outcome); only duplicate and conflict are asked, and `link_types` is left out of state.
- **Pair excerpts are chosen by shared rare terms** (`sharedTerms`, `excerptByTerms`): the paragraphs where both pages mention the same names, figures or dates, rarest terms first, plus each body's first paragraph. A leading-paragraph cut hid contradictions stated late in long bodies.
- **One excerpt module** (`judge/excerpt.ts`) for all three judges.

## Measured

`docs/` (59 nodes, bootstrap-stage graph): `--judge-plan` → 461 requests (edges 333, nodes 54, pairs 74). TF-IDF at the default `minScore` 0.12 surfaces 74 pairs, 74% already author-linked — a precision signal for the generator on this graph; re-tune on a mature graph.

First live run (2026-12-18, same graph): 461 requests, ~668K input tokens, 0 failures, ~5 s at the default concurrency.

- **Edges.** 231 of the 333 edges were `mentions` edges the compiler makes from links in the body, with the anchor text as the description. Judging them produced 303 of the 305 description findings and both `link_mismatch` findings. All were noise, because the author wrote neither the type nor the description. The edge judge now skips them, as the heuristic audit already does (`audit-pass.ts`). After the change: 103 requests and 5 `judged_no_reason` findings. All five are descriptions that summarize the target's contents without saying what the source uses it for, which is a fair call.
- **Nodes.** 54 requests, 0 findings. That fits this graph: its descriptions were written to `/patterns/authorship`. It is not yet evidence that the node judge catches weak descriptions. That needs a graph with weak ones.
- **Pairs.** 74 requests: 13 missing links and 1 duplicate. Most missing links are onboarding or deployment pages that discuss a concept page without linking to it (for example `/onboarding/concepts` → `/content-model`, p=0.91). The duplicate, `/content-model/links` vs `/patterns/linking` (p=0.75), is borderline: they cover the same subject from the spec side and the authoring side, but neither could replace the other.

## Next

1. Live tuning on `docs/` (public content) with user approval and a budget: read individual answers per question, compare wordings side by side in one request, keep payloads for rerun (`JudgeRunOptions.onRequest`).
2. Claim-level conflict checks (extract facts, then one Noul per fact against the other page).
3. Whether `refers=no, needs=yes` (prerequisite-style link) should warn.
