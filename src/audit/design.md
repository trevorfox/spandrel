# Audit Subsystem — Design

The audit subsystem detects low-signal labels in compiled graphs. Names, descriptions, and link descriptions are the authoring surface that gates agent traversal — sloppy authoring at composite-node and collection-index level compounds across every traversal.

The discipline lives in `/patterns/authorship` and the methodology in `specs/2026-05-10-authoring-audit-heuristics.md`. This module is the implementation of the cheap heuristics from the spec.

## Scope

Cheap, pure detection functions. Three principles:

1. **Pure functions, no I/O.** Each heuristic takes a description (plus context) and returns a `Finding` or `null`. Callers compose with their own iteration over the graph. Compiler integration, CLI batch reports, and tests all consume the same functions.
2. **Conservative thresholds.** Defaults match what caught the cases in the 2026-05-10 sweep. Thresholds are function arguments so callers can tune without editing constants.
3. **Advisory only.** No heuristic emits a hard error. The compiler should surface findings as warnings; the user decides whether to act.

## Out of scope

- **Embedding-based heuristics** (sibling-distinctiveness, body-vs-description coherence, semantic-similarity-to-children). These require a model endpoint and are mid-cost; they belong in a separate module that calls into this one as a baseline.
- **LLM-as-author rewrites.** Suggesting concrete improvements is high-cost and tool-specific (skill, viewer drawer, CLI with model access). The `spandrel-author` skill handles write-time suggestions; this module just detects.
- **Graph traversal.** This module never reads the graph. The compiler-integration layer (separate module) walks the graph and calls `auditNode` per node.

## Heuristics implemented

| Heuristic | What it catches | Default threshold |
|---|---|---|
| `detectTocOverlap` | Description tail enumerates child node names | overlap ≥ 0.5, ≥ 3 matches |
| `detectVagueQualifiers` | Description uses placeholder words ("various", "related", etc.) | ≥ 2 matches |
| `detectTopicOpening` | Description starts with How/What/Why and is short | ≤ 15 words total |
| `detectThinness` | Composite node has very short description | < 8 words |
| `detectTautology` | Description restates the node's own name with little else | < 5 other substantive words |
| `detectMissingEdgeDescription` | Typed link has null/empty/whitespace description and type is not self-evident | self-evident allowlist: `["child-of", "part-of"]` |
| `detectTautologousEdgeDescription` | Link description equals the link type or the target path stem | exact equality (case-insensitive) |
| `detectThinEdgeDescription` | Single-word description on a typed non-`mentions` edge | ≤ 1 word after trim |
| `detectAbsoluteStaleness` | Node hasn't been updated in N days; counted once for the graph | > 180 days |
| `detectNewerLinkedPages` | A page this one links to was updated later | ≥ 30 days later |
| `detectDifferentialStaleness` | Node updated long before median neighbor | > 365 days gap |
| `detectHighFanInLowFreshness` | Heavily-referenced node hasn't been touched | in-degree ≥ 5, age > 365 days |

Edge-level detectors, like the edge judge, see only links an author declared. The compiler sets the type and description of a link in a page's text, so a finding about them would fault the author for something they did not write. `src/links/inline.ts` tells the two apart by looking the link up in the page's frontmatter.

Edge-level detectors all emit the same `weak_edge_description` finding kind; the specific failure mode (`missing`, `tautologous`, `thin`) lives in `detail.subkind` and is reflected in the finding message. One kind covers all three to keep the warning vocabulary small.

The staleness detectors share a single `Finding.kind = "staleness"`; `detail.subkind` tells them apart (G2 pattern). They need only `updated` on the nodes, from git or any other source. Without dates they stay silent.

- **Age alone is counted once**, as `graph_age` on the root page, out of the pages that have a date. Half of a real graph can be older than 180 days and still be right, so a finding for each page hides the others. `detectAbsoluteStaleness` does the counting; `auditNode` does not call it.
- **`linked_newer` waits 30 days.** A change within a month is usually part of the same work. On a made-up graph of 200 pages that were all edited within a month, 7 days would report 95 pages and 30 days none. Waiting longer changes little.
- **At most 5 findings from one page.** A page that more pages than that link to is a common one, such as a glossary, and its changes rarely concern each of them. The limit counts links, not dates, so findings do not come and go with other pages' edits.
- **Which link types count** is for the graph to say: `follow_changes` in `_links/config.yaml`, read through `src/links/follow.ts`. Unknown types count, because leaving one out would hide findings without a sign.
- **Told once.** A page that is a year behind its surroundings (`differential`) gets no `linked_newer`.
- **Identity leaves out the linked page**, because another can become the newest.

## Prioritization (WS-C2)

The audit pass produces a flat list of findings. `buildPriorityQueue` in `priority.ts` groups them by node and ranks each node so that the highest-blast-radius problems surface first.

**Score formula** — linear, transparent, debuggable:

```
score = findingCount * weights.findings
      + inDegree    * weights.inDegree
      + ageDays     * weights.age
```

Defaults (`DEFAULT_WEIGHTS`):

| Weight | Value | Rationale |
|---|---|---|
| `findings` | `1.0` | Baseline. One point per finding. |
| `inDegree` | `1.5` | In-degree dominates raw count: a hub node's findings cascade through every traversal that touches it, so a 1-finding 4-ref node outranks a 2-finding leaf. |
| `age` | `0.005` | Slow ramp — roughly 1.8 points per year. Recent edits shouldn't drown out signal, but a multi-year-stale hub really should rise. |

