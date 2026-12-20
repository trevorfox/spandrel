# Changelog

All notable changes to Spandrel are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). The stable surface for consumers is documented in [PUBLIC-API.md](./PUBLIC-API.md).

## [Unreleased]

## [0.18.1] — 2026-12-19

A security release.

### Security

**Upgrade if you compile, edit, move or validate pages that someone else wrote.** There is no setting that avoids the first problem in older versions.

- **A page could run code on the machine that read it.** A page whose first line is `---js` or `---javascript` had its header run as JavaScript by `compile`, `dev`, `mcp`, `publish`, `audit`, `mv`, `rm`, `validate-plugin` and the write tools. Now only YAML and JSON headers are read. Any other kind is never run: the page is left out, with an `invalid_frontmatter` warning. All versions up to 0.18.0 are affected.
- **A page with a garbled header could be shown to readers it was hidden from.** With a header such as `status:private` (no space after the colon), the page was served without any fields, so a `deny` rule on `status` did not hide it. Such a page is now left out, with an `invalid_frontmatter` warning. If the first line of a page is meant as a divider, put an empty line above it.
- **A `deny` rule now also hides a page whose field it cannot compare**, such as `status: { is: private }`. It also matches dates and numbers however they are written: a rule for `"2026-05-01"` hides a page with `2026-05-01`.
- **A link could bring a file from outside the graph into it.** A repository can hold symbolic links, and `index.md`, `_access/config.yaml` and `_links/config.yaml` were read wherever they led, so a page could show any file on the machine that compiled it. `publish` copied a linked `CNAME` the same way. A file now counts only if its real path is in the graph's folder, also through linked folders and chains of links. A page that leads outside is left out, with an `invalid_frontmatter` warning (subkind `outside_link`), which does not say where it leads. Links that stay inside work as before, and the graph's own folder may be a link.
- **Rules on access that lead outside count as rules that cannot be used, never as no rules.** `publish`, `dev` and `mcp` stop. `loadAccessConfig` throws, also for a link to a file that does not exist, where it returned null before.
- **The write, move and delete tools stay in the graph's folder.** They followed links out of it, and a path such as `/../notes` led out of it without any link. They now refuse before anything is changed. Deleting a page that is itself a link removes only the link.
- **One page could stop or hang the whole graph**, for example with aliases that repeat each other, a value that holds itself, thousands of blank lines or `[`, or a pattern in `DESIGN.md` that never ends. Such a page is now read quickly, or left out and reported. A `schema:` with `$async` ended the process; it is now reported.

### Fixed

- **Spandrel can be bundled for a server.** Two files loaded `js-yaml` in a way that kept the path of the machine that built the bundle, so it was not found at run time. Workarounds for `access/config.js` are no longer needed.
- **A link whose `to` is a number, empty or a list no longer stops the compile.** The link is left out and reported on its page. The same goes for a list or mapping in `name`, `description`, `author` or a link's `type`, and for a page file that cannot be opened. The new warning is `invalid_frontmatter` with subkind `ignored_fields`; the page itself stays in the graph. An `author` that is a list was passed on as a list before; it is now left out of `author` and stays in the frontmatter.
- **Numbers and dates in `name`, `description` and `author` are read as text.** `name: 2026` stopped the audit in some cases.

## [0.18.0] — 2026-12-19

Fewer and more useful findings about old pages.

### Added

- **A finding when a linked page changed after this one did** (`staleness.linked_newer`, polish). A page is reported when a page it declares a link to was updated at least 30 days later: "Pricing changed 45 days after this page did." Each page gets one such finding, which names the newest linked page and counts the others. It leaves out links in the text, links to the page's own parent and children, and pages that more than 5 pages link to. A page that is already reported as a year behind the pages around it does not get this one too.
- **`follow_changes` for a link type** in `_links/config.yaml`. Set it to `false` when a change to the linked page does not matter to the page that links to it, for example for `led-by`. `authored-by`, `owned-by` and `supersedes` are not followed unless you set it to `true`. `LinkTypeInfo` and `GET /linkTypes` carry it as `followChanges`.

### Changed

- **Age alone is reported once for the graph**, not for each page: "34 of 54 pages were not updated in 180 days", on the root page (`staleness.graph_age`). An old page can be perfectly right. The two rules that compare a page with others are unchanged: a year older than the pages around it, or many links to it while over a year old. `staleness.absolute` is no longer reported. It stays in `WARNING_SUBKINDS`, so findings you stored are still understood.

## [0.17.1] — 2026-12-19

Fewer false alarms in `spandrel audit` and `audit --judge`.

### Fixed

- **Links in a page's text are no longer judged as if their author had described them.** For a link such as `[Billing](/services/billing)`, Spandrel sets the type (`mentions`) and uses the words of the link as its description. `weak_edge_description` then said that the description only repeats the page it links to, or is missing. On many graphs that was a large part of all findings; on Spandrel's own docs it was all 143 findings of this type. `unknown_link_type` and `underused_link_type` no longer report `mentions` either. A broken link in the text is still reported, and links declared in frontmatter are still judged, also with type `mentions`. `audit --judge` now checks those too.
- **`audit --judge` no longer calls a link the wrong kind when a field on the page confirms it.** Example: a page about a supplier has `owner: jane` and an `owned-by` link to Jane, who looks after the page. The model could read that as "Jane owns the supplier". Such a link now gets no question about its kind.
- **A field only confirms a link that runs the same way.** `owner: jane` no longer confirms an `owns` link, nor `replaced_by` a `replaces` link, so a link that points the wrong way is checked. A confirming field now also counts when the page has more than 12 fields.
- **Dates in "Frontmatter says ..." read as plain dates**, such as `2026-05-01`, also from a store that keeps frontmatter as JSON. The model is sent the same short form.

## [0.17.0] — 2026-12-19

Findings now say how much they matter. Every warning type has one of three levels (wrong answers, missed answers, polish), and the command line lists findings in that order. Warnings also carry what they are about as fields, so a consumer no longer has to read the message text. Messages, existing fields, JSON order, exit codes and thresholds are unchanged.

**If you publish a graph that hides pages, upgrade and publish it again.** The published files could name hidden pages, in warnings and in the frontmatter of visible pages. And if the access config has a mistake in it, the files may show every page: open your site as a visitor and check. See Security below.

### Added

- **Finding levels.** `mergeFindings`, `rankFindings`, `startHere`, `describeFinding`, `identityOf` and `findingType` sort findings by level and then by how many pages link to the page, join findings that are the same problem, pick the first few to work on, and explain each in plain words. Also in a module a browser can load: `spandrel/audit/levels.js`. Findings stored by earlier versions work too and keep the same identity. Spec: `specs/2026-12-19-finding-levels.md`.
- **Fields on `ValidationWarning`.** Optional `subkind`, `relatedPath`, `linkType` and `data` (word counts, days, terms and similar), filled in by every check that has them. They appear in `audit --format json`, `graph.json` and MCP and REST warnings.
- **`WARNING_TYPES` and `WARNING_SUBKINDS`.** The list of warning types and subkinds as values, so a consumer can test that it handles all of them.
- **`shapeWarnings({ store, policy, actor }, warnings)`.** The warnings a reader may see, by the rule under Security below. For products that show warnings on their own pages. It uses the rules of a subclass of `AccessPolicy` too. `AccessPolicy` gains `seesEverything(actor)` and `resolveUnknownPage(actor, path)`, and `resolveLevel` takes `null` for metadata that is not known.
- **`shapeFrontmatter({ store, policy, actor }, node)`.** A page's frontmatter without what names hidden pages, by the rule under Security below. For products that show or export frontmatter.
- **`readAccessConfig(rootDir)`.** Reads `_access/config.yaml` and says what is wrong with it. Use it instead of `loadAccessConfig`, which returns null both for a missing file and for one it cannot use.
- **`countIncomingPages(edges)`.** How many pages link to each page: pages, not links, without a page's links to itself.

### Changed

- **`spandrel audit` and `spandrel compile` group findings by level** in their human-readable output, most important first, then by how many pages link to the page. Each finding is printed on the same line as before; only the order and the headings are new. Judged missing links are therefore no longer one list by relevance here; `--format json` keeps that order. `--priority`, `dev` and `mcp` are unchanged.

### Security

