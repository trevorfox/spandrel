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
- **Edge judge: two validity questions.** `target_fits_link_type` (is the target the right kind of thing; reworded, see "Link types that read as nouns") and `relationship_contradicted` (does either page rule this specific relationship out). Contradiction framing so links whose relationship is simply unstated are not flagged. Subkinds: `link_mismatch.judged_wrong_kind`, `link_mismatch.judged_contradicted`.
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


Two rules follow from how Spandrel graphs are built, not from any one graph:

- **Pages on the same branch are never suggested as missing links.** A reader reaches a page's ancestors and descendants through the hierarchy. Such pairs are still checked for duplicates and conflicts.
- **A link from a page to its own child is not asked why it exists.** The reason is membership, and a good description says what the member is. The other description questions are still asked.

Nothing here is tuned to a particular user's graph. Wording, cutoffs and rules must hold for any Spandrel graph; a finding on one graph is a reason to look for a general cause, not to add a special case.

## Missing links are a ranked list

Decided 2026-12-18. Relevance decides whether a link is suggested; "a reader would need it" does not, because whoever walks the graph chooses from the link description whether to follow it. So `needs = no` no longer vetoes a relevant link (`needs = yes` still rescues an unsettled relevance). Each pair gives one suggestion, in the more relevant direction, since backlinks cover the reverse. Suggestions print last as one list, most relevant first, at most 3 per source page (`--judge-max-links N`), so a fixer can work down it. The run reports how many the cap held back. Each carries its relevance as `score` in JSON.

Live on `docs/`: 10 suggestions, 0.94 down to 0.61.

## Frontmatter

A fact kept in frontmatter and again in the body drifts when only one is edited. No field name is special: every short value is treated alike, whatever the graph calls it.

