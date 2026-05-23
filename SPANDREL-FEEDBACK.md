# Spandrel Detector Tuning Feedback

Running list of false positives and detector behavior worth feeding back to the spandrel framework. Captured during EA-OS and client audit cycles.

## 1. Docs inconsistent with 0.6.0 lowercase-companion hard error

**What's correct:** `docs/content-model/design-md.md` codifies the rule:
> "Lowercase `design.md` was accepted in 0.5.0 with a `companion_file_lowercase` deprecation warning; 0.6.0 requires the uppercase canonical name (`DESIGN.md`)."

**What's stale:** Other doc pages still write lowercase `design.md` in their prose, contradicting the 0.6.0 rule. Pages spotted while triaging the EA-OS audit blocker:
- `/architecture/compiler` — "Companion files (`design.md`, `SKILL.md`, `AGENT.md`, `README.md`)..." — lowercase `design.md` against uppercase siblings, jarring inconsistency
- `/onboarding/guardrails` — checklist mentions `design.md`
- `/onboarding/concepts` — references `[design.md](...)`
- `/onboarding/paths/empty` — "populate each collection directory with `index.md` and `design.md`"
- `/onboarding/paths/survey` — same pattern
- `/onboarding/paths/code` — tree diagram uses lowercase
- `/onboarding/templates/code-repo`, `/onboarding/templates/saas-startup`, `/onboarding/templates/consulting-agency`, `/onboarding/templates/personal-repo`, `/onboarding/templates/product-strategy` — all have "## design.md starters" sections and reference paths like `/clients/design.md`
- `/onboarding/templates/business-strategy`, `/onboarding/templates/sales-memory`, `/onboarding/templates/regulated-audit` — stub language still references `design.md`
- `/deployment/hosted` — references `src/storage/design.md`
- `/architecture/{access-policy,mcp,rest,storage}` — references `src/{access,server,rest,storage}/design.md` (these are *implementation* paths inside the spandrel source tree, not companion-file references — separate question whether the implementation tree got renamed; if not, this is correct and not stale)

**Suggested sweep:** A find-replace across `docs/**.md` swapping prose mentions of `design.md` → `DESIGN.md` for the companion-file case. The `src/*/design.md` references inside `/architecture/*` are separate and depend on whether the implementation tree itself uses uppercase.

**Impact:** Users (including agents) reading the onboarding pages learn the deprecated form and then get blocked by the 0.6.0 hard error. Came up directly while triaging EA-OS — 13 lowercase `design.md` companion files seeded across the graph because past authoring matched the docs, which were stale.

## 2. `weak_edge_description.missing` fires on body-inline `mentions` edges that duplicate already-described typed frontmatter edges

**What's happening:** Spandrel extracts a `mentions` edge from every inline markdown link in body prose. When that link's target already has a typed edge from the same source node in frontmatter — and that typed edge carries a substantive description — the `mentions` edge is functionally a duplicate that has no place to put a description.

**Two body shapes observed during the Definite audit:**

*Shape A — "Tool-stage / Team-stage" prose lines on SPICED-shaped scenarios.* The body opens with a line like:
```markdown
Tool-stage: [`patchwork`](/icp/tool-stages/patchwork) primarily, sometimes [`starter-bi`](/icp/tool-stages/starter-bi).
Team-stage: [`no-data-staff`](/icp/team-stages/no-data-staff).
```
The frontmatter already declares typed `manifests-in` edges to those same three targets, each with a substantive description. The body sentence around the link IS the description; the inline links exist for navigation. Detector fires 3 missing-description findings per scenario.

*Shape B — bulleted body refs with `— description` trailing prose.* Files like `/objections/connector-coverage-gap` and `/objections/chatgpt-already-using` use this form:
```markdown
- [`/product/capabilities/all-in-one-system`](/product/capabilities/all-in-one-system) — single-platform handles ingestion across API, file, and custom paths
```
The author *did* write a description (after the em dash). The detector doesn't parse the trailing prose as the edge description, so it fires `missing` even though the description is right there inline.

**Confirmed occurrences (Definite audit, 2026-05-11):**
- `/positioning/scenarios/outgrown-spreadsheets` — 3 (patchwork, starter-bi, no-data-staff)
- `/positioning/scenarios/stack-build-stalled` — 3 (building-stack, no-data-staff, single-analyst)
- `/positioning/scenarios/legacy-tools-decaying` — 3 (legacy-mature, single-analyst, data-team)
- `/positioning/scenarios/consolidation-burden` — 2 (modern-stack-built, data-team)
- `/positioning/scenarios/ai-failed-on-messy-data` — 1
- `/positioning/scenarios/bottleneck-data-person` — 1
- `/positioning/scenarios/ai-forward-from-day-one` — 4
- `/objections/connector-coverage-gap` — 5 (Shape B)
- `/objections/chatgpt-already-using` — 5 (Shape B)
- `/objections/enterprise-security-procurement` — 4 (Shape B)
- `/icp` — 2 (table-cell links to children that have typed `contains` edges)

29 mis-fires; ~25% of all `weak_edge_description.missing` findings remaining after the audit cleanup pass.

**Suggested tuning (in order of preference):**
1. **Suppress when redundant.** If a `mentions` edge has a same-target typed-edge counterpart on the same source node, and the typed edge carries a non-empty description, downgrade the `mentions` finding to info or suppress entirely. This is the cleanest fix and matches the actual authoring intent — the relationship is already described.
2. **Parse the trailing `— prose` as description for Shape B.** Bulleted list items of the form `- [label](path) — description` are common enough in graph-style docs that the trailing em-dash prose is a worth-trying convention.
3. **Lower-confidence:** suppress inline `mentions` when surrounded by ≥10 words of body prose. Less reliable than (1) but covers Shape A where the prose around the link IS substantively the description.

**Impact:** During the Definite audit cleanup, ~30 findings were either ignored or required tracking as known-FP so the priority queue would surface real authoring gaps. The "missing-description" count overstated real authoring work by roughly 25%.

## 3. `weak_edge_description.tautologous` fires on body "Contents" / TOC list links

**What's happening:** Index pages typically include a "Contents" or "Members" section that lists their children. The convention is `- [slug](path-to-slug)`, where the anchor text equals the leaf slug. Spandrel parses each list item as an inline edge with description = anchor text = leaf slug = literally the target path's last segment. The tautologous detector fires once per child.

**Example:** `/product/capabilities/index.md` has 18 children. The body Contents list looks like:
```markdown
## Contents

- [ai-agent](/product/capabilities/ai-agent)
- [all-in-one-system](/product/capabilities/all-in-one-system)
- [connector-library](/product/capabilities/connector-library)
- ...
```
The detector fires 18 `tautologous` findings on this single section — even though the frontmatter already declares typed `capability` edges to each child with substantive descriptions.

**Confirmed occurrences (Definite audit, 2026-05-11):**
- `/product/capabilities` — 18
- `/evidence/accounts` — 15
- `/learnings` — 10
- `/positioning/scenarios` — 8
- `/personas` — 7
- `/positioning/value-themes` — 7
- `/campaigns` — 5
- `/positioning/alternatives` — 4
- `/guides` — 3 (after toc_overlap fix on description)
- `/positioning/collapses` — 2
- `/campaigns/io-workflows` — 1

79 mis-fires across 11 index pages — **100% of all `weak_edge_description.tautologous` findings remaining after the audit cleanup pass**. This single FP class is the entire residual tautologous count.

**Why it's not a real authoring gap:** Index pages list their children for human navigation in rendered HTML. The anchor text is meant to be the slug — that's how readers scan a list of siblings. Rewriting each line to add an annotation (`- [ai-agent](/product/capabilities/ai-agent) — Fi reads, writes, and acts...`) duplicates the substantive descriptions that already live on the frontmatter `contains` / `capability` edges.

**Suggested tuning (in order of preference):**
1. **Don't extract edges from list items in sections named "Contents", "Members", "Index", or "Subcollection".** Heading-aware suppression. Cleanest, matches the convention these sections are navigational TOCs, not relationship-bearing prose.
2. **Suppress when redundant.** Same rule as FP-2 above — if a same-target typed edge already exists in frontmatter, suppress the tautologous finding on the body link.
3. **Lower-confidence:** when an inline body link's anchor text exactly equals the target's leaf slug AND the link sits in a flat bulleted list (no surrounding prose), treat as TOC and suppress.

**Impact:** Tautologous count on the Definite graph collapses from 79 to ~0 with this rule. Every remaining tautologous finding after the audit pass is from this single pattern; no real tautologous-description authoring gaps were found anywhere.

## 4. `weak_edge_description.missing` doesn't distinguish self-describing types from generic vocabulary

**The question raised by repeated triage:** when does a typed edge actually need a per-edge description, and when does the type itself fully describe the relationship?

Some types are **self-describing verbs** — `<source> <type> <target>` is already a complete sentence with all the relationship's semantic content. Examples from EA-OS:
- `Robert --leads--> /clients/smn` → "Robert leads SMN" — done. A per-edge description like "Primary contact and day-to-day owner" is *additional* color, not the *only* place the relationship is articulated.
- `Robert --owns--> /core/services/google-ads` → "Robert owns google-ads" — type is the verb, source and target identify the parties.
- `Trevor --reports-to--> /core/people/founder` — same.

Other types are **generic vocabulary scaffolding** — the type tells you almost nothing; the per-edge description is the *only* place the relationship is articulated. Examples:
- `relates-to`, `mentions`, `references`, `connects-to` — these don't carry semantic content. Without a description, an agent reading the edge has no idea what the relationship actually is.

The audit detector currently fires `weak_edge_description.missing` whenever description is empty, regardless of which class the type falls into. That's right for `relates-to`-class types but wrong for `leads`/`owns`/`reports-to`-class types.