- **A mistake in the access config could show every page to everyone.** If `_access/config.yaml` existed but Spandrel could not use it, it was treated as if there was no file, without a message. `policy:` instead of `policies:` was enough.
  - **What could be seen:** every page, in full. Some smaller mistakes showed only the pages that a rule was meant to hide: a misspelled `deny`, a `deny:` with nothing after it, `default: no` (which counted as yes), and `deny` values that are not text. For example, `staff: [true]` never matched a page with `staff: true`.
  - **Where:** `spandrel publish`, `spandrel dev` and `spandrel mcp`, and programs that pass the result of `loadAccessConfig` to `AccessPolicy` without checking it.
  - **Versions:** every release up to and including 0.16.0. Graphs without an `_access` folder are not affected.
  - **What to do:** open your published site as a visitor, or look through its `graph.json`, and check that no page is there that should be hidden. Look at files you published earlier too. Then upgrade and run `spandrel publish` again: it tells you if something is wrong with the config. If pages were visible that should not have been, replace the published files, and treat what was in those pages as seen.
  - **What changes:** `publish`, `dev` and `mcp` stop with an error that names the mistake. `publish` then writes nothing and leaves earlier files alone. Mistakes that show less than you meant, such as an unknown access level or a path that matches no page, are printed as warnings. `deny` now compares `true`, numbers and dates as well as text. A missing file still means no rules.
  - **Configs that ran before and now stop:** a file that is empty or only has comments (delete it if you want no rules), a config named `config.yml` or `config.json`, `members` as text instead of a list, a `deny:` left empty (remove it, or write `deny: false`), and a mistake in a role that the command did not use, such as a policy without `paths`.

- **Warnings could name pages a reader may not see.** If your graph has an `_access/config.yaml` that hides pages, a warning on a visible page could still tell a reader about a hidden one. For example, a published `graph.json` could hold `Node / has child /hidden not mentioned in its content`.
  - **What could be seen:** paths of hidden pages and the types of links to them. Over MCP also the descriptions of those links, counts that include hidden links, and rules quoted from a hidden `DESIGN.md`. The text of hidden pages was not shown. On a page shown only by name or description, a published warning could also name links the reader would not get.
  - **Where:** `graph.json` from `spandrel publish`, which the published site shows in its warnings panel, the MCP `validate` tool, and the results of MCP and REST writes.
  - **Versions:** every release up to and including 0.16.0. Graphs without an access config, or that show every page to everyone, are not affected.
  - **What to do:** upgrade, then run `spandrel publish` again and replace the published files. Upgrading alone does not change a bundle that is already online, and copies that others or search engines kept stay as they are. If a page path is itself sensitive, rename the page. Restart running MCP and REST servers.
  - **What changes:** a reader now gets a warning only if they can read the page it is on (`content`) and see everything it says. Otherwise the whole warning is left out. Warnings that count links or say there are none (such as `orphan_node`) go only to readers who can read every page. Whoever may see everything gets the same warnings as before, and so do `compile`, `audit` and the local viewer in `dev`.

- **Frontmatter of visible pages could name pages a reader may not see.** The list of links was filtered, but the published frontmatter was not. If a visible page linked to a hidden one, the files still held that link.
  - **What could be seen:** the path of the hidden page, the link's type and its description, and paths of hidden pages in other fields, such as `author`. The hidden pages themselves were not published.
  - **Where:** `graph.json` from `spandrel publish`, and the `.json` and `.md` files of each page. MCP (`get_node`, `context`) and REST (`GET /node`) do not send frontmatter, but did send the `author`.
  - **Versions:** every release up to and including 0.16.0. Graphs without an access config, or that show every page to everyone, are not affected.
  - **What to do:** upgrade, run `spandrel publish` again and replace the published files. Restart running MCP and REST servers.
  - **What changes:** links to pages the reader may not see are left out of the frontmatter, and so is any other value that is the address of a hidden page, at any depth. If an object holds such an address, the whole object is left out. Whoever may see everything gets the same files as before.
  - **What stays:** text. If you write the path or name of a hidden page in the body, the description or another sentence on a visible page, it is published as you wrote it, inline links included. Check the text of your public pages.

- **A page with broken YAML could lose its access rules.** When one process read the same broken file a second time, the page came into the graph with no metadata and with the whole file as its text.
  - **What could be seen:** the text and frontmatter of that page, if a rule on metadata (`deny`, such as hiding `status: private`) was all that hid it. Rules by path still worked.
  - **Where:** programs that compile the same files more than once in one process, such as `spandrel dev` or a server that compiles again after a change. `spandrel publish` from the command line reads each file once, so it was affected only if two files had exactly the same broken content.
  - **Versions:** every release up to and including 0.16.0.
  - **What to do:** upgrade and restart. If that may apply to files you published, publish again.
  - **What changes:** the page stays out of the graph, with an `invalid_frontmatter` warning, until its YAML is fixed. `spandrel validate-plugin`, when called more than once from code, now reports a broken `SKILL.md` every time.

## [0.16.0] — 2026-12-18

Experimental `spandrel audit --judge`: Jev reads links, descriptions and likely page pairs, and reports wrong links, missing links, duplicates and conflicts as advisory warnings. It needs a TypeSafe API key and sends page excerpts to TypeSafe; use `--judge-plan` to count the requests first. Missing-link suggestions follow `_access/config.yaml`. Nothing changes for graphs that do not use the flag.

### Added (experimental `spandrel audit --judge`)

- **Jev graph judges.** `spandrel audit --judge` asks Jev narrow typed questions about each typed link edge, each node description and each candidate pair, and turns the answers into advisory warnings in code. Every judgment about one object goes in a single request. New warning types: `link_mismatch`, `duplicate_node`, `content_conflict`; judged findings on descriptions and missing links reuse `weak_description`, `weak_edge_description` and `missing_link` with a `judged_*` message tag. Candidate pairs come from a new offline TF-IDF generator, merged with the embedding candidates when `--semantic` is on (judged pairs then replace the raw cosine `missing_link` findings). `--judge-plan` prints the request count without calling Jev; `--judge-scope edges,nodes,pairs` and `--judge-concurrency N` narrow a run. Judged missing links are one list ranked by relevance, at most 3 per page (`--judge-max-links N`). A failed Jev call is reported and exits 1, never read as a "no". Needs `TYPESAFE_API_KEY`. Spec: `specs/2026-12-18-jev-graph-judges.md`.
- **Frontmatter is checked against the body.** `audit --judge` asks whether a page's body disagrees with each short frontmatter value (`status: lost` above "we are waiting for their reply") and reports `[content_conflict.judged_frontmatter]`. Links are checked against the source's frontmatter too, so an `owned-by` link that disagrees with `owner:` is reported, and a field that states the same relationship confirms the link. These values are now sent to TypeSafe; links, URLs, email addresses and long text are left out.
- **Missing-link suggestions respect `_access/config.yaml`.** `audit --judge` no longer suggests a link from A to B when any role that can read A (`description` or higher) cannot see that B exists (`exists` or higher). If that was the better direction, the other one is offered only when it qualifies on its own. Blocked suggestions do not use up places under the per-page cap, and the run reports how many were held back. Duplicate and conflict checks still run across the boundary. With no config nothing changes; with an unusable one, no missing links are suggested and the run exits 1. Hosted callers pass the same rule as `JudgeGraph.access` (`linkAccess(config)`).
- **Fewer false `link_mismatch.judged_wrong_kind` findings.** The question now reads the link as a sentence (source, type, target). The old wording took types that are also nouns, such as `tests` or `guides`, to name the target, and flagged correct links.
- **`DecisionProvider` Noul questions accept `criteria`** (`{ true, false }` descriptions of what yes and no mean).

## [0.15.0] — 2026-12-18

Experimental `collect_context` changes. The pack now opens one to three bodies, picked by a final ranking that reads the strongest candidates side by side, instead of every node the walk liked; on new held-out tasks this kept answer quality level with 27% fewer agent tokens. Links into an opened node are listed on that node (`incoming`), the MCP tool returns YAML, and the tool is presented as the agent's first call. Library callers reading the pack should note the renamed `coverage.finalRankRan` and the new `nodes[].incoming`.

### Changed (experimental `collect_context`)