**Null `updated` is treated as 0 age**, not "infinitely old". A fresh file with no git history shouldn't be penalized harder than the oldest file in the repo. The `scoreBreakdown.ageDays` field still carries `null` so the renderer can show "age: n/a" instead of misleadingly showing 0d.

**Negative ages are clamped to 0** (clock skew, future-dated commits). The score formula is monotonic in age, so negatives would subtract from the score — undesirable.

**Tiebreak is alphabetical by path.** Stable across runs, doesn't depend on Map iteration order.

`buildPriorityQueue` is pure — no I/O, no `new Date()`. The CLI (`cli-audit.ts`) joins the store-side metadata (in-degree via the same `link`-edge sweep `audit-pass.ts` uses; `updated` from `addGitMetadata`-augmented nodes) and passes it in. Non-audit `ValidationWarning`s (e.g. `broken_link`) are filtered out before ranking — only the six audit-pass warning types feed the queue.

## Levels

`levels.ts` says how much each finding matters. `buildPriorityQueue` ranks pages by how much is wrong with them; levels rank problems by what they do to an answer. Both exist because "which page needs work" and "what should I fix first" are different questions.

Decisions:

- **The level is a property of the kind of finding**, in one table. A model never rates importance: the same problem would get different ratings on different days, and no one could argue with the rule.
- **Facts come from fields, never from new message patterns.** Warnings carry `subkind`, `relatedPath`, `linkType` and `data`. `READERS` in `levels.ts` reads the same facts from the messages of findings stored before the fields existed. A new warning sets its fields; it needs an entry there only so that `shapeWarnings` can check its message against them.
- **Identity does not depend on whether the fields are there.** Products store it. Where an old message did not name the linked page (a description that repeats its link, a link type that is not allowed), identity leaves that page out although the field has it.
- **Links are counted one way for ranking**, `countIncomingPages`: pages, not links, without links to itself. The audit pass and `--priority` still count every link, because their thresholds, messages and JSON depend on it.
- **No Node imports**, so a web page can use the same rules as the command line.

Adding a warning type: add it to `WARNING_SUBKINDS` in `src/compiler/warning-types.ts`, place it in `BY_WARNING_TYPE`, give it `WORDS`, and add an example to `test/finding-fixtures.ts`. `tsc` and `test/finding-levels.test.ts` fail until all of that is done.

## What this module is *not*

- Not a config file. Tuning happens via function arguments at the call site, not via YAML in the graph. If a graph wants stricter or looser thresholds globally, the compiler-integration layer reads a config; this module stays pure.
- Not opinionated about action. It only emits findings. Whether to suggest a rewrite, surface a warning, or auto-fix is the caller's problem.

## Integration points (planned)

- **Compiler advisory warnings.** Compiler walks the graph after compilation, calls `auditNode` per node, and emits `weak_description` warnings (one per finding, with the finding `kind` as a sub-code). Non-blocking; surfaced in compile output and the build manifest.
- **`spandrel audit` CLI.** Standalone batch report: runs `auditNode` over the whole graph, outputs structured JSON or human-readable findings.
- **`spandrel-author` skill.** Activated at write time; calls `auditNode` against the file being edited and surfaces findings inline.

All three consume the same module. Same heuristics, same thresholds (unless a caller overrides).

## Judged tier (Jev graph judges)

`src/audit/judge/` adds an opt-in tier (`spandrel audit --judge`) where a System One model (Jev, via `DecisionProvider`) answers narrow typed questions about edges, nodes and candidate pairs, and plain code turns the answers into the same advisory warnings. Spec: `specs/2026-12-18-jev-graph-judges.md`.

Invariant — **one request per object**: every judgment about one edge, node or pair is asked in a single request, so the state is sent once and the questions run in parallel. `ObjectJudge.buildRequest` takes one object and returns one request, which enforces it. Question wording and thresholds for each object type live in one module (`judge/questions/<type>.ts`); the truth table that maps answers to warnings lives in that judge's `interpret`. A failed call is reported as a failure, never read as a "no".

Judged missing links form a ranked worklist rather than a set: one per pair, ordered by relevance (`ValidationWarning.score`) and capped per source page. Relevance decides; whether a reader *needs* the target does not, because consumers choose which edges to walk from the edge description.

Frontmatter values take part as facts: the node judge compares each short value with the body, and the edge judge reads the source's values when asking whether a relationship is ruled out. When a field states the same relationship (it names the link's target, and its key matches the link type and runs the same way), code treats the relationship as confirmed and asks neither validity question.

**Access boundaries.** The pair judge never suggests a link from A to B when an audience that can read A (`description` or higher) cannot see that B exists (`exists` or higher). `judge/access.ts` evaluates this with `AccessPolicy`, not a matcher of its own, and takes the config as an optional input (`JudgeGraph.access`), so a host that keeps its graph in a database applies the same rule. An unusable config blocks every suggestion and fails the run, because treating it as "no config" would turn the rule off silently. Duplicate and conflict checks ignore the boundary, so judge output is for someone who may read the whole graph.

**Links are judged as sentences.** The validity question reads source, type and target as subject, verb and object. Asking what a type "names" misread types that are also nouns (`tests`, `guides`).
