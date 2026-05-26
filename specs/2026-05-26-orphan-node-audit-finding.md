# `orphan_node` audit finding — design

**Date:** 2026-05-26
**Status:** Approved, pre-implementation
**Subsystem:** `src/audit/`, `src/compiler/audit-pass.ts`, `src/cli-audit.ts`

## Problem

A leaf `.md` Thing can be authored with no inbound typed links — nothing in any
other node's frontmatter `links` array points at it. The node still has a
structural parent (its containing collection/directory), so it is reachable by
walking the tree, but no *typed edge* points at it. An agent traversing the
graph by following edges would never arrive there; it would only find the node
by enumerating the tree.

This is purely an authoring outcome: the file got created but nobody wired it
into the graph. It is common, invisible, and worth surfacing. There is no
existing signal for it.

## Definition

**Orphan = a node with `inDegree === 0`** — zero inbound typed links.

`inDegree` is already computed in `src/compiler/audit-pass.ts` (a single O(n)
edge sweep) counting **only `link`-type edges**; hierarchy/containment and
`authored_by` edges are explicitly excluded (see `audit-pass.ts:186-194`). So
`inDegree === 0` already means exactly "a Thing nothing links to." Containment
does not rescue a node from orphan status — that is the point.

### Exemptions (navigation roots)

Some zero-inbound nodes are not orphans in any meaningful sense — they are
primary navigation entry points reached from the graph root:

- **The root** (`depth 0`).
- **Depth-1 composite/index nodes** — top-level collections like `/architecture`,
  `/philosophy`. These are entered from root via the tree and legitimately
  carry no inbound typed links.

Depth-1 **leaf** Things are **not** exempt: a stray top-level file nobody links
is still an orphan.

The exemption rule, precisely: a node is exempt iff `depth === 0`, OR
(`depth === 1` AND it is a composite/index node).

## Surface

No new CLI command. The finding rides the existing `spandrel audit` surface:

- Shows inline with other findings on `compile` / `dev` / `mcp` / `audit`.
- `spandrel audit --type orphan_node` isolates orphans.
- `--format json` feeds the audit skill.
- Participates in the existing priority queue ranking.

This is the answer to the verbosity concern: filtering and ranking are already
built. Rejected alternative — a standalone `spandrel orphans` command —
duplicates the compile-and-analyze path, introduces a new concept, and
re-solves filtering/formatting that `audit` already solves. Fewer concepts beat
more concepts.

## Implementation

1. **`src/audit/types.ts`**
   - Add `orphan_node` to the `FindingKind` union.
   - Add `depth?: number` and `nodeType?: SpandrelNode["nodeType"]` to
     `NodeAuditInput` (both optional; the orphan detector is the only consumer,
     and existing callers/tests stay green when omitted).

2. **`src/audit/heuristics.ts`**
   - New pure detector
     `detectOrphanNode(inDegree, depth, nodeType): Finding | null`.
     Returns `null` when the node is exempt (per the rule above) or when
     `inDegree > 0`; otherwise returns an `orphan_node` Finding.
   - Consistent with the existing `detectHighFanInLowFreshness` pattern — a
     structural detector that already takes a caller-computed `inDegree`.

3. **`src/compiler/audit-pass.ts`**
   - Call `detectOrphanNode` inside the existing per-node loop, where the
     `inDegree` map and `node.depth` / `node.nodeType` are all in hand.
   - Map `orphan_node` → a new `ValidationWarning.type` of the same name in
     `findingKindToWarningType`.

4. **`src/compiler/types.ts`**
   - Add `"orphan_node"` to the `ValidationWarning.type` union.

5. **`src/cli-audit.ts`**
   - Add `"orphan_node"` to the `AUDIT_TYPES` set so the finding surfaces in
     `spandrel audit` and passes its type filters.

### Message form

```
[orphan_node] No other node links to this Thing — reachable only via its parent collection.
```

Follows the existing `[kind]`-prefixed message convention so CLI consumers can
grep on the subcode.

## Testing

- **Unit** (`detectOrphanNode`, in the heuristics test file):
  - zero-inDegree leaf → finding
  - exempt root (`depth 0`) → null
  - exempt depth-1 composite → null
  - depth-1 leaf → finding
  - `inDegree > 0` → null
- **Integration** (`test/audit-pass.test.ts`): a fixture orphan surfaces as a
  `ValidationWarning` of type `orphan_node`.

Deterministic — no `now` dependency, unlike the freshness detectors.

## Out of scope (YAGNI)

- Auto-fixing or suggesting links — that is the separate `missing-links` audit.
- Counting body-inline `[markdown](/links)` as a rescue signal — typed links
  only.
- Configurable thresholds — `inDegree === 0` is the whole rule.