- **A final ranking picks which bodies to open.** Body triage is replaced by one decision request that always runs after the walk. The 20 strongest candidates from all hops are read again with an excerpt of their body: one Choice question weighs them against each other (asked twice with the options reversed, and averaged, because the model leans toward the first option), and one Noul per candidate asks whether it holds information the goal needs. Code then opens one body when the Choice gives its top candidate 0.8 or more, up to three otherwise, and none when no candidate fits (`coverage.answerFound: false`). The other candidates are listed, best first, in `runnerUps` (now up to 15). `coverage.bodyTriageRan` is replaced by `coverage.finalRankRan`. On 11 new held-out tasks (5 runs each) this matched the previous pack on score (0.845 vs 0.847) with 27% fewer agent tokens and 10% fewer calls.
- **Hop questions name their candidate.** Each `open` and `walk` question now carries the candidate's path, name, description and how it was reached, instead of pointing at its position in a shared list.
- **The MCP tool returns YAML.** `collect_context` on the MCP surface now renders the pack as YAML: bodies as block text, links one per line, other candidates under `candidates`, and no scores. Library callers still get the typed `ContextPack`.
- **`DecisionProvider` supports Choice questions.** `DecisionQuestion` and `DecisionAnswer` gain a `choice` variant (criteria keyed by option name; probabilities keyed the same way), parsed by `createJevProvider`.
- **Links into an opened node are listed on that node.** Each `nodes[]` entry in a context pack now has `incoming`: `{ total, links, more? }`, the typed links pointing at it with the full visible count, at most 15 listed, and `more` (the exact `get_references` call) when the list is partial. `edges` now holds only the other typed links (out of opened nodes, and to and from runner-ups). Incoming lists and `edges` share the existing 60-link budget, so pack size is unchanged; when a pack is trimmed to fit, incoming lists are shortened (weakest node first) before whole nodes are dropped. Library callers reading `edges` for links into packed nodes should read `nodes[].incoming` instead. New exported types: `IncomingLink`, `IncomingLinks`.
- **`collect_context` is presented as the first call.** With `--jev`, the server instructions and the tool description now tell the agent to call `collect_context` first for most questions (goal = the question, start = `/` or a known path), with `context("/")` for browsing. The previous wording ("when you know where to start, prefer…") left the tool unused in most runs.

### Added (harness)

- **`SPANDREL_FIDELITY_JEV_FIRST=1`** makes the task-fidelity agent's first call `collect_context`, so A/B runs of the pack's shape are not diluted by runs that never open a pack.

## [0.14.0] — 2026-12-16

Access fixes, leaner MCP responses, and experimental guided traversal. Keyword search, `navigate`, `get_references`, REST, and `publish` no longer reveal body text, inline-link text, or the descriptions of nodes a reader can see only at `exists`. `spandrel dev` now listens on `127.0.0.1` by default. MCP link entries drop repeated neighbour descriptions, which cuts `context()` output 20–47% on real graphs; MCP consumers and custom `AccessPolicy` implementations should read the breaking notes below. The opt-in `collect_context` tool (`spandrel mcp --jev`) is new and experimental.

Slimmer MCP link entries. Link lists were 33–70% of `context()` output on real graphs, mostly the neighbour's full description repeated in every outgoing/incoming entry plus inline body links duplicated as `mentions` edges. MCP read tools now shape link lists for the reader; relationship information (path, name, link type, link description, direction) is unchanged. REST keeps its link-entry shape; its responses change only through the access fixes below (body-derived mentions need `content`, exists-level nodes are path + name, child path lists drop hidden paths).

### Breaking for custom AccessPolicy implementations

- **Two new conformance invariants.** `runAccessPolicyConformance` now checks that `shapeNode(node, "exists")` returns nothing beyond `path` and `name` (keys whose value is `undefined` are ignored), and that `shapeEdge` returns null for a `mentions` edge unless the source level is at least `content`. A third-party policy that returns more at `exists`, or that passes mentions through below `content`, will fail the suite until it adopts both rules. Wire surfaces also now rely on `shapeEdge` for every link entry on MCP as well as REST, so a policy's edge rule is enforced on both.

### Changed (breaking for MCP consumers)

- **`context` link entries drop the neighbour's `description`.** Each `outgoing` / `incoming` entry is now `{ path, name, linkType, linkDescription, direction }`. Call `context()` on the path for the neighbour itself, or `get_references()` for link detail with neighbour descriptions. `navigate` likewise drops the neighbour description on linked (non-child) neighbours; child entries keep theirs.
- **Outgoing `mentions` follow the body.** Inline `[text](/path)` links are listed as outgoing entries only when the actor can read the body (≥ `content`) and the body is not in the same response: never in `context`, and in `get_node` only without `includeContent`. Incoming mentions require ≥ `content` on the source node (they are derived from its body). The access rule also applies to `get_references` and `navigate`.
- **Declared links take precedence over mentions.** In `context` and `get_node`, a `mentions` entry is dropped when a declared link to the same neighbour in the same direction is listed; repeated mentions of one neighbour collapse to one. Declared links are never dropped. `get_references` still lists every visible edge.
- **Incoming lists are capped at 20.** `context.incoming` and `get_node.referencedBy` order declared links before mentions, then by path, and keep the first 20. New `incomingTotal` / `referencedByTotal` fields carry the full count. Only when the list was cut, `incomingOmitted` / `referencedByOmitted` give the number left out and `incomingMore` / `referencedByMore` give the exact follow-up call (e.g. `get_references('/people/jane', 'incoming')`); these fields are absent otherwise. All counts are taken after access filtering and dedupe. `get_references(path, "incoming")` remains uncapped.
- **Tool descriptions and server instructions.** `context` now says markdown links in `content` are graph paths you can pass to `context()` and documents the incoming cap; `get_node` and `get_references` document the mentions rule and the cap. The server instructions no longer claim search matches "node text only, not edges" — search also matches link types and link descriptions.
- **`spandrel dev` listens on `127.0.0.1` by default.** It previously bound every interface. New `--host <addr>` opts in to another address (e.g. `--host 0.0.0.0` in a container); when it is not loopback, `dev` warns that the raw routes are ungated. Anyone who relied on reaching `dev` from another machine or container must now pass `--host`.
- `resolveNavigate` (`src/graph-ops.ts`) accepts an optional `edgeFilter` in its options. Additive; existing callers are unaffected.

### Fixed

- **Security: keyword search no longer exposes body text or hidden link endpoints below `content` access.** Previously the MCP `search` tool, `runKeywordSearch`, and REST `GET /search` matched every node's body and only checked that the actor held `description` on the result, so a description-only actor received ~100-character body snippets and could use hits as an oracle for whether a page's body contained a term. Link-metadata matches also carried a snippet naming both endpoints, attached to whichever endpoint was visible, which could reveal the path of an endpoint the actor could not see. Search now gates each match source: results need `description`; body matches and snippets need `content`; link-metadata matches need `description` on the result node and at least `exists` on the far endpoint (the rule `context`, `get_references`, and REST Node JSON already use to list a link). The gating lives in `resolveSearch`, shared by MCP and REST.
- **Exists-level description leak on MCP.** `get_references` returned a far endpoint's `description` when the actor could see that endpoint only at `exists`; `context`, `get_node`, and `navigate` did the same for exists-level children and neighbours. MCP now omits the description at `exists`, matching REST's `NodeReference` shaping. `get_references` and `navigate` also now pass the node's frontmatter when resolving the actor's level on the requested node, so metadata deny rules apply there.
- **Exists-level and history fields on MCP nodes.** At `exists`, `context` and `get_node` returned `nodeType`, `depth`, `parent`, `created`, `updated`, and `author`; exists-level child summaries and `navigate` neighbours carried `nodeType` and grandchild paths. An exists-level node now shows only `path` and `name` everywhere it appears, and `created` / `updated` / `author` require `content` — matching `AccessPolicy.shapeNode` and REST.
- **Body-derived mentions now need `content` on REST and in `publish` (REST response change).** REST `GET /node/...` listed inline `mentions` entries in `outgoing` / `incoming`, and `GET /graph` and the `spandrel publish` bundle included `mentions` edges, to actors with only `description` on the node whose body they come from — exposing the structure of a body the actor could not read. `AccessPolicy.shapeEdge` now returns null for a `mentions` edge unless the source level is at least `content`, and REST, `publish`, and MCP `get_graph` apply it. Typed links are unaffected. The rule is part of the access-policy contract and the conformance suite.
- **Child path lists no longer reveal hidden nodes.** Child summaries listed a child's own `children` paths without checking the actor's access to each one (MCP `context`, `get_node` including `depth > 1`, `get_graph`; REST `GET /graph`). Those lists now hold only paths the actor can see at `exists` or higher. MCP `get_graph` and REST `GET /graph` also reduce exists-level nodes to `path` and `name` (REST keeps `_links`).
- **`navigate` keyword filter no longer probes hidden descriptions.** `keyword` matched every neighbour's description regardless of access, so an actor with only `exists` on a neighbour could test words against its description. For neighbours below `description`, the keyword now matches only name, path, and the edge's own description. `resolveNavigate` gains an optional `canMatchDescription` predicate (additive).
- **Metadata deny rules on MCP `validate` and `get_history`.** Both resolved the actor's level without the node's frontmatter, so a `deny` rule on node metadata did not apply; `validate` with a `path` also returned warnings for every node under it once the scope root was readable. Levels now resolve with frontmatter and each warning needs `content` on its own node.
- **MCP `context` and `get_node` at `exists` return only `{ path, name }`.** They previously also returned empty `children` / `outgoing` / `incoming` lists and a zero total.
- **`spandrel dev --host [::1]`** now strips the brackets before binding, and a failed bind (port in use, address not on this machine) exits with a clear message instead of an unhandled rejection. The Vite dev proxy and scaffolded READMEs point at `127.0.0.1:4000`, matching the new default.
- **`spandrel publish` no longer fills withheld fields from the raw node.** For a node the public sees only at `exists`, the bundle (`graph.json`, per-node `.json` / `.md`, prerendered HTML) carried `nodeType`, `depth`, and `parent` copied from the unshaped node. It now carries only `{ path, name }`, matching REST and MCP; at higher levels, withheld fields are empty defaults, never raw values. `RemoteGraphStore` fills absent fields of bundle nodes with empty defaults (structure derived from the path) so MCP served from a bundle keeps working, and `renderNodeAsMarkdown` and prerender tolerate nodes without `description`, `children`, or `content`.
- **`spandrel dev` no longer exposes its ungated raw routes to the network by default.** `/graph.json`, `/<path>.md`, and `/<path>.json` serve the author's unshaped view of the graph (they bypass the access policy by design); with `dev` bound to all interfaces they were readable by anyone who could reach the port. Binding to loopback by default keeps them author-only. The access-policy doc now lists these routes as the one surface outside the policy, and `docs/architecture/cli.md` documents them and corrects the claim that `publish` skips the policy (it shapes the bundle for the anonymous actor).
- **Spec docs brought in line with the code.** `docs/architecture/access-policy.md` gains the "exists reveals path and name only" invariant and a per-level table of what wire surfaces reveal; the access conformance suite checks the invariant (`shapeNode(node, "exists")` returns only `path` and `name`). Stale `/linkTypes/` and `linkTypeDescription` references (removed in 0.9) are corrected in `ONBOARDING.md`, `docs/architecture/storage.md`, `src/storage/design.md`, `src/rest/design.md`, and the onboarding pages. `docs/patterns/progressive-disclosure.md` no longer claims `get_node depth=2` returns grandchild descriptions, and `src/server/design.md` marks the root-context tree listing as a design target rather than current behaviour.