**Frontmatter vs body (node request).** Each short value (`judge/fields.ts`: scalars and lists of scalars, at most 12; no links, URLs, emails, long text, or values that repeat the page's address) gets two questions that name the field: `field_contradicted_<i>` (the body gives a different current value) and `field_outdated_<i>` (the body describes a stage the field says is over, or the reverse). They are separate judgments: "lost" above "we are waiting for a reply" contradicts nothing outright. Either yes raises `[content_conflict.judged_frontmatter]`, one per page, naming the fields. Pages with fields send up to 8,000 characters of body instead of 1,500, because a fact past the cut cannot be checked.

**Frontmatter on links (edge request).** The source's fields are sent with `relationship_contradicted`, so a link that disagrees with a field can be caught. When a field states the same relationship (it names the target, and its key matches the link type, as `owner` does `owned-by`), code treats the relationship as confirmed and asks neither validity question. The key must also run the same way: `owner` does not confirm `owns`, nor `replaced_by` `replaces`. The match is on the words themselves, for any field and any link type. A field that names the target for another reason (`replaced`, `former_owner`) goes to Jev with the question.

**Cutoffs stay at the shared defaults.** Scores near 0.7 move a little between runs, so a finding there can come and go. Moving a cutoff to settle one case is fitting to that case.

Duplicate findings say the overlap may be intended, since Jev judges whether pages repeat each other, not whether they should.

## Access boundaries

A suggestion to link A to B, once followed, writes B's path into page A. If some reader of A may not know B exists, the link leaks it.

**Rule.** Never suggest a link from A to B when any audience that can read A cannot see that B exists.

- *Can read A*: level `description` or higher on A. Links are served from that level. At `exists` a reader gets A's path and name, never its links.
- *Can see that B exists*: level `exists` or higher on B.
- *Any audience*: anonymous, identified and authenticated actors with no known identity (they get the default role), and every role named under `roles` or `policies`. Member identities resolve to one of those roles. An actor with several roles gets the highest level any of them grants, so the rule holds for a combination whenever it holds for each role.

Levels come from `AccessPolicy.resolveLevel` with each page's frontmatter, as on every wire surface, so deny rules count. There is no second matcher (`judge/access.ts`).

**Direction.** Each pair still gives one suggestion. When the more relevant direction is blocked, the other is offered only if it is allowed and its own answers pass the truth table. It is never a flipped copy.

**Requests.** Duplicate and conflict are asked for every pair, across boundaries too, so no request is dropped. A blocked direction's link-type questions are left out. Its relevance is still asked, in the same request, because that is the only way to report a true count: the run prints how many pairs had a blocked direction as their best suggestion. The rule applies before the per-page cap, so blocked suggestions use up no places.

**No config, or a broken one.** No `_access/config.yaml` means an open graph, and nothing changes. A config that cannot be read, parsed or evaluated leaves who-can-read-what unknown: no missing links are suggested, the other findings still print, the run says what is wrong and exits 1. (`loadAccessConfig` returns null for both a missing and a misshapen file, so the audit uses `readAccessConfig`, which tells them apart.)

**Hosted callers** set `JudgeGraph.access` to `linkAccess(config)` with a config from any store, or to `linkAccessFromPolicy(policy, audiences)` for their own policy. The CLI uses the same input. `runJudges` returns the count as `heldByAccess`.

**Not covered.** `--semantic` on its own prints raw cosine `missing_link` candidates that no judge has read, and they do not follow this rule. The judged list replaces them whenever the `pairs` scope runs.

**Who may read the findings.** Duplicate and conflict findings name both pages of a pair, which may sit on either side of a boundary. They carry paths and probabilities, never page text. Other judged findings name link targets and frontmatter fields. That is right for the CLI, which the graph's owner runs on files they can already open. A hosted caller must show judge output only to someone who may read the whole graph, and must not show findings page by page to a page's readers.

**Dates.** A date is sent and shown as the day alone (`2026-05-01`), also when a store returns it as an ISO string.

## Links about the page itself

A link can be about the page rather than its subject: `owned-by` from a page about a supplier to the person here who looks after it. Read as a sentence about the supplier, it looks like the wrong kind. A field that confirms the link settles it without the model (see Frontmatter).

**Tried and rejected: a looser question for types without a description.** It accepted any one common sense of the type, also one about the page itself. Both wordings were asked in one live request per link, on 60 invented links whose types had no description. Flagged means a probability of 0.3 or lower.

| Links | Current wording | Looser wording |
|---|---|---|
| 24 right | 0 flagged, 3 unsure | 0 flagged, 0 unsure |
| 24 wrong | 18 flagged, 6 unsure | 0 flagged, 17 unsure, 7 called right |
| 12 about the page itself | 0 flagged, 9 unsure | 0 flagged, 0 unsure |

The looser wording caught no wrong link, not even a web shop `owned-by` standup notes (0.32), and the current one raised no false alarm. So every type gets the current question. Do not try a looser wording again without a new idea.

## Link types that read as nouns

Investigated 2026-12-18, after `link_mismatch.judged_wrong_kind` fired on a correct `tests` link between two collection pages.

**Cause.** The question asked whether the target is "what the link type names" and the kind of thing such a link "points to". Many types read as a noun as well as a verb (`tests`, `guides`, `plans`, `surveys`). Read as a noun, `tests` names a page of tests, so the thing being tested looks like the wrong kind. Types such as `owned-by` and `depends-on` have one reading and scored well.

**Not the cause.** Declaring the type helps little: the worst case moved from 0.08 to 0.11. Adding "or what it lists when it is a collection page" to the question did not help either.

**Change.** The question now asks whether the link makes sense read as a sentence: source as subject, type as verb, target as object. Thresholds are unchanged. All wordings were compared side by side in one request per link, on invented pages:

| | old wording | new wording |
|---|---|---|
| Correct links called wrong, 13 links, undeclared and declared (26) | 2 | 0 |
| Correct links called wrong, 14 held-out links, including noun types such as `owner` | 2 | 0 |
| Real mismatches caught, 10 links, undeclared and declared (20) | 11 | 14 |
| Real mismatches caught, 11 held-out links | 8 | 9 |
| `docs/`, 103 links: called wrong / unsettled | 0 / 12 | 0 / 1 |

The reported link itself was not replayed, because its graph is private. The closest invented copies (two collection pages whose descriptions only list their children, joined by an undeclared `tests` link) scored 0.54 and 0.41 with the old wording, low but above the cutoff, and 0.80 and 0.81 with the new one. Links whose type is also the source's plural (`guides`, `surveys`, `plans`) scored 0.08 to 0.10, and were flagged.

It is not better on every link: a few mismatches the old wording caught now read as unsettled, which gives no warning. A third wording ("could something like `source` have that relationship to something like `target`?") was more lenient still and caught only 6 of the 11 held-out mismatches.

## Next

1. Live tuning on `docs/` (public content) with user approval and a budget: read individual answers per question, compare wordings side by side in one request, keep payloads for rerun (`JudgeRunOptions.onRequest`).
2. Claim-level conflict checks (extract facts, then one Noul per fact against the other page).
3. Whether `refers=no, needs=yes` (prerequisite-style link) should warn.
4. Repeated-fact check: flag a changeable fact (status, owner, date, amount) written out in more than one page, before the copies drift into a conflict. Prototyped, not shipped: Jev recognizes a repeat, but cannot tell a careless copy from a page meant to hold copies (logs, dated records, generated tables), nor a changeable fact from one that never changes. It needs a general way to mark such pages first.
