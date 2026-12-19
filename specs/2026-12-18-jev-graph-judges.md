# Jev graph judges — `spandrel audit --judge`

Status: implemented, first round of live tuning done (2026-12-18; see Measured). Code: `src/audit/judge/`. Contract: `src/audit/judge/types.ts`.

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


Planted-weakness test (same day). I copied `docs/` and planted 8 weak node descriptions, 3 weak link descriptions, 1 duplicate page and 1 conflicting page. The unchanged nodes served as controls.

- **First pass, original questions.** Planted problems flagged: 7 of 8 nodes, all 3 links, the duplicate, and the conflict. False positives on controls: 0. The miss was a description that plainly contradicts its body: the combined `agrees_with_body` question read it as 0.39 (unsettled). Two near misses had the right node but the wrong reason: a list of contents scored as a claim, and a description copied from a sibling was not matched to that sibling.
- **Body question split.** `agrees_with_body` asked two things (off-topic, or contradicted). It is now `body_contradicts_description` and `body_about_description`, and either one raises `body_mismatch`. I compared the wordings side by side in one request across 5 planted and 10 control nodes. The contradiction question scored planted contradictions 0.78 and 0.94 and every control 0.09 or below.
- **Duplicate question split.** `same_entity` ("the same thing, so that one page could replace the other") also asked two things. It flagged `/content-model/links` and `/patterns/linking` at 0.75: one subject, but different jobs. A duplicate now needs `same_subject` yes and `one_page_redundant` yes. Scores for the redundancy question: the planted duplicate 0.92, the links/linking pair 0.27, other pairs 0.25 or below. I also tried asking in each direction whether a page says something the other does not. That version failed: it answered 0.91 for a page whose body is identical.
- **Check on new cases.** A second planted copy used cases I had not tuned on: two new description-vs-body contradictions, an off-topic description, and a page that repeats half of another under a new name. All 4 were caught (the duplicate at 0.93 / 0.93). Clean `docs/` with the new questions gave 0 node findings, 0 duplicates, 6 `judged_no_reason` and 14 missing links. A full run is now 231 requests, about 350K input tokens.


Private graphs (same day, run with the owner's approval; the graphs are not named here). Four graphs: 95, 288, 107 and 53 nodes. Requests: 565, 2,011, 553 and 261, about 5.5M input tokens in total, 0 failures. Reading the findings exposed two more sources of noise. Both fixes only remove questions, so the corrected counts below come from the same answers without a rerun:

- **Ancestor pairs counted as missing links.** On the 288-node graph, 87 of 357 missing links were between a page and its parent or child, and 8 more were with a further ancestor or the root. A reader reaches those by walking up. Candidate pairs where one page is an ancestor of the other now count as linked: they are still checked for duplicates and conflicts, but never suggested as links.
- **"Doesn't say why" on a collection's links to its members.** 69 of 144 `judged_no_reason` findings were links from a page to its own child, with descriptions that say what the member is (e.g. a persona summary). For those links the reason is membership, so `description_says_why` is no longer asked; the other description questions still are.

| Finding | 95 | 288 | 107 | 53 |
|---|---|---|---|---|
| missing_link | 90 | 262 | 69 | 20 |
| weak_edge_description (no reason / generic / contradicts target) | 0 / 1 / 0 | 75 / 25 / 4 | 4 / 10 / 0 | 4 / 0 / 0 |
| weak_description (all subkinds) | 5 | 42 | 1 | 2 |
| link_mismatch | 2 | 4 | 0 | 0 |
| duplicate_node / content_conflict | 0 / 0 | 5 / 6 | 0 / 0 | 0 / 0 |

Spot checks on the 288-node graph:
- **Correct:** a page whose description gives a newer status than its body does (body_mismatch); a page that later pages repeat (duplicate).
- **False positive:** two `owned-by` links to the right owner flagged as contradicted (p 0.69 and 0.78). The type is not declared in that graph, the `owner:` frontmatter field is not in the state, and the bodies use the word "owner" in another sense. A narrower wording ("names a different holder of this role") cleared both, but on three synthetic wrong-relationship cases it missed a `depends-on` to a retired system (0.45 vs 0.96). The original wording stays. The fix is in the state (see Next).
- **Missing links:** about 2 in 3 of a 10-pair sample on the 95-node graph were useful; the rest were ancestor pairs, now removed. On the 288-node graph, 110 of the 262 have needs ≥ 0.7; the rest come from refers-yes with needs unsettled. Many are pages without frontmatter that link each other by relative paths the compiler does not resolve.


## Missing links are a ranked list

Decided 2026-12-18. Relevance decides whether a link is suggested; "a reader would need it" does not, because whoever walks the graph chooses from the link description whether to follow it. So `needs = no` no longer vetoes a relevant link (`needs = yes` still rescues an unsettled relevance). Each pair gives one suggestion, in the more relevant direction, since backlinks cover the reverse. Suggestions print last as one list, most relevant first, at most 3 per source page (`--judge-max-links N`), so a fixer can work down it. The run reports how many the cap held back. Each carries its relevance as `score` in JSON.

Live on `docs/`: 10 suggestions, 0.94 down to 0.61. On the four private graphs, recomputed from the stored answers: 90 / 262 / 69 / 20 directional findings become 54 / 155 / 37 / 13. Those are lower bounds, because the stored runs did not record links the old `needs = no` veto dropped.

## Next

1. Live tuning on `docs/` (public content) with user approval and a budget: read individual answers per question, compare wordings side by side in one request, keep payloads for rerun (`JudgeRunOptions.onRequest`).
2. Claim-level conflict checks (extract facts, then one Noul per fact against the other page).
3. Whether `refers=no, needs=yes` (prerequisite-style link) should warn.
4. Repeated-fact check: flag a volatile fact (status, owner, date, amount) restated away from its home page, before the copies drift into a conflict. Advisory only; deliberate summaries must not be flagged.
5. Edge state: add the source's scalar frontmatter fields that name the link's role (e.g. `owner:`), so `relationship_contradicted` can see the fact that settles it.