### Added

- **`resolveSearch` gains an optional `access` argument** (`{ policy, actor }`, exported type `SearchAccess`). Existing three-argument calls behave as before (ungated); wire-facing callers must pass it.
- **Guided traversal (opt-in, experimental): the `collect_context` MCP tool.** The agent passes `start` paths and a `goal`; a decision model walks names, descriptions, and typed edges, and one call returns the relevant nodes, their connecting edges, runner-ups, and a record of what was inspected. **Off by default.** Enable it with `spandrel mcp --jev` and a `TYPESAFE_API_KEY`. Enabling it sends goals, node metadata, edge descriptions, and some node bodies to the TypeSafe API; a key alone never turns it on. The access policy filters candidates before anything is sent. See `docs/architecture/guided-traversal.md`.
- **Library exports for guided traversal:** `collectContext`, `createJevProvider`, `DecisionProviderError`, `JEV_DEFAULT_MODEL`, `JEV_DEFAULT_ENDPOINT`, and the `DecisionProvider` / `ContextPack` type families. `McpServerOptions` gains an optional `decisionProvider`, and `buildInstructions` takes an optional second argument.
- **Task-fidelity harness: A/B runs.** `--traverser standard|jev`, `--runner claude|agy`, `--model`, `--judge-model`, `--jev-model`, `--cli <path>` (serve from a frozen build), and repeatable `--server-arg` (extra `spandrel mcp` flags). Reports now record which nodes each tool call returned and flag results the client cut off.

### Changed (harness and docs)

- **Task-fidelity harness: the `claude` runner exposes only the graph's MCP tools.** The agent previously kept shell and file access, so it could read the source files. Call counts are not comparable with earlier reports.
- **Docs:** authoring guidance on descriptions that name what the body holds, lean collection indexes, bounded fan-out, and domain-verb link types.

## [0.13.0] — 2026-05-26

Orphan-detection release. `spandrel audit` now surfaces `orphan_node` findings — nodes with zero inbound typed links: Things that were authored but never wired into the graph, reachable only by walking the tree (an agent following typed edges would never arrive there). Detection reuses the in-degree map the audit pass already computes (typed `link` edges only; containment and `authored_by` are excluded). Navigation roots are exempt — the graph root and depth-1 collection-index nodes are legitimate entry points reached from root. Additive — an advisory finding on the existing audit surface; no new command and no existing surfaces changed.

### Added

- **`orphan_node` audit finding.** Flags any non-exempt node whose inbound typed-link count is zero. Exemptions: the graph root (`depth 0`) and depth-1 composite/collection-index nodes; depth-1 *leaf* Things are still flagged. Advisory severity; message: `No other node links to this Thing — reachable only via its parent collection.`
- **`spandrel audit --kinds orphan_node`** surfaces and filters orphan findings through the existing audit CLI (also shown inline and rankable in the priority queue). Implemented as a new `detectOrphanNode` heuristic in `src/audit/`, wired through the audit pass, with `orphan_node` registered as a `ValidationWarning` type.

## [0.12.0] — 2026-05-26

Deployment-skills release. Every plugin scaffolded by `spandrel init` now ships two skills so the graph is operational on install, not just queryable — the agent knows how to orient to the attached brain and how to write back to it. Skill content is static: everything graph-specific is discovered at runtime over MCP, so no template-substitution machinery is introduced. Docs land the plug-and-play brain framing and reconcile the two-plugin distribution model. Additive — no existing surfaces changed; the new files appear in the plugin scaffold only.

### Added

- **`using-knowledge` skill** scaffolded into every plugin's `skills/`. An orientation pointer: call `context("/")` on the attached MCP to learn the graph's purpose, collections, and link vocabulary, then compose grounded artifacts and actions from what's there. Hands off writes to `authoring`.
- **`authoring` skill** scaffolded into every plugin's `skills/`. Handles explicit "add/edit a node" requests: pre-flight (inspect `git status`; discover conventions at runtime via `context("/")`, `_links/config.yaml`, and `DESIGN.md`), edit directly in the working tree (no branches, worktrees, or commits — reuse the existing link vocabulary), verify via `npx -y spandrel compile`, and report how to review (`git diff`) and discard (noting that newly-created files are untracked and survive `git checkout .`).
- **`buildUsingKnowledgeSkill()` / `buildAuthoringSkill()`** added to the scaffolder; `scaffoldPlugin` now writes `skills/using-knowledge/SKILL.md` and `skills/authoring/SKILL.md`. The scaffolded skills pass `validate-plugin` (kebab-case `name` + non-empty `description` frontmatter).

### Changed

- **Docs: plug-and-play brain framing.** README opens on the plugin-as-shared-brain framing and shows the plugin layout alongside the graph-only one. `docs/deployment/claude-plugin.md` gains the disk-into-drive framing in "Why this mode exists" and splits skills into three buckets — deployment skills (ship in every plugin), power-user/maintenance skills (gated behind a `spandrel-tools` dependency), and asset-production skills (separately distributed). `spandrel-tools/README.md` is reconciled to match: deployment skills are not gated behind the dependency.

## [0.11.1] — 2026-05-22