**This connects to 0.9.0's stated doctrine** ("the link-type registry is an authoring artifact, not an agent artifact" / "the two fields an agent sees on every edge — `linkType` (a self-explanatory label) and `description` (per-edge prose) — are the entire semantic surface"). The framework already says link types should be self-explanatory; the missing-description rule contradicts that for the cases where the type genuinely IS self-explanatory.

**Possible framework approaches (in order of preference):**
1. **Vocabulary classes built into the framework.** The link-type registry should declare each type's *class*:
   - `self_describing: true` — type is a complete verb; `<source> <type> <target>` is the entire relationship. Description optional. Audit doesn't fire `missing` on empty description.
   - `self_describing: false` (default for generic types like `relates-to`, `mentions`, `references`) — type is vocabulary scaffolding. Description carries the meaning. Audit fires `missing` AND additionally checks for under-use (see entry #5).

   Ship a default registry with the baseline 10 types pre-classified (e.g., `mentions`/`relates-to` as not-self-describing; `contains` as self-describing). Per-graph `_links/config.yaml` extends or overrides.
2. **Type-name heuristic.** Treat any single-word present-tense verb as self-describing. Less reliable than (1) but requires zero author work. Useful as a fallback when a graph doesn't declare classes.

**Why this matters:** Without this distinction, the audit can't tell authors *where they actually need to add prose*. Real-world authoring decision: when I see `description:` missing on a `leads` edge, should I add color or accept that the type says it all? Today every author makes that call independently and the audit can't help.

**Confirmed occurrences (EA-OS audit, 2026-05-11) across top 10 of priority queue:**
- `/core/people/robert.md` — 4 (`leads`, `owns` × 3)
- `/core/people/trevor.md` — 5 (`leads` × 3, `owns` × 2)
- `/core/people/segun.md` — 2 (`owns`, `works-with`)
- `/core/services/seo-content.md` — 2 (`owned-by`, `applied-to`)
- `/clients/definite/index.md` — 4 (`led-by`, `works-with`, `served-by` × 2)

~17 findings in the top 10 alone. Likely doubles across the rest of `/core/people/*.md` and other people/service-ownership patterns.

## 5. Missing detector — `vague_link_type` for overuse of generic vocabulary

**The inverse of entry #4.** Entry #4 identifies that *self-describing* types don't need descriptions because the type carries the relationship. This entry identifies the opposite problem: when *generic vocabulary* types (`relates-to`, `mentions`, `references`) are used in places where a more specific type exists, the graph loses signal and the agent can't reason about the relationship.

**The authoring failure mode:** Author has a real semantic relationship in mind ("this q2 direction *prioritizes* the spandrel project") but reaches for `relates-to` instead of `prioritizes`. The frontmatter ends up with edges like:

```yaml
links:
  - to: /projects/spandrel
    type: relates-to
  - to: /core/people/trevor
    type: relates-to
  - to: /core/people/robert
    type: relates-to
```

These are technically valid but information-sparse. An agent traversing the graph sees a `relates-to` and learns nothing — it has to fall back on the description (if any) or read the source body. The graph's primary semantic surface (`<source> <type> <target>`) carries zero signal.

**Two specific authoring smells to flag:**
1. **Dense clusters of `relates-to` from a single source** — when one node has ≥3 `relates-to` edges, it's almost always under-specified. The author meant something more specific but defaulted to the generic type.
2. **`relates-to` where a typed-edge vocabulary exists in the graph** — if the graph already declares `prioritizes`, `assigns-to`, `owned-by`, etc. in `_links/config.yaml`, the author *had* a more specific option and chose not to use it.

**Suggested new finding kind: `vague_link_type`**
- Fires when:
  - A node has multiple outbound edges using `relates-to`/`mentions`/`references` (the not-`self_describing` class from entry #4)
  - AND the graph's `_links/config.yaml` declares non-trivial vocabulary beyond those generics
- Severity: advisory (same as other audit findings)
- Message: `"Node has N \`relates-to\` edges; consider whether a more specific type from your registry (\`prioritizes\`, \`assigns-to\`, ...) better describes each relationship"`

**Combined with entry #4, this gives the audit a coherent two-class model:**

| Type class | Empty description? | If overused? |
|---|---|---|
| Self-describing (`leads`, `owns`, `reports-to`) | Fine, no warning | (no parallel issue) |
| Generic (`relates-to`, `mentions`, `references`) | `weak_edge_description.missing` fires | `vague_link_type` fires when used densely |

This lets authors see *both* failure modes:
- "You have a `relates-to` edge with no description — add prose."
- "You have 7 `relates-to` edges from this node — consider whether some should be typed more specifically."

**Confirmed occurrences (EA-OS audit, 2026-05-11):**
- `/` (root) — 7 `relates-to` edges to top-level subdirs (some of which duplicate the hierarchy edge entirely)
- `/core/direction/q2-2026` — 8 `relates-to` edges to projects + people (all of which have a more specific meaning the author could express)
- `/clients/index.md` — 2 `relates-to` to `/core/services`, `/core/people` (could be `served-by`/`staffed-by` or similar)
- `/core/services/index.md` — 2 `relates-to` to `/patterns`, `/clients` (could be `informs`/`delivers-to`)

19 `missing`-description findings across these 4 nodes that aren't really missing-description issues — they're vague-type issues. The author's correct response isn't to add prose to the `relates-to` edges; it's to either remove them (where redundant with hierarchy) or replace the type with something specific.

**Impact on the EA-OS queue:** Currently these 19 findings show as `weak_edge_description.missing`, mixed in with the real missing-description authoring gaps on `relates-to` edges elsewhere. With the split, the audit could tell EA-OS authors "fix these 19 by replacing the type, not by adding prose" — a categorically different action.

## 6. `topic_opening` over-fires on collection-index descriptions

**What's happening:** The `topic_opening` detector fires when a node's description "leads with topic-style framing without enough substance." It fires on collection-index nodes whose descriptions legitimately name the topic and give examples — the canonical "What's here / How this works" framing that's actually *correct* for a collection landing page.

**Examples (EA-OS, 2026-05-11):**
- `/core/services/index.md` — `description: "What EA sells — the offerings we take to clients and prospects"` (12 words). Reads as "What EA sells" → topic-style opening. But this is exactly what a `/core/services` description should say: name the topic, characterize the collection.
- `/core/ops/index.md` — `description: "How the practice runs — ClickUp, Google Workspace, automation, agents, day-to-day tooling"` (12 words). Same shape: name the topic, list examples of what's inside.

**Why this is reasonable authoring:** At a collection-index node, the description's job is to tell an agent "if you're looking for X, you're in the right place." Leading with "What X" or "How Y" is a discoverability-friendly opening. The detector treats this as topic-only thin content, but at the collection level it's *appropriate* — and the body of the index page carries the substantive content.

**Where `topic_opening` IS still useful:** Leaf nodes whose descriptions only name the topic without context. E.g., a persona node with description `"Solo data person at startup"` (topic-only, no situational signal) — that's the real authoring gap the detector should catch.

**Suggested tuning:**
1. **Suppress on nodes where `kind == composite` AND the node has ≥3 children.** Collection-index pages by definition introduce a topic with members; topic-style framing is correct authoring there.
2. **Lower-confidence:** Suppress when the description ends with a list of examples (em-dash + comma-separated nouns), which is a recognizable "topic + examples" pattern.

**Confirmed occurrences (EA-OS audit, 2026-05-11):**
- `/core/services` — 12-word description, collection of 4 services
- `/core/ops` — 12-word description, collection of multiple ops areas

Only 5 total `topic_opening` findings in the EA-OS queue; not as dense as #2/#3/#4, but the *signal* is misleading: both flagged nodes are exactly the kind of well-authored collection-index that the framework should celebrate, not flag.

## 7. `stub_marker` doesn't distinguish framework-emitted scaffold stubs from human TODO markers

**What's happening:** The `stub_marker` detector fires when a body contains any of: `TBD`, `TODO`, `WIP`, `[placeholder]`, `(auto-generated stub)`. These are treated as one finding kind, but they represent two different authoring states:

| Marker | Meaning | Source |
|---|---|---|
| `TBD` / `TODO` / `WIP` | Human author noted "come back and finish this" | Written by author |
| `[placeholder]` | Template literal awaiting substitution | Template scaffolding |
| `(auto-generated stub)` | **Framework's own scaffolding tool emitted this verbatim** | Spandrel itself (or its tooling) |

**Repro:** `/clients/smn/memory/index.md` in EA-OS:
```yaml
---
name: "Memory"
description: "Composite node for memory (auto-generated stub)."
---

# Memory

Composite node for memory (auto-generated stub).
```
Identical text in `description` and body — this is a recognizable scaffolding template. Spandrel's own `init` / `mkdir`-equivalent tooling emits this when creating a new composite.

**Why this matters:** The audit is correctly identifying these as un-authored, but the *source* of the un-authoring is meaningful:
- `(auto-generated stub)` = "this node was just created by spandrel scaffolding and needs first-pass authoring" — addressing it is *write the first version*
- `TBD` / `TODO` = "the author was here, wrote some, paused" — addressing it is *finish what's in progress*

Conflating them makes the priority queue noisier, especially because auto-stubs tend to score high (high in-degree if other nodes already link to them as parents) but represent ~no authoring effort to clear (one paragraph to replace boilerplate).

**Suggested tuning:**
1. **Split into subkinds.** `stub_marker.framework_scaffold` (matches `(auto-generated stub)` literal or any future spandrel-emitted boilerplate) vs `stub_marker.author_todo` (matches `TBD`/`TODO`/`WIP`) vs `stub_marker.template_placeholder` (matches `[placeholder]`). Same warning kind, different subkind in the message prefix — same pattern as `weak_edge_description.{missing,tautologous}`.
2. **Optional: lower the audit score weight for `framework_scaffold` subkind.** These are usually fast cleanups; weighting them equally with substantive TODOs pushes "trivial cleanup" to the top of the queue ahead of real authoring gaps.

**Confirmed occurrences (EA-OS audit, 2026-05-11) — 34 total stub_marker findings:**
- 16 are `(auto-generated stub)` (framework_scaffold subkind) — e.g., `/clients/smn/memory`, `/clients/smn/strategy`, `/clients/upguard/memory`, `/clients/definite/constellation/{data,scripts,tests}`, `/clients/definite/seo/raw`, `/scripts/seo/clients`
- 14 are `TBD` (author_todo subkind) — e.g., `/clients/pet-registration`, `/clients/looker-pros`, `/clients/360e`, `/clients/upguard`, `/clients/datacoves`, `/clients/inner-balance`, `/clients/energybot`
- 1 is `TODO`
- 3 are `[placeholder]` (template_placeholder subkind) — all under `/patterns/seo/service-page-workflow-template/`

Almost half are the framework's own scaffolding output. Worth tracking separately.

## 8. `thin_body` and `weak_description.thin` over-fire on pure-container composites

**What's happening:** A meaningful number of composite nodes exist *purely as containers* — their job is to group children, not to carry substantive body content. The thresholds (50 words for composite body, ~8+ words for composite description) treat these as authoring gaps when they're actually a valid structural pattern.

**Two recognizable container patterns:**

**Pattern A: "Pure folder" composites** — body is 0 or near-0 words, description is 2-7 words:
- `/clients/upguard/n8n` — 0-word description "n8n workflows", 0-word body. The directory exists to hold `*.workflow.json` files.
- `/patterns/seo/service-page-workflow-template/{config,workflows,steps,source-content}` — 2-word descriptions, 0-word bodies. Pure structural containers in a template's directory layout.
- `/clients/definite/constellation/data/{cache,exports}` — 8-word body, 2-word description. Output artifact containers.
- `/scripts/seo/clients` — 8-word body. Script-data container.

**Pattern B: "Light-coordination" composites** — body and description are brief because the substantive content lives in the children:
- `/core/identity` — 13-word body, 7-word description; children carry mission/values.
- `/clients/definite/crawl-results` — 20-word body, 7-word description; children are the actual crawl outputs.
- `/core/direction` — 30-word body; child `q2-2026.md` carries the actual direction.

**Why this is reasonable authoring:** Forcing 50-word bodies on every composite would push authors to write throat-clearing prose ("This collection contains... see children below for...") that adds zero signal and inflates the graph with low-value text. Container composites are a recognizable, valid pattern — the framework's own template scaffolds (auto-generated stubs, see entry #7) are themselves pure containers.

**Suggested tuning:**
1. **Detect "container" composites and apply lower thresholds.** A composite is a "container" if its body word-count + description word-count are both well below threshold AND it has ≥2 children carrying substantive content. Suppress `thin_body` and `thin` for these.
2. **Alternative: schema-driven.** A `DESIGN.md` could declare `kind: container` for collections that are pure folders (think `scripts/`, `data/`, output-artifact directories). Audit treats these differently.
3. **Lower-confidence:** Heuristic based on naming — directories named `data/`, `cache/`, `exports/`, `config/`, `tests/`, `scripts/`, `workflows/` are almost always containers. Built-in skip list for common container names.

**Confirmed occurrences (EA-OS audit, 2026-05-11):**
- `thin_body` (27 total) — at least 14 are container composites: `/clients/upguard/n8n` (0w), `/patterns/seo/service-page-workflow-template/{config,workflows,steps,source-content}` (0w each), `/clients/definite/constellation/{data,scripts,tests}`, `/clients/definite/constellation/data/{cache,exports}`, `/clients/definite/crawl-results`, `/scripts/seo/clients`, `/clients/definite/seo/raw`
- `weak_description.thin` (14 total) — at least 8 are container composites: same set as above

Combined, ~22 of these 41 findings are "container composites" being held to the wrong threshold. Roughly 50% FP rate within these two finding kinds.

## 9. `stub_marker` doesn't skip inline code spans / fenced blocks

**What's happening:** The detector fires on any `TODO` / `TBD` / `WIP` / `[placeholder]` / `(auto-generated stub)` substring anywhere in the body — including inside inline code spans where the marker is being *documented as a literal placeholder*, not used as an author-TODO.

**Repro:** `/clients/upguard/n8n/repeatable-content-production-workflows.md` line 116:
```markdown
Both prototypes contain `<<TODO>>` placeholders for the GitHub repo, content path, and target branch. Replace before importing.
```
The `<<TODO>>` is inside backticks because it's a literal placeholder string that lives in the n8n workflow JSON files. The author isn't TODOing the doc — they're documenting the placeholder syntax that the importer needs to replace. Detector fires `stub_marker.author_todo` anyway.

**Precedent in spandrel:** This pattern was already fixed for `broken_link` in 0.7.1 — the changelog says *"`broken_link` no longer flags inline links inside fenced code blocks or inline code spans. Pattern docs use `[Acme](/clients/acme)` inside ` ``` ` examples to illustrate the linking syntax; those aren't real edges. Link extraction now strips fenced code blocks (` ```…``` `, `~~~…~~~`) and inline code spans (`` `…` ``) before scanning prose."* Same logic applies to stub markers — documenting `` `TODO` `` is not a TODO any more than illustrating `` `[Acme](/clients/acme)` `` is a real link.

**Suggested fix:** Apply the same code-span/fenced-block stripping that `broken_link` uses before scanning for stub markers. Single-line change to the stub_marker detector's input preprocessing.

**Impact:** Small absolute count (1 confirmed occurrence so far) but the cost of leaving it is higher than the count suggests — any documentation node that *talks about* template-placeholder patterns or stub syntaxes (which is common in design/decomposition docs) gets falsely flagged. Future-proofing: as more EA OS workflows document the placeholder conventions used by n8n / template engines / code generators, this FP class will grow.

## 9. Design question — should index-page Contents lists be hand-authored or compiler-generated?

Entry #3 proposes detector-side tuning to suppress tautologous findings on body "Contents" lists. That fix is correct **given the current authoring convention** (hand-author the Contents list in body markdown). But the deeper question is whether that convention is the right one. The detector FP is downstream of a structural choice the framework hasn't taken a position on.

**Three positions on the question:**

*A — Hand-authored Contents (current convention).*
- ✅ Author controls ordering, editorial grouping (e.g., `## Cross-functional / executive` vs `## Data function` in `/personas/jtbd/index.md`), inline annotations after each link, and "see also" inclusions of non-children or backlog items.
- ✅ Plain markdown renders correctly anywhere — GitHub, raw editor, VS Code preview — without running the compiler.
- ❌ Drift inevitable: add a child file and forget to add it to Contents; remove a child and leave a broken link; rename a child and break the anchor. Spandrel doesn't currently catch any of these.
- ❌ Duplicate edges: every body link generates a `mentions` (or tautologous) edge alongside the typed frontmatter edge — the FP class entry #3 documents. 79 mis-fires in the Definite graph, all from this convention.
- ❌ Doubles authoring work for what is structurally the same information (the typed `contains` edge in frontmatter + the body link).

*B — Compiler-generated Contents (no body list at all).*
- ✅ Single source of truth — frontmatter `contains` edges. Adding a child regenerates the index at compile time.
- ✅ FP classes #2 and #3 evaporate entirely. No body links to extract.
- ✅ The `description` field on `contains` edges (which Spandrel already wants per entry #4) becomes the inline annotation in the rendered list — same effort, no duplication, lives in the right place.
- ❌ Raw markdown view loses the enumeration. An author looking at the file in their editor sees frontmatter + body intro but not "what's actually in here."
- ❌ Editorial groupings (the JTBD index splits children into 3 sections) need either per-child `group:` metadata or per-parent `groups:` config — slightly more ceremony, but tractable.

*C — Hybrid (`{{ children }}` directive in body).*
- The body holds the *narrative* (intro, "what differs from sibling collections", backlog notes, cross-collection "see also" links) — same as today.
- The compiler injects the *enumeration* via a marker like `{{ children }}` or `{{ children where group="exec" }}`.
- Example body for the JTBD index:
  ```markdown
  # JTBD — Jobs to be Done

  [narrative about what a JTBD is and what isn't]

  ## Cross-functional / executive
  {{ children where group="exec" }}

  ## Data function
  {{ children where group="data" }}

  ## Backlog — single-account candidates
  - enable-non-technical-team — ...
  - already-paid-the-stack-tax — ...
  ```
- ✅ Preserves editorial grouping (the most useful affordance of hand-authored Contents) without forcing the author to maintain the list of children.
- ✅ Eliminates the FP classes — no body links to extract, since `{{ children }}` is a directive not a list of links.
- ✅ Single source of truth on `contains` edges with descriptions; the directive renders them with formatting.
- ✅ Author can still mix non-children content (backlog items, "see also") freely in the same body section.
- ❌ Requires a small templating layer in the compiler. Spandrel's compile pipeline would need to recognize and resolve `{{ children }}` (and ideally `{{ children where ... }}`).
- ❌ Raw markdown view shows `{{ children }}` literal text instead of the list — same tradeoff as B but with body narrative intact.

**Recommendation: hybrid (C) is strictly dominant if the templating layer is cheap.**

If the Spandrel compile pipeline can accept a `{{ children }}` directive without significant cost, C wins on every axis except raw-markdown rendering — and even that loss is minor because the body still contains the editorial narrative and backlog content. The directive serves the same purpose as a hand-authored Contents list with zero drift risk and zero detector FP.

If the templating layer is *not* cheap (e.g., compile pipeline is pure markdown-to-HTML with no extension points), fall back to A with the detector-side fix in entry #3 (heading-aware suppression of `Contents`/`Members`/`Index`/`Subcollection` sections). That's the pragmatic local optimum without changing the compile pipeline.

Position B (no body Contents at all) is theoretically clean but loses the editorial flexibility authors actually use in practice — the JTBD index's three-section grouping and backlog list disappear unless every grouping decision moves into edge metadata. Higher ceremony for the author than C, no offsetting benefit.

**Why this belongs in framework-level feedback rather than per-graph authoring guidance:**

The FP we're observing in entry #3 is the symptom of a convention the framework hasn't endorsed but doesn't discourage. Per-graph authors can each pick A, B, or C independently, leading to inconsistent body conventions across Spandrel graphs and inconsistent FP-rates from the audit. A framework-level position — either "we recommend hand-authored body Contents with heading-aware detector suppression" or "we recommend `{{ children }}` directives and provide the renderer" — would let authoring guides like `/onboarding/concepts` codify one approach and would let the audit confidently treat departures from it as authoring gaps.

**Connection to entries #4 and #7:** This entry interacts with several others. Entry #4 (self-describing vs generic types) gives `contains` edges a clearer role — they're self-describing, so authors only need to add the `description` field when they want the inline annotation. Entry #7 (framework-scaffold vs author-TODO stub markers) is relevant because `(auto-generated stub)` text is itself a Contents-list-shaped placeholder — if C is adopted, the scaffolding template should emit `{{ children }}` rather than empty Contents lists. The Spandrel `init` tooling is upstream of the convention.

**Open question for the framework:** does Spandrel's compile pipeline already have an extension point for body directives? If yes, position C is implementable; if no, the cost of adding one needs to be compared against the recurring authoring cost of A + the FP noise it generates (79 findings in Definite alone, likely similar order in EA-OS).

## 10. YAML quoting friction — `description:` values with embedded backticks-containing-colons fail first compile at high rate

**What's happening:** Authoring `_planning/` from scratch (2026-05-13 session, 50 nodes seeded in one sitting), 14 of 50 frontmatter blocks failed the first compile with `invalid_frontmatter` warnings. Every failure was the same root cause: a `description:` value that contained backtick-wrapped tokens with internal colons (e.g. `` `kind: document, navigable: false` ``, `` `weak_edge_description: tautologous` ``, `` "Reused: Claude Code subprocess..." ``) parsed as a YAML nested-mapping start because the value wasn't quoted.

**Failure pattern examples (caught on real first-pass authoring):**
- `description: Companion files compile as \`kind: document, navigable: false\`` → js-yaml sees `kind:` mid-value as a key attempt.
- `description: \`spandrel author-fix --propose\` runs an LLM call...` → leading backtick + colon-containing prose later.
- `description: SHIPPED precursor. Reused: Claude Code subprocess pattern...` → `Reused:` at column 43 reads as a key.
- `description: Polish work: tighter auto-load triggers...` → `Polish work:` reads as a key.
- `description: Phase 5 long-view — Shared collection pattern: a client's KB...` → embedded `pattern:` reads as a key.

Fix in every case: wrap the whole value in double quotes.

**Why this is real-bite-rate friction, not user error:**

The author (me) has been reading and writing Spandrel frontmatter for months and still hit this on **28% of nodes**. The mistake mode is invisible at write time — the prose reads as clearly intended; YAML disagrees silently and rejects the whole node. The eventual fix is mechanical (add quotes), but the lookup cycle of "see warning → read YAML output → mentally find the colon → quote the value → recompile" is meaningful per-node friction and compounds across a 50-node seed pass.

This is the strongest evidence to date for the P1 backlog item **friendlier YAML parse errors** (currently tracked at `ROADMAP.md` § P1 and `_planning/features/friendlier-yaml-errors.md`). The argument has been "the rule is in guardrails.md, but compile shouldn't kill on first failure; warn + continue." After this session's data, the bar is higher: the framework should also nudge toward the *fix* — when a parse error occurs on a `description:` field and the value contains an unquoted backtick-segment or colon-segment, the warning should say:

> `_planning/features/document-nodes.md` line 3: description value contains `:` outside quotes. Wrap the value in double quotes: `description: "..."`.

That single addition would have turned every one of my 14 failures from "stop authoring, debug" into "edit-add-quotes, continue."

**Connection to authoring tools (`/features/spandrel-lint-fix`):** A `spandrel lint --fix` mode that auto-quotes `description:` values containing colons would be a one-shot mechanical sweep that doesn't need any judgment. Cheap implementation; high marginal value at exactly the moment the author is least patient (first-pass authoring of a new graph).

**Impact:** Without this fix, every new Spandrel graph pays this friction. With Spandrel positioned to onboard *new* users authoring *new* corpora (per the priority lens that landed in this same session), this is the friction that bounces those users.

## 11. `unlisted_child` over-fires on composites that use frontmatter link-rail as primary navigation

**What's happening:** The compile of `_planning/` (2026-05-13, 64 nodes, 274 edges) produced **58 of 64 warnings as `unlisted_child`** on the three collection index nodes (`/stories`, `/features`, `/roadmap`). Every child got flagged: "Node /features has child /features/cannon-hosting not mentioned in its content."

**Design tension:** The index nodes I authored use frontmatter `links` as the primary navigation surface — every child of `/features` is reached via an annotated link in the index's frontmatter, with a per-child description that explains its role. The body intentionally doesn't enumerate the same children again, because:

1. The description is already in the link; repeating it in the body is duplicate authoring surface.
2. `/patterns/authorship` discourages topic-style descriptions, and body enumeration ("This collection contains: foo, bar, baz, …") is exactly the TOC-style anti-pattern that #6 documents.
3. The viewer renders frontmatter links as a navigation rail; body content adds *substance over and above the rail*, not duplicates of it.

So the detector is firing on a valid composite-node authoring pattern. The author is doing what `/patterns/authorship` recommends; the detector says they're missing something.

**Two ways the detector could resolve this without losing its catch power:**

*Option A — frontmatter-link-aware suppression.* If `unlisted_child` fires because a child path doesn't appear in the body content, but that same child path *does* appear as a `to:` value in the parent's frontmatter `links` array, suppress the warning. The parent has acknowledged the child; the location of the acknowledgement (frontmatter vs body) is an authoring-style choice.

*Option B — opt-in / opt-out via frontmatter flag.* The parent declares `nav: link-rail` (or similar) to signal "I rely on frontmatter `links` for nav, suppress `unlisted_child` for me." Default behavior unchanged; authors who use link-rail pattern explicitly opt in.

Option A is strictly better — it requires no author action and aligns the detector with the natural authoring mode.

**Why this matters:** This detector class fires loudly on graphs authored well per current pattern docs. 58 warnings on a 64-node graph is enough noise to drown the few stub-marker and thin-body warnings that *are* substantive. Authors will learn to ignore audit output, which defeats the audit's purpose.

**Connection to entries #3, #6, #8:** Same class of issue — detectors that catch real authoring gaps in *some* graph shapes but fire false-positive in others. The pattern here is identical to entry #6 (`topic_opening` on legitimate collection-index descriptions): the detector encodes one authoring style as the default and treats every other style as an error.

**Suggested action:** Option A as a D-0-style detector tuning patch. ~20 LOC: in the `unlisted_child` check, also scan the parent's frontmatter `links[].to` values; if the child path matches, skip the warning.

## Meta-observation from the same session — Spandrel-on-Spandrel works

Building `_planning/` was the first time I authored a new Spandrel graph end-to-end from a single conversation, with the goal of using the graph itself to plan Spandrel work. Outcome: 64 nodes, 274 edges, clean compile after fixing the YAML issues above. The graph is now the working planning surface for Spandrel and dogfoods the framework on its own development.

What this means for the framework:

- **The friction points found are real, not theoretical.** Every observation in entries #10 and #11 came from authoring a real graph for a real purpose with real intent, not from a contrived test corpus. That's the kind of feedback that calibrates better than synthetic dogfood.
- **The priority lens that landed this same session (procedural-drafts + bring-existing-content) is itself in the graph.** Future agents reading `_planning/stories/procedural-drafts` will get the priority context directly from the MCP server instead of relying on me to remember it across sessions.
- **The patterns embedded in `/patterns/authorship` and the `spandrel-author` skill held up.** Every story and feature node was authored with substantive descriptions, load-bearing edge descriptions, and no TOC-style framing — and the graph reads clean. The pattern doc earns its weight.

The single biggest leverage move surfaced by this session: **enable Spandrel to self-host its planning surface so the priority context is queryable by future agents**, not just by future-me reading a markdown file. `_planning/` now does this for Spandrel; the same pattern should ship as one of the personal-corpus template examples.

## 12. Plugin = Graph convergence — Spandrel graphs can be Claude Code plugins

**The insight (surfaced 2026-05-13):** Spandrel graphs and Claude Code plugins have non-overlapping filesystem requirements. By adding three files — `.claude-plugin/plugin.json`, `.mcp.json`, and shaping `skills/<name>/SKILL.md` to satisfy both consumers — a Spandrel graph repo becomes a valid Claude Code plugin. One repo, one git history, one deployment, two consumers. Two distribution systems converge.

**Why it works without compromise:**

- **Spandrel** reads markdown with frontmatter under conventional paths; ignores binaries, scripts, JSON, dotfiles, non-markdown assets.
- **Claude Code plugin loader** reads `.claude-plugin/plugin.json` + designated component directories (`skills/`, `agents/`, `commands/`, `bin/`) + JSON configs (`.mcp.json`, `hooks/hooks.json`, `settings.json`). Ignores arbitrary additional markdown.

Almost nothing overlaps in what they *care* about. The one overlap — `SKILL.md` files inside `skills/<name>/` directories — is content both consumers want, and their semantic interests don't conflict.

**What the convergence delivers:**

1. **Skills + knowledge ship and version together.** No coordination problem between "the skill code is updated" and "the graph it consumes from has the right shape." One `git pull` updates both.
2. **One install delivers the whole stack.** `claude --plugin-dir <repo>` loads the plugin AND starts an MCP server (via `npx -y spandrel mcp ${PLUGIN_DIR}`) that serves the bundled graph. Skills consume from the MCP. Self-contained.
3. **Skills become first-class graph citizens.** Discoverable via `context("/skills")`, queryable via `get_node`, governed by the same access policy as the rest of the graph. Not a separate distribution silo.
4. **Distribution unifies on git.** Private GitHub repo + `git clone` + `--plugin-dir` = full deployment path. No marketplace required for v1; marketplace becomes a curation layer over git repos when needed.

**Generalization beyond client engagements:**

> **Every Spandrel graph can optionally be a Claude Code plugin by adding three files. Every Claude Code plugin shaped to Spandrel conventions becomes a queryable knowledge graph.**

The unit of distribution for agent capabilities becomes a knowledge-graph-plus-skills bundle, hosted as a git repo, installable as a plugin. This is bigger than one client packaging — it's a positioning that Spandrel should formalize once at least one client engagement has shipped this shape.

**First instance:** Definite client engagement at `/Users/trevor/elegantatomics/clients/definite/`. Captured as `/features/definite-os-plugin` in the planning graph.

**Open framework questions surfaced by this direction:**

- Should `docs/patterns/plugin-as-graph.md` ship in the Spandrel framework KG once Definite validates the shape? Likely yes — generalizable, well-scoped, doesn't require framework code changes.
- Does Spandrel's compiler need any tolerance work for `.claude-plugin/` and `.mcp.json` at the graph root? Should already be a no-op (dotfile-prefixed), but worth verifying when the first plugin ships.
- Does the 0.5.0 document-nodes work fully cover SKILL.md as a composite-node *index* (not just a sibling companion)? The plugin-as-graph pattern wants `skills/<name>/SKILL.md` to be the composite's index, with companion `assets/` directories holding code. Validate when Definite is packaged.
- Should Spandrel's `spandrel init` get a `--with-plugin` flag that scaffolds the three plugin files alongside the graph skeleton? Useful once the pattern is codified; defer until first instance proves out.

**Connection to existing entries:** Entry #11 (`unlisted_child` over-fires on link-rail composites) becomes more important under this direction — when graphs are also plugins, having index nodes that read clean for *both* Spandrel and the plugin loader matters more. Link-rail composites are the natural shape for plugin-as-graph index nodes; the detector should accommodate them.

## 13. Skills consuming the graph via MCP relies on intentional path-redirect support

**The argument and its dependency.** The architectural case for skills consuming graph content via MCP (rather than reading filesystem-direct from `${CLAUDE_PLUGIN_ROOT}/...`) rests on a portability claim: *if the graph is restructured on disk, the MCP path stays stable, so the skill keeps working.* That claim only holds if Spandrel has a mechanism for intentionally setting up path redirects when paths *do* move — either via the existing rename primitive or via a redirect/alias mapping.

**Two scenarios that need framework support:**

1. **Rename of a referenced path.** Author runs `spandrel mv /voice/brand /brand/voice` to restructure. The shipped `graph-mutations` primitive rewrites every referrer's frontmatter `links[].to` field. But what about:
   - **Skill `consumes:` declarations** in `skills/<name>/SKILL.md` — these reference graph paths but aren't standard typed edges. Does `spandrel mv` know to rewrite them? Probably not today.
   - **External consumers** — other plugins, other agents, hand-written prompts — that referenced `/voice/brand` and aren't reachable by the mv command. They break silently the next time they're invoked.
   - **Skill bodies that reference paths in prose** ("call `context("/voice/brand")` to fetch...") — these are inline mentions, not typed edges. The current implementation surfaces them as `danglingMentions` but doesn't auto-rewrite.

2. **Path restructure without rename.** Sometimes the change isn't a single mv but a structural decision: "we want `/voice` to be reachable as both `/voice` (legacy) and `/brand/voice` (new canonical) until we sweep consumers." Today there's no way to express this — a path is either compiled or not. No alias, no shadow, no redirect.

**Proposed framework additions (two complementary, either alone is incomplete):**

- **Extend `spandrel mv` to rewrite skill `consumes:` blocks in the same repo.** When a path moves, scan `skills/*/SKILL.md` frontmatter for any `consumes:` entries whose `path` matches the source; rewrite to the destination. Same scope as the existing referrer rewrite, just covers a different frontmatter shape. Single-PR.
- **Add a path redirect/alias mechanism** — e.g., `_redirects.yaml` at the graph root, mapping old paths → new paths. The compiler resolves these at MCP serve time so consumers asking for the old path get content from the new one. Critical when consumers are out-of-repo (external skills, hand-written prompts, cross-graph references). Gives authors a deliberate way to say "this rename has a back-compat window."

**The deeper claim:**

> *Skills consuming via MCP is only architecturally cleaner than filesystem-direct **if** the framework treats graph paths as a stable API surface — with rename support that covers all consumer types and a redirect mechanism for the cases rename can't reach.*

Without that infrastructure, the "MCP decouples from filesystem layout" argument is aspirational, not load-bearing. A graph restructure breaks every skill referencing moved paths, just like a filesystem-direct skill would. The MCP layer only adds value when it adds *path stability*, not when it adds *another address space to keep in sync*.

**Connection to existing entries and roadmap:**

- Builds on the shipped `graph-mutations` primitive (Phase 2 work, already in production).
- The "rewrite frontmatter on write" policy from `graph-mutations` already established the normalize-on-write contract. Extending it to cover `consumes:` blocks fits the existing posture.
- Redirect/alias mechanism is net-new framework work; no current ROADMAP entry. Likely lives in `/features/path-redirects.md` (to be authored) and probably becomes a Phase 2.5 or Phase G-adjacent workstream.
- Pairs with the planned `consumes:` contract (`/features/skill-graph-contract`) — the contract declares what paths a skill needs; rename + redirect ensure those paths remain reachable as the graph evolves.

**Practical implication for the Definite plugin packaging (right now):**

Until the framework has both `spandrel mv`-covers-consumes and redirect support, skills inside the Definite plugin should treat their `consumes:` paths as a soft contract that requires manual sweeping on graph restructures. Author discipline: if you rename `/voice/brand` → `/brand/voice` in Definite, also grep `skills/*/SKILL.md` for `/voice/brand` and update. Annoying but tractable while the graph is small and the skills are few.

**Without this entry, the plugin-as-graph case overstates what MCP gives you.** Worth documenting in the framework's `docs/patterns/plugin-as-graph.md` when that ships: *"MCP decouples skills from filesystem layout — but path stability is still your responsibility until redirect support lands."*

## 14. The `consumes:` skill-to-graph contract — should this become a real standard?

**Current state (verified 2026-05-13 grep across `src/`, `docs/`, live graphs, and Claude Code plugin spec):** `consumes:` as a skill-to-graph contract is **not a standard anywhere**. It exists only as a speculative planning artifact at `_planning/features/skill-graph-contract.md`, authored this session. No compiler awareness, no schema, no validator, no live instance. The `consumes` references that exist elsewhere are either (a) generic English in design docs, or (b) `consumes` used as a custom typed link edge in the code-repo onboarding template — completely unrelated.

The pattern was proposed as a way to make skills portable across graphs (skill declares what graph paths it needs; any graph satisfying the contract works). If plugin-as-graph (entry #12) becomes Spandrel's primary packaging, this contract goes from "nice idea" to "load-bearing infrastructure." Worth being deliberate before committing.

**Three design dimensions worth weighing:**

### A. Whose namespace does the contract live in?

| Option | Shape | Pros | Cons |
|---|---|---|---|
| **Spandrel-side frontmatter extension** | `consumes:` block in SKILL.md frontmatter; Spandrel compiler/audit knows about it | No external lobbying; cleanest fit since plugin-as-graph is Spandrel-specific | Locks the contract into Spandrel-specific tooling; Claude Code itself doesn't know |
| **Claude Code plugin manifest extension** | A `graphConsumes` (or similar) field added to `plugin.json` | Wider reach if accepted upstream | Requires Anthropic spec change OR shipping in `experimental:`; not Spandrel's call |
| **Sidecar file** | `contract.yaml` next to `SKILL.md` declaring expectations | Doesn't extend either spec; fully decoupled | More files; less discoverable; conventional but ceremonial |

**Recommendation:** Spandrel-side frontmatter extension. Plugin-as-graph IS Spandrel; the contract conceptually belongs to it.

### B. What's the shape of the declaration itself?

| Option | What gets declared | When it earns its place |
|---|---|---|
| **Explicit `consumes:`** | Per-key paths: `brand_voice: { from: mcp, path: "/voice/brand" }`. The shape proposed in this session. | When the skill has 3+ required reads and missing-paths-fail-loud is desirable |
| **Inverted contracts** | Graphs declare what they offer: `/offers/content-production-v1/index.md` lists exposed paths. Skills name the contract they need. | When multiple graphs serve the same kind of content (consulting agencies running same skill across clients) |
| **Implicit prose-lint** | No new frontmatter; a validator scans skill body for `context("/...")` / `search(...)` patterns and surfaces the implied dependencies | When skills are simple and the body IS the contract; lowest ceremony |
| **Hybrid: required + lint-derived** | `consumes:` for paths that MUST exist; prose-lint covers the optional and contextual reads | When some reads are load-bearing and others are nice-to-have |

**Recommendation:** start with explicit `consumes:` for *required* paths. Add prose-lint as additive if patterns emerge. Don't ship inverted contracts speculatively — needs multiple graph instances before earning weight.

### C. Where does it get codified?

If `consumes:` becomes real, the rollout sequence:

1. **`docs/content-model/skill-md.md`** — extend existing SKILL.md content-model doc (already in the Spandrel framework KG) with a `consumes:` section.
2. **`docs/patterns/skill-graph-contract.md`** — new pattern doc explaining when/why to declare, how to use, what tooling exists.
3. **`src/compiler/types.ts`** — extend frontmatter type to include `consumes:`.
4. **`src/audit/heuristics.ts`** — new `unsatisfied-consumes` detector that warns on broken or missing `consumes:` paths against the loaded graph.
5. **`src/server/mutations.ts`** — extend `spandrel mv` to rewrite `consumes:` entries when graph paths move (entry #13).

That's the path from "speculative pattern" to "shipped standard." Roughly: 1 + 2 are doc-only (low cost); 3 + 4 + 5 are compiler/audit work (medium cost). All single-PR scope each.

**Recommended near-term action:**

- **Now (cheap, no commitment):** Add `consumes:` blocks to skill frontmatter as **documentation-only artifacts**. They declare intent but no tooling enforces or rewrites them yet. Cost zero; seeds the eventual standard with real instances; lets the shape get validated against real skill needs before codifying.
- **Next planning cycle:** decide whether to commit to codification (steps 1–5 above) or hold and let more skills accumulate first.
- **Be honest in skill READMEs** that `consumes:` is currently advisory, not enforced — until the validator + rename support lands, authors need to manually keep paths in sync.

**Connection to existing entries:**

- Entry #12 (plugin-as-graph) makes this contract load-bearing rather than optional. If plugin-as-graph stays niche, `consumes:` can stay speculative; if it becomes primary, the contract must become real.
- Entry #13 (path redirect / rename) is the other half of the same picture — declaring what a skill needs is half; ensuring those declarations survive graph evolution is the other half. Both need to ship for the architecture to be load-bearing.

**Open question for the framework:** does Claude Code itself want a skill-to-MCP contract concept? Or is this a Spandrel-specific extension forever? Worth raising upstream once the Spandrel-side implementation has run for a few graphs and the shape has settled.

## 15. Two-plugin packaging — framework plugin + content plugins composed via `dependencies`

**Refinement of entry #12 (plugin = graph convergence).** Surfaced 2026-05-14 during the Definite OS packaging work, when authoring skills like `navigate` and `review` exposed that they're framework-level tools that shouldn't live per-client. The clean architecture isn't *one* plugin per graph — it's *two-and-up* plugins composed by manifest `dependencies`:

1. **Framework plugin** (`spandrel-tools`) — ships graph-agnostic audit, health, traversal, and triage skills (`audit-health`, `triage-warnings`, `find-missing-links`, `check-link-integrity`, `detect-stale`, `graph-stats`, `trace-references`, `pre-commit-check`). Operates on any Spandrel graph via the CLI or MCP server. Maintained alongside the Spandrel framework itself.

2. **Content/client plugins** (`definite-os`, future `ea-os`, future `flux-os`, etc.) — ship graph content + client-specific skills (authoring workflows, content production). Declare the framework plugin as a dependency in `plugin.json`:

   ```json
   {
     "name": "definite-os",
     "dependencies": ["spandrel-tools"]
   }
   ```

3. Recipients install the content plugin; the manifest dependency mechanism pulls in the framework plugin automatically. One install delivers framework toolkit + client content + client skills.

**Concrete validation today (Definite OS packaging, 2026-05-14):**

When the Definite plugin was first packaged, it bundled three graph-meta skills (`navigate`, `review`, `create-node`) that had been authored when the graph itself was being bootstrapped. Auditing them against the use case revealed:

- `navigate` — reference documentation about graph structure, redundant with the MCP server's instructions block; probably won't get invoked.
- `review` — checklist for node audit; the structural checks duplicate `mcp__definite-os__validate`; the positioning checks reference graph nodes (`/collapses/*`, `/guides/video-voice`) that Claude would consult anyway.
- `create-node` — Definite-specific authoring procedure that knows the collection vocabulary and positioning conventions. Genuinely client-specific.

`navigate` and `review` were deleted from the Definite plugin (commit `acff15e`). They were vestigial in this location — they belong in `spandrel-tools` operating on any graph, not in `definite-os` operating on Definite's.

**The architectural claim this elevates:**

> *Spandrel's primary packaging shape is not "one plugin per graph" but "framework plugin + content plugins composed via dependencies." Spandrel ships one framework plugin (`spandrel-tools`); users ship one content plugin per knowledge graph they want to package; the manifest's `dependencies` field makes them install as one bundle.*

This is the strategic answer to "how does plugin-as-graph become Spandrel's primary packaging?" — it does, but as a two-plugin composition, not a single-plugin shape.

**Why this matters for adoption:**

- **Generic and specific are decoupled.** Framework audit improvements ship in one place; every Spandrel-based plugin inherits via dep update. Content plugins focus on their domain.
- **Skill budget is preserved.** Claude Code's default budget is 1% of context window for skill descriptions. Generic skills competing with content-production skills inside one plugin means descriptions of either get truncated. Separating by domain keeps each plugin tight.
- **Reuse without duplication.** N clients × M audit skills used to mean N×M maintenance instances. With the framework plugin, M skills are authored once, used N times.
- **Onboarding gets a clear answer.** "Where do I put my Spandrel skill?" — generic ones go upstream into `spandrel-tools`; specific ones stay in the client plugin. No more per-client copies of the same logic.

**Connection to existing entries:**

- Refines #12 (plugin = graph convergence) — the framing was right, but "one plugin per graph" was incomplete. The framework-side plugin is the missing half.
- Compatible with #14 (`consumes:` contract) — the contract still operates per-skill within whichever plugin owns the skill. Framework skills can declare their own `consumes:` patterns for the graphs they operate on.
- Reinforces #13 (path-redirect support) — when graph paths move, framework-plugin skills referring to them via `consumes:` also need rename support. Same dependency.
- Captured in planning: `/features/spandrel-tools-plugin.md` (new) details the architecture; `/features/plugin-as-graph.md` updated with the two-plugin section.

**Stub at `spandrel-tools/` in the Spandrel repo (working tree only, not committed 2026-05-14).** Initial plugin manifest + README + empty skills directory. Skills get authored when at least one client plugin (Definite) has been in use long enough to surface real audit needs against real graphs.

### Reconsidered 2026-05-15 — defer the framework plugin; ship minimal tools inside content plugins instead

The two-plugin shape is directionally right but premature. Concrete revisions:

- **N=1 today.** One content plugin (Definite). Designing framework abstractions for N=1 is the premature-abstraction trap.
- **Spandrel CLI is already the framework surface.** `npx spandrel compile/audit/mv/embed` exist and are authoritative. Wrapping them in skill bodies adds a layer without adding power.
- **Today's path:** each content plugin ships a *minimal* embedded toolset (authoring skill + AGENTS.md CLI guidance + bootstrap hook for code-bearing skills). Comprehensive toolset stays deferred.
- **Promotion triggers** (when the framework plugin earns its place):
  - N ≥ 2 content plugins shipping (reuse is real, not hypothetical), OR
  - Phase D self-improvement loop activates (cross-plugin state — draft corpora, feedback patterns — wants centralization even at N=1).
- **Naming open:** `spandrel-tools` reuses the framework name and confuses scope. Preferred candidate at promotion time: `graph-builder` (clearer for new users; doesn't require framework-name recognition). Final choice waits.

Captured in planning:
- New: `/features/minimal-graph-tools.md` — the convention for what every content plugin ships out of the box.
- Updated: `/features/spandrel-tools-plugin.md` reframed as deferred; promotion conditions stated explicitly.
- The original two-plugin material is preserved for the eventual ship date.

## 16. Plugin-level hooks as cross-cutting framework capabilities — the bootstrap-skills pattern

**Concrete instance (Definite OS, 2026-05-14):** Code-bearing skills (the linkedin-carousel skill, which depends on Puppeteer) need their runtime deps installed somewhere. The marketplace install path copies the plugin into `~/.claude/plugins/cache/...` minus `node_modules/` (gitignored). Without a bootstrap mechanism, users either hit "cannot find module 'puppeteer'" errors on first invocation or have to manually navigate into the cache to run `npm install`.

The solution that scales across many skills and many users: a **plugin-level `SessionStart` hook** that scans `skills/*/assets/package.json`, runs `npm install` for any missing `node_modules/`, idempotent, quiet on the happy path. The contract for skill authors collapses to *one rule*: drop a `package.json` in your skill's `assets/` directory and the hook handles bootstrap. No per-skill preflight, no SKILL.md ceremony, no per-user install commands.

Files shipped today in `definite-os` (commit `12aa576`):
- `hooks/hooks.json` — registers SessionStart against the bootstrap script
- `hooks/bootstrap-skills.sh` — scans, detects, installs, idempotent

**The architectural insight beyond this specific case:**

This is a generalizable pattern, not a Definite-specific solution. *Any* Spandrel-based plugin that ships code-bearing skills wants this exact hook. So it belongs in the framework plugin (`spandrel-tools`), not duplicated per-client. This is concrete evidence of the two-plugin shape (entry #15) at work — generic framework capability ships once; content plugins inherit by declaring the dep.

**The mechanism for sharing a hook script across plugins:**

A hook in plugin A's `hooks.json` runs with `${CLAUDE_PLUGIN_ROOT}` resolving to A's own root. If we naively moved Definite's hook script into `spandrel-tools`, the hook in spandrel-tools would only scan spandrel-tools' own (empty) skills — not Definite's.

The clean mechanism is **`bin/` in the framework plugin** — per the plugin spec, *"Executables added to the Bash tool's PATH while the plugin is enabled."* So:

1. `spandrel-tools/bin/spandrel-bootstrap-skills` — executable shipped by the framework plugin; takes a plugin-root path as arg.
2. Content plugin's `hooks/hooks.json`:
   ```json
   {
     "hooks": {
       "SessionStart": [
         {
           "hooks": [
             { "type": "command", "command": "spandrel-bootstrap-skills \"${CLAUDE_PLUGIN_ROOT}\"" }
           ]
         }
       ]
     }
   }
   ```
3. When `definite-os` declares `spandrel-tools` as a `dependencies` entry, the framework plugin is active, its bin scripts are on PATH, and the content plugin's hook invokes the shared script with its own plugin root.

Result: every code-bearing skill in any plugin gets bootstrap for free. The skill author's contract stays "drop a package.json." The hook authoring cost is paid once, by the framework.

**Generalizes beyond bootstrap.** Same pattern applies to:

- `spandrel-pre-commit-check` — content plugins register a `PostToolUse` matcher pointing at it; framework owns the audit logic.
- `spandrel-audit-on-write` — similar; runs `spandrel audit --changed` after MCP write tools fire.
- `spandrel-capture-draft` — the Stop hook from the deferred Phase D self-improvement loop; framework provides the capture logic, content plugins compose it.

The bin/ executable + hook-from-content-plugin pattern is the natural way framework-level lifecycle behaviors get composed into client plugins without per-client duplication.

**Planning capture:**

- `/features/spandrel-tools-plugin.md` updated to include a "Plugin-level mechanisms (bin/ + shared hooks)" inventory alongside the planned-skills list.
- The Definite plugin's current `hooks/bootstrap-skills.sh` is the reference implementation — when `spandrel-tools` v0.1 ships, the script gets generalized (parameterize on plugin root rather than reading `${CLAUDE_PLUGIN_ROOT}` directly) and moves into `spandrel-tools/bin/spandrel-bootstrap-skills`. The Definite copy then becomes a one-line `hooks.json` referencing the framework binary.

**This is also another instance of the entry #13 path-redirect concern.** When the script moves from `definite-os/hooks/` to `spandrel-tools/bin/`, all content plugins that referenced the Definite-internal path break. The migration is one-shot and coordinated (Definite drops its local copy when it adopts the framework version), but it's worth noting that cross-plugin script references inherit the same rename-friction the cross-graph path references face. Same problem, same eventual fix needed (a redirect / alias layer).

### Reconsidered 2026-05-15 — bootstrap hook stays content-plugin-local until promotion conditions fire

Same deferral logic as entry #15: at N=1 content plugin, the duplication cost of keeping `hooks/bootstrap-skills.sh` inside each content plugin is zero. Lifting into a framework plugin earns its place only when N ≥ 2 OR Phase D ships. The bootstrap pattern + the `bin/` + content-plugin-hook composition stay correct as the *future* shape; today's reference implementation is Definite's local copy. No urgent migration. See `/features/minimal-graph-tools.md` for the today-path; `/features/spandrel-tools-plugin.md` for the deferred-promotion path.

## 17. Non-developer contributor onboarding — consumer path is undocumented, contributor path assumes git CLI

**The trigger (2026-05-20 onboarding call with Natalie, EA's incoming strategic contributor):** First real attempt to onboard someone who's *not* a developer but *is* an agentic-tool power user (already builds workflows in Perplexity Computer, understands MCP-as-connectors and skills-as-workflows). The mental model landed in 30 seconds. The substrate (GitHub, git, terminal, Claude Code CLI, frontmatter, SSH keys, `claude --plugin-dir .` vs marketplace install) was 90% of the projected onboarding time.

This surfaced three connected framework gaps that compound for the non-developer contributor profile.

**Gap A — The "consumer" path doesn't exist in framework docs.**

`/onboarding/*` and the Definite plugin README both assume the user will install, edit, commit, push. But the actual entry point for a non-developer collaborator is *use the graph, produce assets, contribute back later*. Concretely:

- Connect to a hosted (or someone-else-hosted) MCP from a tool the user already has — claude.ai web, Perplexity Computer, ChatGPT custom connectors, Cursor, etc.
- Ask the graph for context; generate drafts via skills exposed by the MCP.
- Iterate on prose in a doc / spreadsheet / wherever the user is fluent.
- Hand the final draft back; someone else does the graph-write.

This is the 80% case for a new collaborator's first month. None of the framework docs treat it as a first-class flow — they treat installing-the-plugin as step one. The "consumer" path should be its own page in `/onboarding/` with the explicit framing: *"you don't need to clone a repo, install Claude Code, or learn git to use a Spandrel graph. You need a URL and a tool that speaks MCP."*

**Gap B — Hosted MCP as a documented deployment mode.**

Closely related to Gap A but a distinct framework move: today's onboarding paths describe *self-hosted* (`spandrel mcp ./knowledge` on localhost) and *plugin-bundled* (`.mcp.json` with `npx -y spandrel`). The third mode — *hosted* (someone runs `spandrel mcp` on a server, exposes it as an HTTP/SSE endpoint with auth, recipients connect from any MCP-speaking tool) — is the answer to "I want to share my graph with a non-developer collaborator." It's also Context Cannon territory (already in the architecture direction memory), but the framework doesn't currently document it as one of the four deployment modes alongside compile / dev / mcp / plugin.

Specifically missing: 
- A `/deployment/hosted` doc covering auth options, endpoint shape, how to add the endpoint as a custom connector in claude.ai / Perplexity / Cursor.
- A `spandrel mcp --serve --host 0.0.0.0 --auth-token …` CLI flag or equivalent docs for production hosting (today's `npx spandrel mcp` is stdio-only by convention).

This isn't the same as Context Cannon — Cannon is the *hosted product*. Hosted MCP is the *deployment shape* the framework supports. Cannon is one consumer of it; self-hosted-on-Fly is another.

**Gap C — Web-edit contribution path (no git CLI, no clone).**

GitHub's `github.dev` (press `.` on any repo) is a full in-browser VS Code with file tree, frontmatter editing, and PR-from-branch buttons. Zero install. Existing Spandrel onboarding docs don't mention it. For Natalie, this is the path that converts "I can't contribute without learning git" into "I can edit a markdown file in my browser and click `Create Pull Request`" — same outcome, no friction.

This is documentation-only. No framework code changes. One paragraph in `/onboarding/paths/*` and the Definite plugin README would land it. The pattern generalizes to any Spandrel graph hosted on GitHub.

**The combined onboarding stair for a non-developer contributor:**

| Stage | Tools needed | What they do | What they don't need |
|---|---|---|---|
| **1. Consumer** | A hosted MCP URL + any MCP-speaking tool they already have | Query the graph, generate assets, iterate in familiar tools | GitHub, git, terminal, Claude Code, frontmatter knowledge |
| **2. Web contributor** | GitHub account + `github.dev` | Edit a markdown file in-browser, open a PR via button-click | Local clone, git CLI, Claude Code, terminal |
| **3. Power contributor** | Local clone + Claude Code + git CLI | Bulk edits, multi-file refactors, plugin-dir development against the graph | (nothing — this is the developer profile) |

Today's framework docs jump straight to stage 3. Most non-developer contributors will sit in stage 1 for weeks or months before they need stage 2; many will never need stage 3.

**Suggested framework additions (smallest first):**

1. **`/onboarding/paths/consumer.md`** (new) — describes the consumer entry point: "connect to a hosted MCP, query it, produce assets, hand work back via doc-of-record." References gaps B and C as escalation paths.
2. **`/onboarding/paths/web-contributor.md`** (new) — describes `github.dev` for graph repos on GitHub; covers frontmatter editing, link conventions, PR-from-button flow.
3. **`/deployment/hosted.md`** (new) — documents hosted MCP as the third deployment mode. Mentions auth approaches, connector setup in common LLM clients. Doesn't have to ship Cannon to ship this doc.
4. **`spandrel mcp --serve` or `--http` flag** (small CLI work) — if the framework wants to be the natural answer to "how do I host a Spandrel graph for my team?", the CLI needs a documented HTTP/SSE mode. Today's stdio-only assumption forces every hosted deployment to wrap the CLI in custom infra.

**Connection to existing entries:**

- Reinforces #12 (plugin = graph convergence) — but plugin-as-graph still assumes the recipient is a Claude Code user. The hosted MCP mode covers the recipients who aren't.
- Reinforces #15 (two-plugin packaging) — the `spandrel-tools` framework plugin could include a `serve-hosted` skill that wraps the hosted-MCP setup; promotion-conditions still apply.
- Touches #14 (consumes contract) tangentially — if the hosted MCP is what skills connect to, the `consumes:` declaration becomes more important since the consumer isn't necessarily in the same repo as the graph.

**Adjacent observation — skill discoverability via MCP:**

Today, skill discovery requires the consumer to be in Claude Code with the plugin loaded. A user connecting from Perplexity Computer or claude.ai web doesn't see the bundled skills as queryable surfaces — they only see the MCP tools (`context`, `search`, etc.). For the consumer path to work end-to-end, the hosted MCP should expose available skills as an MCP-queryable list (`list_skills` tool, returning names + descriptions). The consumer then prompts the model with the skill description, and the model executes against the graph tools. Skills become portable across MCP-speaking tools, not just Claude Code.

This is smaller framework work than gaps A–C above but caps the value of the hosted-MCP path.

**Why this entry exists:**

Spandrel's adoption ceiling is set by the people who can become contributors. Today's docs and tooling set that ceiling at "developer comfortable with git + Claude Code." Natalie's onboarding demonstrated that an agentic-tool power user — the exact profile Spandrel should be welcoming — bounces off the substrate before reaching the value. Three small additions (consumer-path doc, web-contributor doc, hosted-MCP deployment doc) raise the ceiling to "anyone fluent in any MCP-speaking tool" without changing what Spandrel *is*. The framework only needs to acknowledge a flow it already implicitly supports.

### Confirmed in the field — 2026-05-21 onboarding session

Empirical follow-up on this entry. The 85-minute onboarding call with Natalie attempted to put her on the existing plugin-as-graph path and surfaced the actual failure modes a non-developer contributor hits:

- **GitHub + repo access worked.** OAuth, repo invitation accept, all clean.
- **Claude Desktop ("Claude for Work") + plugin install worked.** Marketplace add, plugin install, plugin appears in `/plugin` list. All green.
- **But the plugin's bundled MCP server didn't start** in Claude Desktop. Skills fell back to reading raw plugin files instead of using `mcp__definite-os__*` tools. Captured as standalone entry #18 — too significant to bury here.
- **Perplexity Computer's GitHub connector cannot auth to private repos** as the user. Its OAuth identity belongs to the connector, not the user; even with the user explicitly granted repo access on GitHub, the connector's identity returns 404. Worth flagging in any "connect from your tool of choice" docs — the consumer-tool ecosystem has uneven private-repo support.
- **Git wasn't installed on Natalie's Windows machine.** The onboarding flow had to detour through PowerShell + a Git installer (~10 min, lots of friction). No onboarding doc anticipated this. For Windows non-developers, "you'll need Git" is a non-trivial prerequisite.
- **The fallback that worked:** PowerShell `git clone` to `Documents/definite-os`, then Perplexity Computer pointed at that local folder for file reads. Bypasses the connector-auth issue but means she's reading raw markdown — no graph queries, no skills, no MCP. The local-clone-plus-LLM-tool-pointed-at-folder pattern is *a* path, but it's strictly inferior to a working hosted MCP (Gap B in this entry).
- **End state of the call:** contributor reached "I can read and edit local markdown files" but not "I can query the graph." Total onboarding time: 85 minutes for an outcome that Cannon-via-claude.ai-connector should deliver in <5 minutes. The gap between today and the consumer-path described above is measured in tens of minutes per contributor.

The empirical data strengthens, not weakens, the case for the three framework additions. Specifically: until hosted-MCP-as-deployment-mode is documented and the Claude Desktop plugin-MCP bug (entry #18) is resolved, every non-developer contributor onboarding will hit some version of this same 85-minute friction trail.

## 18. Plugin MCP servers don't start in Claude Desktop — silent half-failure of plugin-as-graph

**The failure (verified 2026-05-21, Natalie onboarding call):** The `definite-os` plugin installed cleanly via Claude Desktop's marketplace flow (`/plugin marketplace add` → `/plugin install` → toggle on). The plugin appeared in the user's plugin list. Skills were accessible via the namespaced commands. *But the bundled MCP server declared in `.mcp.json` never started.* When skills attempted to query the graph, they fell back to reading raw plugin files from disk instead of using `mcp__definite-os__context` / `mcp__definite-os__search` / etc. The user's chat session with the plugin "worked" in the sense that it answered questions about the graph — but it was doing so by parsing markdown directly, with no access to typed edges, graph traversal, or the audit-aware reads the MCP exposes.

This is a **silent half-failure**. The plugin install reports success at every step. The skills appear in the plugin's command list. The user has no indication that the MCP server failed to start. The functional difference (graph queries vs raw file reads) is invisible to anyone who hasn't internalized the plugin-as-graph architecture.

**Why this is significant framework feedback:**

Entry #12 (plugin = graph convergence) makes the architectural claim: *"`claude --plugin-dir <repo>` loads the plugin AND starts an MCP server (via `npx -y spandrel mcp ${PLUGIN_DIR}`) that serves the bundled graph. Skills consume from the MCP. Self-contained."* This claim is **true in Claude Code, false in Claude Desktop**.

The convergence story currently requires the consumer to be running Claude Code specifically. Claude Desktop is the broader-distribution tool — it's what non-developer collaborators have. If plugin-as-graph silently degrades to "plugin loaded, MCP dead" in the Desktop environment, the architectural claim becomes Claude-Code-only convergence, not platform-wide convergence.

**The specific question to investigate:**

Does Claude Desktop's plugin loader read `.mcp.json` from installed plugins? Three possibilities, each requiring a different fix:

1. **Claude Desktop ignores plugin-bundled `.mcp.json` by design.** Plugin spec restricts MCP-bundling to Claude Code; Desktop plugins are skill-only. If so, the Spandrel docs should explicitly say: *plugin-as-graph only delivers full functionality in Claude Code; Desktop users get the skills but must configure the MCP server separately.*
2. **Claude Desktop reads `.mcp.json` but `npx -y spandrel mcp ${CLAUDE_PLUGIN_ROOT}/knowledge` doesn't resolve in Desktop's runtime environment.** Could be `npx` not on PATH, could be `${CLAUDE_PLUGIN_ROOT}` not expanded in this context, could be the spawn-and-stdio mechanism differing. Investigation: capture Claude Desktop's plugin-runtime logs (if any) when the plugin activates.
3. **The MCP server starts but isn't visible to Desktop's chat surface.** I.e., MCP runs in some isolated context that doesn't get plumbed into the user's session. Symptom-wise identical to #1; fix is upstream in Anthropic-side wiring.

Today, we don't know which of these is happening. The onboarding call discovered the failure but didn't diagnose it.

**Suggested actions:**

1. **Verify which Claude Desktop version was tested.** As of 2026-05-21 the Claude Desktop "co-work" / "Claude for Work" build was relatively new; the plugin spec was added recently. Bug vs. design-limitation depends on which version and which build channel.
2. **Reproduce in a clean environment.** Fresh Claude Desktop install on a different machine; install `definite-os`; verify the MCP starts or doesn't. Rules out machine-specific issues.
3. **Document the limitation today.** Regardless of root cause: the Definite plugin README and the Spandrel plugin-as-graph pattern doc (#12) should state explicitly that **Claude Desktop is not currently a verified target for plugin-bundled MCP servers**, with a fallback recommendation (hosted MCP endpoint, or `claude --plugin-dir .` from a local clone via Claude Code).
4. **If it's design, embrace the divergence.** The hosted-MCP path (entry #17, Gap B) becomes the canonical Desktop story; the plugin path becomes the Claude Code developer story. Two clean stories beats one story-with-a-silent-failure.
5. **If it's a bug, file it upstream.** Anthropic's plugin spec presumably wants `.mcp.json` to work across both clients. The Spandrel framework can be the canary that surfaces the divergence with a concrete repro.

**Connection to existing entries:**

- Directly undermines entry #12's "one install delivers the whole stack" claim — needs at minimum a footnote or, more honestly, a revision saying *the claim holds in Claude Code; Claude Desktop currently delivers plugin only, with MCP non-functional*.
- Reinforces entry #17's argument for hosted MCP as a documented deployment mode — Claude Desktop users currently have no working plugin-MCP path, so hosted MCP via custom connector is their only graph-querying option.
- Touches entry #15 (two-plugin packaging) — the `spandrel-tools` framework plugin would inherit the same limitation if/when it ships. The Desktop gap affects every Spandrel-based plugin equally, not just `definite-os`.
- Touches entry #16 (plugin-level hooks) — `SessionStart` hooks also depend on plugin loader runtime; if Desktop's plugin loader is a different beast than Code's, hooks may not fire either. Worth verifying.

**Impact estimate:**

Every non-developer contributor onboarded via Claude Desktop hits this. The Definite engagement is N=1 today; this will be 100% of future client engagements where the collaborator uses Desktop. The fix doesn't need to be in framework code — even documenting the limitation prevents the 85-minute friction trail of "everything looks right, why isn't it working" that the Natalie onboarding session paid.

**Open question for the framework:**

If Claude Desktop is the primary distribution for non-developer collaborators, and plugin-bundled MCP doesn't work there, is plugin-as-graph still the right architectural shape — or does hosted MCP (entry #17, Gap B) need to be promoted to *the* primary distribution path, with plugin-as-graph as a Claude-Code-developer affordance? Worth deciding before more clients ship plugins.

---

## 22. Asymmetric-link audit detector

**What's missing:** Spandrel's audit pass detects `broken_link` (a link target that doesn't exist) but does not detect **asymmetric semantic relationships** — i.e., where node A says `evidence-for → B` but B does not reciprocally say `evidenced-by → A`. These are syntactically valid (both ends resolve), so no warning fires, but they break the graph's queryability: a reader at the B end has no idea that A is evidence for B.

**Concrete instance from the Definite client engagement (2026-05-22 ingestion batch):**

During a batch ingestion via `transcript-ingest`, 9 new evidence accounts were added. Each account declared frontmatter edges like:

```yaml
- to: /personas/jtbd/deliver-without-stack-project
  type: addresses
```

The transcript-ingest skill writes the account-side edge but does not automatically reciprocate on the JTBD side. The result: 3 of the 5 new accounts that should have `evidenced-by` reverse edges on JTBD nodes did not get them. Spandrel compile reported zero warnings about this — both ends of the link existed, just not symmetrically.

**Why this matters more in client engagements:**

- The graph is queried bidirectionally. An agent reading `/personas/jtbd/deliver-without-stack-project` to find evidence accounts via `get_references()` returns only the reciprocating accounts. The asymmetric ones are invisible from that direction.
- Skills like `transcript-ingest` write one direction; humans rarely remember to write the other.
- The fix at the framework level is a detector — at compile time, for a configurable set of link-type pairs (e.g., `addresses ↔ evidenced-by`, `composes ↔ composed-from`, `exemplifies ↔ example`), check that both ends exist. Emit a warning when only one does.

**Suggested detector shape:**

```yaml
# In some kind of audit config or graph-level config
reciprocal_link_pairs:
  - [addresses, evidenced-by]
  - [composes, composed-from]
  - [exemplifies, example]
  - [grounds, grounded-by]
  - [raised-in, raises]
  # ...
```

Compile would emit `asymmetric_link: /A links to /B with type X but /B does not link to /A with type Y` for each missing reciprocal. Severity: `advisory` (not blocking — the asymmetry may be intentional).

**Why not just enforce reciprocity automatically?**

Because not all relationships are reciprocal. `composes` is, `mentions` isn't. The pairs need explicit declaration. A bare "always reciprocate" rule would corrupt the graph by writing reverse edges where the semantics don't warrant it.

**Anchor:** documented `2026-05-22` during the second-batch transcript-ingest run; surfaced because the user spot-checked reverse citations and found three missing.