Adds `spandrel validate-plugin [path]` — a structural validator for Claude Code plugin shells (the layer `spandrel compile` doesn't touch). Verifies `.claude-plugin/plugin.json`, `marketplace.json`, `.mcp.json`, hooks, and `skills/*/SKILL.md` frontmatter, then cross-checks that the manifests agree on plugin name. Exits non-zero on real errors; advisory-style warnings flag convention deviations. No existing surfaces changed.

### Added

- **`spandrel validate-plugin [path]`** new CLI subcommand. Returns structured issues across `.claude-plugin/{plugin,marketplace}.json`, `.mcp.json`, optional `hooks/`, and `skills/*/SKILL.md`. Errors: missing/malformed manifests, broken cross-references, missing `knowledge/`, non-executable hook scripts, missing SKILL.md frontmatter. Warnings: server-key/plugin-name convention deviations. Output is grouped by file with rule IDs, severity tags, and optional one-line fix suggestions.

## [0.11.0] — 2026-05-22

Plugin-scaffolding release. `spandrel init` now scaffolds Claude Code plugins by default — `.claude-plugin/` manifests, `.mcp.json` wired to a nested `knowledge/` graph, optional `hooks/` with a dual-language (Node + Python) bootstrap script, `AGENTS.md` covering the procedural/knowledge split and MCP namespacing, and a privacy-aware `README.md`. Graph mode is preserved under `--mode=graph` with a new `--no-publish` opt-out and a quickstart `README.md`. Post-scaffold compile-check exits non-zero if the scaffolded graph doesn't compile. CLI shape change: the positional argument is now the project name (creates a subdirectory) rather than a target path; `--here` covers the in-place case. See migration note below.

### Changed

- **`spandrel init` defaults to plugin mode.** The positional argument is now interpreted as the project *name* (creating a subdirectory) rather than a target directory path. Pass `--here` to init into the current directory explicitly. This is a breaking change to the CLI shape — see migration note below.

### Added

- **`--mode=plugin` (default) scaffolds a Claude Code plugin.** Produces `.claude-plugin/plugin.json` (with `version: "0.1.0"`), `.claude-plugin/marketplace.json` (self-reference `source: "./"`), `.mcp.json` (wires `spandrel mcp ${CLAUDE_PLUGIN_ROOT}/knowledge`), `README.md` (privacy-aware framing + version-bump discipline), `AGENTS.md` (procedural/knowledge split, path conventions, MCP tool naming), `skills/README.md` (skill layout + namespacing + client-vs-toolkit guidance), `.gitignore` (covers `.claude/`, skill-asset `node_modules/`/`.venv/`), and a nested `knowledge/` graph (no `knowledge/skills/` seed — skills are procedural).
- **`--mode=graph` scaffolds a bare knowledge graph repo** (the previous default). Graph mode ships the GitHub Pages publish workflow by default; pass `--no-publish` to skip.
- **`--with-publish` opts plugin mode into the GitHub Pages workflow.** Interactive mode asks before adding it with an explicit warning about exposing the graph as a public website; the default is *no*.
- **Optional `--with-hook`** scaffolds `hooks/hooks.json` + `hooks/bootstrap-skills.sh`. The bootstrap script handles both `assets/package.json` (npm install) and `assets/requirements.txt` (venv + pip) symmetrically.
- **Post-scaffold compile-check.** Init runs `compile` against the graph root (`./knowledge` in plugin mode, `./` in graph mode) and exits non-zero if it fails. Prevents shipping scaffolders that produce broken graphs.
- **`--force` enables idempotent re-runs.** Adds only missing files; never overwrites. Without `--force`, init refuses to write into a non-empty directory.
- **Plugin-mode post-init message** prints the marketplace install recipe (`/plugin marketplace add <owner>/<name>` → `/plugin install <name>@<name>`), the version-bump discipline (recipients only see updates when `plugin.json` `version` bumps; third-party marketplaces have auto-update off by default), and an optional install line for the public `spandrel-docs` MCP.

### Migration

`spandrel init my-thing` previously initialized into `./my-thing/` only when `my-thing` was a directory path. The same shape now interprets `my-thing` as the *name* and creates a `./my-thing/` subdirectory; the resulting layout is plugin mode by default. To init into the current directory explicitly, pass `--here`. To get the previous bare-graph behavior, pass `--mode=graph`.

## [0.10.0] — 2026-05-12

Quality infrastructure release. Adds the full advisory audit stack (cheap heuristics → wiring → CLI → priority queue → collection schemas → detector noise reduction → task-fidelity harness), Phase E1 semantic infrastructure (embedding store + missing-link detection with a zero-setup local provider), and context-pack hygiene on the MCP wire surface. The throughline: shift from "the compiler tells you what's broken" to "the framework tells you what's *low signal* and helps you measure whether fixing it makes agents better at real tasks." Public TypeScript surface is unchanged; new CLI subcommands (`spandrel audit`, `spandrel embed`) are additive; MCP tool responses now omit null/empty fields. REST and typed consumers see no schema change.

### Changed

- **MCP tool responses strip null/undefined/empty-string fields at the wire boundary.** A single `stripNulls` pass at `src/server/mcp.ts` `asTextResult` walks every JSON tool response before serialization and omits keys whose value is `null`, `undefined`, or `""`. `false`, `0`, empty arrays, and empty objects are preserved (those carry meaning). Non-plain objects (`Date`, `Map`, class instances) pass through untouched so `JSON.stringify` can apply its own serialization rules. **REST API responses and TypeScript types are unchanged** — typed REST consumers (Cannon, downstream TS clients) keep their stable schema with explicit nulls; the hygiene rule is a wire-boundary transform on the MCP surface only, so MCP and REST emit different shapes for the same underlying data. Consumers reading parsed MCP JSON with `?? fallback` or `key in obj` are unaffected; consumers that read `field === null` as a structured signal would need to switch to absence checks. **Savings depend on graph maturity.** On *bootstrap / discovery-stage* graphs (most edges undescribed, no git history yet), hygiene's impact is high — the case the change targets directly. On *mature / audited* graphs (load-bearing edge descriptions filled in, git history present), most of the nulls hygiene would strip have already been replaced with authored values; the remaining structural wins (root-node `parent`, content-omitted `content`, history-less `created`/`updated`/`author`) are modest. Measured calibration on three mature graphs (Spandrel `docs/`, EA-OS, Definite): wire-size reduction is **0–12% per tool, 0.6–2.0% in total**, dominated by `navigate` and `get_node` metadata nulls; `get_references` and `get_graph` see ~0% because the audited graphs have no nulls left to strip there. The freshly-bootstrapped state where hygiene helps most is not measured here. See `specs/2026-05-11-context-pack-hygiene.md` "Calibration findings" for the full breakdown. Cannon coordination: zero — Cannon doesn't typed-consume MCP wire output internally.

### Added

- **Phase E1 — embedding infrastructure + missing-link detection.** New `spandrel embed` subcommand populates a per-graph SQLite cache of node embeddings (`<graph-root>/_audit/embeddings.db`, gitignored). New `spandrel audit --semantic` flag reads that cache and runs the missing-link detector — surfaces node pairs that are semantically close (cosine similarity ≥ 0.75 by default) but graph-distant (no `link`-type edge connects them; hierarchy edges don't count). Findings emit as a new `missing_link` warning type with messages of the form `[missing_link] Considered linking to <target> (cos 0.NN)`. **Three embedding providers ship**, with the JS-native `local` provider as the zero-setup default: `local` (`fastembed` + `Xenova/all-MiniLM-L6-v2`, 384 dim, in-process ONNX runtime; downloads a ~25MB model file to `~/.cache/spandrel/embeddings/` on first use and caches it; no API key, no service), `openai` (`text-embedding-3-small`, requires `OPENAI_API_KEY`), and `ollama` (`nomic-embed-text`, requires a running Ollama server; `OLLAMA_HOST` configurable). OpenAI and Ollama are explicit opt-ins (`--provider openai|ollama`); the default never auto-selects OpenAI when `OPENAI_API_KEY` is set, to avoid surprising users with API charges they didn't ask for. The store is content-addressed by `(path, sha256(name+description+body), model)` so re-runs of `spandrel embed` are idempotent — only nodes whose content has changed get re-embedded. `spandrel audit --semantic` errors with a clear hint pointing at `spandrel embed` when the store is missing or stale, and **auto-detects the model from the store** when only one is present (multiple → asks the user to pass `--semantic-model <name>`). v1 emits symmetric candidates (both directions when both pass threshold); a suppression mechanism and LLM-as-judge confirmation pass are deferred to v2. See `specs/2026-05-11-phase-e1-missing-link-detection.md`. Sub-flags on `spandrel audit --semantic`: `--semantic-model <name>` (default: auto-detect from store), `--similarity-threshold <0..1>` (default `0.75`), `--max-candidates-per-node <int>` (default `5`). Sub-flags on `spandrel embed`: `--provider local|openai|ollama` (default `local`), `--model <name>`, `--yes` (skip the cost prompt that fires when estimated OpenAI cost ≥ $0.10; local and Ollama are free → no prompt).

- **`spandrel audit [path] [flags]`** — dedicated CLI subcommand for querying the advisory audit findings produced by the audit pass (WS-B1). Runs `compile → addGitMetadata → runAuditPass`, then filters and formats the resulting `ValidationWarning` set without the rest of the compile output. Flags:
  - `--kinds <comma,separated>` — filter to specific audit types (`weak_description`, `weak_edge_description`, `stub_marker`, `thin_body`, `overlong_body`, `staleness`).
  - `--format human|json` — output format. Default `human` (path-grouped `path: [kind.subkind] message` lines); `json` emits the filtered array verbatim for tooling.
  - `--node <path>` — limit to a single node's findings. Leading slash optional.
  - `--severity all|advisory|warning` — future-proofing. Today every audit finding is advisory (no `severity` field on `ValidationWarning`), so `warning` silently filters everything out.
  - `--priority` — groups findings by node and prints a ranked queue (see next entry).

  Exits 0 in all normal cases — audit is advisory, never blocks. Bad arg parse exits 2; operational failure (unreadable dir, etc.) exits 1.

- **`spandrel audit --priority`** — now implemented; produces a ranked queue of findings prioritized by finding count, in-degree, and age. (WS-C2) Findings are grouped by node and scored as `findingCount + 1.5·inDegree + 0.005·ageDays` (in-degree dominates so heavy-fan-in nodes triage first). `--node` and `--kinds` filter before ranking. With `--format json`, emits `QueueItem[]` (`{ path, score, scoreBreakdown, warnings }`) sorted by score descending, alphabetical tiebreak. Null `updated` is treated as 0 age (no penalty for nodes without git history).

- **Collection schemas implemented** — `DESIGN.md` files can now carry `schema:` (JSON Schema, Draft 2020-12) and `graph:` (Spandrel link-semantics extensions) frontmatter keys. Members are validated at compile time; violations surface as advisory `ValidationWarning`s through the same pipeline as the WS-B1 heuristic findings. Nine new warning codes: `missing_required_field`, `field_enum_violation`, `schema_violation`, `missing_required_link`, `disallowed_link_type`, `link_target_mismatch`, `missing_required_subcollection`, `naming_violation`, `invalid_graph_schema`. `spandrel audit --kinds` accepts all of them. Backed by Ajv 8 with Draft 2020-12 dialect, `strict: false`, `allErrors: true`. The `graph:` vocabulary is itself meta-validated; typos surface as `invalid_graph_schema` rather than silently disabling enforcement. Validation is opt-in per collection — a `DESIGN.md` without `schema:` / `graph:` continues to work unchanged. See `specs/2026-05-10-collection-schemas.md` for the full vocabulary. (WS-C3)

- **`spandrel-author` skill** — write-time authoring discipline skill. Auto-loads when editing markdown with Spandrel frontmatter or auditing graph content. References canonical knowledge in `/patterns/authorship` and `/hypothesis` rather than hardcoding heuristics, so the skill stays current with the framework's own evolution of those patterns. Pairs with the audit CLI: cheap detectors flag low-signal content; the skill helps authors fix it.

- **Phase D-0 detector noise reduction** — calibration pass on the cheap detectors after the manual EA-OS / Definite audits surfaced 25–100% false-positive rates on three finding classes. Six suppression rules and sub-kind splits land in `src/audit/heuristics.ts` and `src/compiler/audit-pass.ts`: redundant `mentions` edges that duplicate already-described typed frontmatter edges, body Contents/TOC heading-aware suppression on tautologous edge descriptions, `topic_opening` suppression on legitimate collection-index descriptions, `stub_marker` split into framework-scaffold vs human-TODO sub-kinds, container-composite suppression on `thin_body` / `weak_description.thin`, and a docs sweep replacing stale `design.md` references with the post-0.6.0 `DESIGN.md` form. After D-0, audit findings on real graphs drop by ~70% with the same signal density preserved. See `specs/2026-05-11-quality-roadmap.md` § D-0.

- **Task-fidelity harness** — Phase D-1. Measures whether an MCP-consuming agent can do real tasks against a Spandrel graph. Lives at `test/fidelity/run.ts`. Spawns a `claude -p` subprocess per task with the graph's MCP server attached via `--mcp-config`, captures the tool-call log and final response, and scores via a combination of hard-gate substring matching and LLM-as-judge soft signals. Outputs structured JSON for diffing across runs. Ships with an EA-OS task set seed (`test/fixtures/task-sets/ea-os.json`, 10 curated questions) refined against a first baseline run (D-3 calibration: `ops` budget tuned 5→7; over-strict signal dropped). Empirical finding from the D-3 baseline that propagated into Phase E1 prioritization and the context-pack hygiene framing: `weak_edge_description` count does not correlate with task-fidelity outcomes on curated graphs. See `specs/2026-05-11-task-fidelity-harness.md` and `specs/2026-05-11-quality-roadmap.md` for the framing.

### Documentation

- **README rewritten to lead with the value prop.** Structure shifts from "Spandrel is a framework that..." (What) to Why / What / How / Get started. Headline framing: turning a markdown repository into a high-fidelity context graph served over MCP — so the agents reading it answer better, decide better, and create more faithfully to your actual structure. Architecture diagram added at `assets/architecture.png`, rendered from `scripts/render-architecture.ts` (new build script using `satori` + `@resvg/resvg-js`). The four-layer toolchain (compile / serve / govern / audit + measure) becomes the canonical narrative for the framework.

---

## [0.9.0] — 2026-05-09

Replaces the `/linkTypes/{stem}.md` per-type Things scaffolding with a single `_links/config.yaml` registry, recasts link types as system config (sibling of `_access/`), drops per-edge `linkTypeDescription` decoration from the wire, removes the link-types vocabulary block from MCP server instructions, drops the Schema.org type-aware JSON-LD projection, and adds opt-in `min_uses` reuse-discipline governance.

The doctrinal stance: the link-type registry is an **authoring artifact, not an agent artifact**. Type-level prose lives in the YAML for human authors and authoring tools to consult; it is not pushed into agent context. The two fields an agent sees on every edge — `linkType` (a self-explanatory label) and `description` (per-edge prose) — are the entire semantic surface.

### Changed (breaking)

- **`/linkTypes/{stem}.md` is no longer compiler-special.** Existing files in that directory still compile as ordinary Things, but their content no longer decorates edges. Move type declarations to `_links/config.yaml`. When the legacy directory is detected without a config file, the compiler logs a one-line advisory pointing to this changelog.
- **`ShapedEdge.linkTypeDescription` removed** from REST and MCP wire surfaces. Per-edge wire is now `{from, to, type, linkType?, description?}`.
- **MCP server instructions no longer render the link-type vocabulary block.** Existing behavior in `mcp.ts` was removed.
- **`enforce: [list]` semantic dropped.** Single-registry world has no clean meaning for it. The new boolean form is `enforce: true | false` in `_links/config.yaml`.
- **`LinkTypeInfo` shape changed** from `{name, description, path}` to `{stem, description?}`. Wire consumers (web viewer, REST `GET /linkTypes`, MCP) are updated.
- **Schema.org type-projection removed.** Per-link-type `schemaOrg:` frontmatter is no longer read. JSON-LD output emits with all edges mapped to `schema:mentions`. Restore in a separate spec if a real consumer surfaces.

### Added

- **`_links/config.yaml`** — single-file link-type registry. Loaded from the graph root by `loadLinksConfig(rootDir)`. Symmetric with `_access/config.yaml`.
- **`min_uses: N`** — opt-in reuse-discipline governance. Compiler emits `underused_link_type` warnings for any type used fewer than N times across the graph. Default `0` (off). The actual quality lever per the research — denoising matters more than declaration alone.
- **`unknown_link_type` warning code** — replaces `undeclared_link_type`. Emitted under `enforce: true` for any type used on an edge but absent from `types:` in the registry.
- **Legacy advisory** — one-line non-blocking note when a graph has `/linkTypes/{stem}.md` but no `_links/config.yaml`.

### Migration

- New graphs created with `spandrel init` get `_links/config.yaml` automatically (with the 10 baseline types).
- Existing graphs: hand-create `_links/config.yaml` from your `/linkTypes/` files, or use a one-off script. There is no migrate CLI command — this is a one-shot for a small number of graphs.

---

## [0.8.1] — 2026-05-09

Documentation catch-up for the 0.8.0 graph-mutations surface. No code changes; PUBLIC-API.md, CLI reference, and REST spec table now match what shipped in 0.8.0.

### Documentation

- **`PUBLIC-API.md`** — added 0.8.0 entry to the versioning history covering `move_thing`, `POST /node/{path}/move`, `spandrel mv` / `rm`, and the breaking `delete_thing` / `DELETE /node/{path}` cascade default.
- **`docs/architecture/cli.md`** — added `mv` and `rm` to the commands list with their access-policy and primitive-sharing relationship to the MCP write tools.
- **`docs/architecture/rest.md`** — operations summary now lists `move` alongside `create`/`update`/`delete` and notes the cascade behavior.
- **`src/rest/design.md`** — URL-pattern table now lists `POST /node/{...path}/move` and the `?cascade=remove-link` query parameter on `DELETE /node/{...path}`.

---

## [0.8.0] — 2026-05-09

Graph mutations — move, delete, and cascade-rewrite across the full author-facing surface (CLI, MCP, REST). Plus two compiler resilience fixes folded in: malformed YAML frontmatter no longer crashes the compile, and concurrent watcher events no longer leave stale hierarchy edges.

### Added

- **`move_thing` MCP tool** — rename or move a Thing to a new path. Rewrites every referrer's declared frontmatter links automatically; surfaces inline markdown `[text](/path)` mentions that point at the moved node as `danglingMentions` so authors can fix prose by hand.
- **`POST /node/{path}/move` REST endpoint** — same semantics as `move_thing`. Body: `{ "to": "/new/path" }`. Returns `{ success, from, to, moveResult, warnings }`.
- **`spandrel mv <from> <to>` CLI subcommand** — previews the edit plan to stderr, then applies on `--yes`. `--dry-run` previews and exits 0. `--cascade` flag is not applicable (use `spandrel rm` with `--cascade` for deletes).
- **`spandrel rm <path> [--cascade] [--dry-run] [--yes]` CLI subcommand** — previews the delete edit plan to stderr. Without `--cascade`, refuses when inbound declared-link referrers exist. With `--cascade`, strips dead link entries from every referrer's frontmatter before deleting.
- **`danglingMentions` field on `MoveResult` and `DeleteResult`** — an array of `{ in: string, to: string }` entries naming every node whose markdown body contains an inline `[text](/path)` mention pointing at the moved/deleted node. These are surfaced for author attention; they are not auto-rewritten. Surfaced in MCP tool results, REST response bodies, and CLI stderr output.

### Changed (potentially breaking)

- **`delete_thing` MCP tool now refuses by default when inbound declared-link referrers exist.** Previously deleted unconditionally, leaving dangling `links` entries in every referrer. Now throws and returns `{ success: false }` unless the caller passes `cascade: "remove-link"`, which strips the dead link entries from every referrer's frontmatter as part of the deletion. Callers that previously relied on unconditional delete must add `cascade: "remove-link"` to preserve the old behavior (minus the silent data loss).
- **`DELETE /node/{path}` REST endpoint now refuses by default when referrers exist.** Same change as the MCP tool. Pass `?cascade=remove-link` to opt into removing dead link entries. Returns HTTP 400 when refused.

### Fixed

- **Compiler skips files with malformed YAML frontmatter instead of crashing.** A single bad frontmatter (e.g. an unquoted colon in a value) previously threw a `YAMLException` out of gray-matter and killed the entire compile — taking down `dev` mode and `spandrel publish` with a stack trace that didn't even name the offending file. Each `matter()` call is now wrapped; YAML failures emit a `yaml_parse_error` warning naming the file and the parser's reason, the node is skipped, and the walk continues — same pattern as `file_too_large` and `compile_timeout`.
- **Watcher serializes change events to prevent stale edges.** `recompileNode` did a read-filter-write on the store's edge list, so two concurrent unlinks (e.g. deleting two siblings together) raced — each filtered from the same snapshot and the later write clobbered the earlier deletion, leaving a hierarchy edge to a node that no longer existed. Watcher events are now chained behind a single-slot promise so they observe in order but execute one at a time.

---

## [0.7.1] — 2026-05-04

Compiler honesty pass. Three small fixes that turn the validation output from "mostly false-positive noise" into actual signal. Audited against the framework's own `docs/` KG: 15 warnings → 0 warnings (three compiler fixes resolved 13; two real content gaps fixed in `docs/content-model/index.md`).

### Fixed

- **`broken_link` no longer flags inline links inside fenced code blocks or inline code spans.** Pattern docs use `[Acme](/clients/acme)` inside ` ``` ` examples to *illustrate* the linking syntax; those aren't real edges. Link extraction now strips fenced code blocks (` ```…``` `, `~~~…~~~`) and inline code spans (`` `…` ``) before scanning prose. Resolves the case where author-illustrative examples produced spurious broken-link warnings.
- **`broken_link` strips anchor fragments before path lookup.** `[Section](/content-model/nodes#some-section)` resolves cleanly when `/content-model/nodes` exists; the fragment is no longer treated as part of the target path. (No `unknown_anchor` warning yet — fragment validation against headings is a future capability.)
- **`unlisted_child` no longer warns for `navigable: false` children.** Companion documents (`DESIGN.md`, `SKILL.md`, `AGENT.md`, etc.) compile as `kind: document, navigable: false` — by design they're *not* part of the parent's navigable surface, so requiring them to be mentioned in the parent body inverts their purpose. The check now correctly skips `navigable: false` nodes.

### Internal

- 4 new compiler test fixtures covering each change.
- `docs/content-model/index.md` updated to link `/content-model/design-md`, `/content-model/reserved-prefixes`, `/content-model/nodes`, `/content-model/links`, `/content-model/paths` explicitly (closes the two real `unlisted_child` gaps surfaced by the audit).

---

## [0.7.0] — 2026-05-04

**BREAKING: the `spandrel/web` embeddable-viewer surface is removed.** `mountViewer`, `createStaticDataSource`, `createRestDataSource`, the `ViewerOptions` / `ViewerHandle` / `ViewerDataSource` types, and the `spandrel/web/styles.css` re-export are no longer part of the package's exports map. The viewer source stays in-tree and powers `spandrel publish` internally, but it's no longer a documented embed point.

### Why

The mount API shipped in 0.5.0 anticipating multiple host integrations. In practice the cross-coupling friction (host auth model vs. embedded data calls, layout containment, theme bridging) consistently outweighed the value of a public viewer-mount surface for the consumers we observed. Hosts that need a graph viewer in their product can serve `spandrel publish`'s static bundle directly or build their own UI against the documented REST contract.

### Removed

- `mountViewer`, `createStaticDataSource`, `createRestDataSource` from `spandrel/web` (no longer in the exports map).
- `ViewerOptions`, `ViewerHandle`, `ViewerDataSource` types.
- `spandrel/web/styles.css` re-export (was added in 0.6.0).
- `scripts/build-web-styles.ts` and the `build:web-styles` npm script.
- `test/web/styles-export.test.ts`.

### Kept

- `renderNodeAsMarkdown` (top-level export — still public, used for markdown round-trip).
- The viewer source under `src/web/` (powers `spandrel publish` only).
- Cascade-layer setup (`@layer spandrel-base`, `@layer spandrel-components`) and per-mount state — internal, no ongoing API cost.
- The compiler, storage, access-policy, REST, and MCP public surfaces — unchanged.

### Migration

- **Hosts that imported from `spandrel/web`:** there is no like-for-like replacement in 0.7.0. Either pin to `spandrel@^0.6.0`, serve `spandrel publish`'s static bundle, or build a viewer against the REST contract documented in `PUBLIC-API.md`.
- **Everyone else:** no action — the framework's documented top-level surface is unchanged.

---

## [0.6.0] — 2026-05-03

**BREAKING: companion-file lowercase forms are now a hard error.** The `companion_file_lowercase` deprecation warning introduced in 0.5.0 is promoted to a compile error. Rename any lowercase companion files (`design.md`, `skill.md`, `agent.md`, `readme.md`, `claude.md`, `agents.md`) to their uppercase canonical stems (`DESIGN.md`, `SKILL.md`, `AGENT.md`, `README.md`, `CLAUDE.md`, `AGENTS.md`) before upgrading.

This release also lands the three Phase A viewer deferrals from 0.5.0 (CSS specificity, per-mount state, stable `spandrel/web/styles.css` re-export) — see "Phase B viewer polish" below.

### Changed

- **`companion_file_lowercase` warning → compile error.** `src/compiler/compiler.ts` now throws when it encounters a lowercase companion-file form. The error message names the offending file and tells the user the canonical uppercase stem to rename to. Compilation aborts on the first violation; fix and re-run.

### Phase B viewer polish

- **Cascade layers for viewer styles.** `src/web/app/styles/components.css` and `base.css` are wrapped in `@layer spandrel-components` and `@layer spandrel-base` respectively, with explicit layer ordering. Hosts embedding the viewer override visual rules with unlayered CSS (or rules in a later layer) — their selectors win regardless of specificity, no `!important` needed. Internal cascade behaves normally, so state-toggling rules using attribute selectors (e.g. `.tree-rail[data-open="false"]`) keep their natural specificity. A regression test (`test/web/css-specificity.test.ts`) asserts the layer wrap holds across edits.
- **Stable CSS import path: `spandrel/web/styles.css`.** The viewer's source CSS (`tokens.css` + `components.css` + `base.css`) is concatenated at build time into `dist/web/styles.css` and exposed via `package.json` `exports`. Embedders using `mountViewer()` can now `import "spandrel/web/styles.css"` from a bundler that resolves package CSS, instead of reaching into the hashed Vite output.
- **Per-mount viewer state.** `mountViewer()` now instantiates an isolated `ViewerState` per call and threads it through every component constructor. Two viewers under different roots on the same page navigate, scope, and toggle their rails independently — previously they shared module-level signal singletons and silently coupled. Public surface (`mountViewer`, `ViewerOptions`, `ViewerHandle`) is unchanged; the refactor is internal to `src/web/app/`.

### Migration notes

- **Authors:** rename any lowercase companion files in your knowledge repo to the uppercase canonical form. Path identity is preserved — `/architecture/compiler/DESIGN` is the same node either way; only the on-disk filename changes.
- **Consumers (hosts and integrations):** no API surface change. The error surfaces through the same `compile()` call that previously emitted a warning.
- **No other breaking changes in 0.6.0.** Top-level imports, sub-path imports, REST/MCP wire surfaces, and storage contracts are unchanged from 0.5.0.

---

## [0.5.0] — 2026-05-03

Document nodes + embeddable viewer (Phase A). See `_notes/PROPOSAL-0.5.0-document-nodes-and-embeddable-viewer.md` for the full design.

### Added

- **Companion files compile as document nodes.** `DESIGN.md`, `SKILL.md`, `AGENT.md`, `README.md`, `CLAUDE.md`, `AGENTS.md` at any level (root or alongside a composite) compile to `kind: document, navigable: false` children of their containing composite. Path is stem-based and uppercase-canonical regardless of source casing — `docs/architecture/compiler/design.md` becomes `/architecture/compiler/DESIGN`. Lowercase forms are accepted with a `companion_file_lowercase` warning; lowercase support drops in 0.6.0.
- **`kind` and `navigable` are first-class on `SpandrelNode`.** `kind: "node" | "document"` (default `"node"`) and `navigable: boolean` (default `true`) ship on every node.
- **`includeNonNavigable` opt-in across read APIs.** `resolveContext`, `resolveNavigate`, `resolveChildren`, `resolveNode`, `resolveGraph`, and `shapeNodeAsJson` accept the parameter. REST handlers `/graph` and `/node/...` accept `?includeNonNavigable=true`. MCP `context` and `navigate` tools accept the boolean argument. Default behavior excludes companion documents from default child listings; explicit opt-in surfaces them. Documents remain searchable, linkable, and addressable directly via `getNode`.
- **`isNavigable(node)` exported from `spandrel/graph-ops`.** Convenience predicate for consumers writing their own filter logic.
- **Embeddable viewer (`spandrel/web` Phase A).** `mountViewer(root, options)` API with pluggable `ViewerDataSource` (`createStaticDataSource()` for bundles, `createRestDataSource({ baseUrl, headers })` for any spec-conformant REST endpoint). Theme root configurable via `themeRoot` option (defaults to mount root) — `data-theme` attribute now writes there instead of `document.documentElement`. Token CSS scoped to `[data-theme]` (no `:root` prefix) so tokens apply wherever the attribute lives. External routing supported via `routing: "external"` + `onNavigate` for hosts with their own router. Returns `ViewerHandle` with `navigate(path)` and `destroy()`.

### Changed

- **Companion files are now graph content, not skipped.** Through 0.4.x, `EXCLUDED_LEAF_MD_FILES` filtered companion files out of the graph entirely. Starting in 0.5.0, they compile as document nodes. Existing graphs gain new nodes for any companion files they have — visible via `getNode(path)`, `search`, and `includeNonNavigable: true` listings; invisible to default child traversals (so existing default browsing UX is unchanged).
- **`renderNodeAsMarkdown` and `mountViewer`-related symbols added to `spandrel/web` exports.** New top-level `spandrel/web` module — see `PUBLIC-API.md`.
- **Validation skips `kind: "document"` nodes for `missing_name` / `missing_description`.** Documents have sensible defaults derived from their companion-file stem; missing-name warnings are author concerns for curated content, not for documents.

### Migration notes

- **Consumers indexing graph nodes** (custom storage adapters, analyzers, dashboards) will see new document nodes after upgrading. Verify `getChildren` / collection-listing UIs filter `navigable: false` correctly (the framework's `resolveChildren` does this by default; bespoke consumers should mirror the behavior).
- **REST routes** that pass through query params should forward `?includeNonNavigable=true` to the framework helpers.
- **Companion-file authors:** uppercase canonical filenames are recommended (`DESIGN.md`, not `design.md`). Lowercase is accepted in 0.5.0 with a deprecation warning; rename when convenient.
- **No top-level export removed; no breaking changes to existing top-level imports.** `kind` and `navigable` are optional fields on `SpandrelNode` — existing code that doesn't read them is unaffected.

### Phase A scope and Phase B deferrals

The embeddable viewer ships Phase A: data-source pluggability, theme-root locality, token CSS scoping. Three items are explicitly deferred to a later release when a real second consumer asks:

- Component CSS specificity reduction (`:where()` wrap of all 1,343 lines of component rules).
- Per-mount state (multiple viewers on one page sharing or not sharing state).
- Stable `spandrel/web/styles.css` re-export path (Vite currently emits a hashed filename).

Single-mount embedding works correctly today; the deferrals affect rare use cases and are tracked in `PUBLIC-API.md` and the proposal doc.

---

## [0.4.10] — 2026-05-03

Hygiene release. Additive only — no breaking changes to the documented public surface. Existing 0.4.x consumers upgrade by bumping the dep.

### Added

- **Public API documentation.** New `PUBLIC-API.md` at the package root listing stable top-level imports, stable sub-path imports (`spandrel/graph-ops.js`, `spandrel/rest/shape.js`, `spandrel/storage/conformance.js`, `spandrel/access/conformance.js`), what's explicitly internal, and semver discipline.
- **JSON Schema for node frontmatter.** `nodeFrontmatterSchema` (TS const, top-level export) and `schema.json` (static file at the package root). Single source of truth derived from the compiler's validation — usable by typed editors, CMS configs, and validators.
- **Build manifest from `spandrel compile`.** New `--manifest [path]` flag emits structured JSON (`spandrelVersion`, `generatedAt`, `nodeCount`, `edgeCount`, `warningCount`, `warningsByType`, `collections`). Default path: `spandrel-manifest.json`. Programmatic API: `buildManifest(store, opts)` from `"spandrel"`.
- **Reserved-prefix contract.** New top-level section in `/content-model/reserved-prefixes` formalizing that `_*` directories and files are excluded from compilation and reserved for system or sidecar use. Consumers (CMS integrations, file watchers, custom renderers) should apply the same exclusion rule.
- **`createNodeAdapter(router)`.** Wraps the Web-standard router for `node:http` consumers. Returns the classic `(req, res) => Promise<boolean>` shape where `false` means "no route matched, fall through."
- **Top-level exports** for handler authors: `jsonResponse`, `textResponse`, `errorResponse`, `readJsonBody`, `RestContext`, `RestHandler`, `ParsedUrl`, `WebRouter`, `NodeRouter`.
- **`renderNodeAsMarkdown` promoted to top-level export.** Round-trips a `SpandrelNode` back to its on-disk source form. Was previously available via the `spandrel/web/render-node.js` sub-path; the top-level form is the stable contract going forward.

### Changed

- **REST router uses Web-standard primitives.** `createRestRouter` now returns `(req: Request) => Promise<Response | null>` instead of `(req: IncomingMessage, res: ServerResponse) => Promise<boolean>`. `null` means "no route matched, fall through to other handlers." Hosts on Next.js, Hono, Bun, Cloudflare Workers, Deno Deploy, and Vercel Functions consume the handler natively. Reference Node CLI / dev server use `createNodeAdapter` to bridge to `node:http`.
- **`actorFromRequest` takes a Web `Request`.** Was previously typed against `node:http` `IncomingMessage`. Behavior unchanged — same headers, same actor shape.

### Removed

- **`runConformanceTests` and `runAccessPolicyConformance` no longer re-exported from the top-level barrel.** Both modules import `vitest`, which was being dragged into consumer runtimes (Next.js production builds, Vercel functions, plain `node`) and tripping vitest's loader-time internal-state check. Test files now import them from explicit sub-paths:

  ```ts
  import { runConformanceTests } from "spandrel/storage/conformance.js";
  import { runAccessPolicyConformance } from "spandrel/access/conformance.js";
  ```

  Consumer runtimes that imported `runConformanceTests` from `"spandrel"` will fail to resolve — switch to the sub-path. The conformance kits themselves are unchanged.

### Migration notes

- **Test files only:** update imports of `runConformanceTests` and `runAccessPolicyConformance` to the explicit sub-path forms shown above.
- **REST router consumers:**
  - On Web-standard hosts (Next.js, Hono, Bun, Workers, Deno Deploy, Vercel Functions): consume `createRestRouter` directly. Returned handler accepts `Request`, returns `Response | null`.
  - On `node:http` hosts: wrap with `createNodeAdapter(createRestRouter(opts))` to preserve the previous `(req, res) => Promise<boolean>` shape.
- **No other consumer changes required.** All previously-stable top-level imports continue to work.

---

## [0.4.1] — 2026-04-29

REST as a peer of MCP; access policy refactor. See `_notes/PROPOSAL-remove-graphql-from-spec.md` for the spec migration write-up.

## [0.4.0] — 2026-04-29

GraphQL removed from the spec. Three-tier identity (`anonymous` / `identified` / `authenticated`). `AccessPolicy` class introduced as the single enforcement contract. REST wire surface added. Free-function access helpers (`canAccess`, `canWrite`, `filterNodeFields`) replaced by `AccessPolicy` methods.

## [0.3.x] — earlier

GraphQL-based serving. Top-level exports included `createSchema`, `SchemaContext`, and free-function access helpers.
