# `orphan_node` Audit Finding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Detect and surface nodes that nothing in the graph links to — Things authored without any inbound typed links — as an advisory `orphan_node` audit finding.

**Architecture:** Reuse the `inDegree` map the audit pass already computes (a single O(n) edge sweep counting only `link`-type edges). A new pure detector `detectOrphanNode` returns a `Finding` when `inDegree === 0`, exempting navigation roots (the graph root and depth-1 collection index nodes). The finding flows through the existing `spandrel audit` surface — no new CLI command. Design doc: `specs/2026-05-26-orphan-node-audit-finding.md`.

**Tech Stack:** TypeScript, vitest. Subsystem files: `src/audit/types.ts`, `src/audit/heuristics.ts`, `src/compiler/audit-pass.ts`, `src/compiler/types.ts`, `src/cli-audit.ts`.

---

## File Structure

- `src/audit/types.ts` — add `orphan_node` to `FindingKind`; add `depth?` and `nodeType?` to `NodeAuditInput`.
- `src/audit/heuristics.ts` — new pure `detectOrphanNode` detector; wire its call into `auditNode` (Task 2).
- `src/compiler/types.ts` — add `"orphan_node"` to the `ValidationWarning["type"]` union.
- `src/compiler/audit-pass.ts` — map `orphan_node → "orphan_node"` in `findingKindToWarningType`; populate `depth`/`nodeType` on the per-node `NodeAuditInput` (Task 2).
- `src/cli-audit.ts` — add `"orphan_node"` to the `AUDIT_TYPES` set (Task 3).
- Tests: `test/audit-heuristics.test.ts` (unit), `test/audit-pass.test.ts` (integration), `test/cli-audit.test.ts` (CLI surface).

**Why the type changes land in Task 1:** `findingKindToWarningType` is an exhaustive `switch` over `FindingKind` with no `default`. Adding `orphan_node` to `FindingKind` without also adding the `switch` case and the `ValidationWarning` union member breaks compilation. So Task 1 lands all type plumbing together, but **deliberately does not call** `detectOrphanNode` from `auditNode` yet — wiring waits for Task 2, where `depth`/`nodeType` get populated on the input. (Calling it before those fields are populated would leave `depth === undefined`, defeating the nav-root exemption and flagging the root.)

---

### Task 1: `detectOrphanNode` pure detector + type plumbing

**Files:**
- Modify: `src/audit/types.ts`
- Modify: `src/compiler/types.ts`
- Modify: `src/compiler/audit-pass.ts` (`findingKindToWarningType` only)
- Modify: `src/audit/heuristics.ts` (add function only — do NOT call it from `auditNode` yet)
- Test: `test/audit-heuristics.test.ts`

- [ ] **Step 1: Write the failing unit tests**

Add `detectOrphanNode` to the import block at the top of `test/audit-heuristics.test.ts` (keep the list alphabetical — insert between `detectMissingEdgeDescription` and `detectOverlongBody`):

```typescript
  detectMissingEdgeDescription,
  detectOrphanNode,
  detectOverlongBody,
```

Append this `describe` block to the end of `test/audit-heuristics.test.ts`:

```typescript
describe("detectOrphanNode", () => {
  it("flags a deep leaf nothing links to", () => {
    const finding = detectOrphanNode(0, 2, "leaf");
    expect(finding?.kind).toBe("orphan_node");
    expect(finding?.severity).toBe("advisory");
    expect(finding?.message).toContain("No other node links to this Thing");
  });

  it("flags a depth-1 leaf (stray top-level file)", () => {
    expect(detectOrphanNode(0, 1, "leaf")?.kind).toBe("orphan_node");
  });

  it("does not flag a node with inbound links", () => {
    expect(detectOrphanNode(3, 2, "leaf")).toBeNull();
  });

  it("exempts the graph root (depth 0)", () => {
    expect(detectOrphanNode(0, 0, "composite")).toBeNull();
  });

  it("exempts a depth-1 collection index (composite)", () => {
    expect(detectOrphanNode(0, 1, "composite")).toBeNull();
  });

  it("returns null when inDegree is unknown", () => {
    expect(detectOrphanNode(undefined, 2, "leaf")).toBeNull();
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run test/audit-heuristics.test.ts -t "detectOrphanNode"`
Expected: FAIL — TypeScript/import error, `detectOrphanNode` is not exported from `../src/audit/heuristics.js`.

- [ ] **Step 3: Add `orphan_node` to `FindingKind` and `NodeAuditInput` in `src/audit/types.ts`**

The import at the top currently reads:

```typescript
import type { ValidationWarning } from "../compiler/types.js";
```

Change it to also import `SpandrelNode`:

```typescript
import type { SpandrelNode, ValidationWarning } from "../compiler/types.js";
```

In the `FindingKind` union, the last member is `| "staleness";`. Add `orphan_node` after it:

```typescript
  // Single kind for all three freshness detectors (G2: see WS-A3 plan).
  // `detail.subkind` distinguishes "absolute" / "differential" / "high_fanin".
  | "staleness"
  // A node with zero inbound typed links — nothing in the graph points at it.
  | "orphan_node";
```

In `NodeAuditInput`, immediately after the `inDegree?: number;` field (and its doc comment), add:

```typescript
  /**
   * The node's tree depth (root = 0). Used by `detectOrphanNode` to exempt
   * navigation roots. Optional — when omitted the orphan detector treats the
   * node as non-exempt.
   */
  depth?: number;

  /**
   * The node's type ("leaf" or "composite"). Used by `detectOrphanNode` to
   * exempt depth-1 collection index nodes. Optional.
   */
  nodeType?: SpandrelNode["nodeType"];
```

- [ ] **Step 4: Add `"orphan_node"` to the `ValidationWarning["type"]` union in `src/compiler/types.ts`**

In the audit-pass section of the `type` union, the `| "staleness"` member ends with a comment. Add the new member right after it:

```typescript
    | "staleness"               // 3 freshness subkinds (subkind in message)
    | "orphan_node"             // node has zero inbound typed links
```

- [ ] **Step 5: Add the `orphan_node` case to `findingKindToWarningType` in `src/compiler/audit-pass.ts`**

The `switch (kind)` currently ends with:

```typescript
    case "staleness":
      return "staleness";
  }
```

Insert the new case before the closing brace:

```typescript
    case "staleness":
      return "staleness";
    case "orphan_node":
      return "orphan_node";
  }
```

- [ ] **Step 6: Add the `detectOrphanNode` function to `src/audit/heuristics.ts`**

Insert this function immediately after `detectHighFanInLowFreshness` (i.e. right after that function's closing `}`, before the `auditNode` doc comment):

```typescript
/**
 * Orphan node: a Thing that nothing else in the graph links to. `inDegree`
 * counts only inbound typed `link` edges (hierarchy/containment and
 * `authored_by` are excluded upstream), so `inDegree === 0` means no typed
 * edge points at this node — an agent following links would never reach it;
 * it's discoverable only by walking the tree.
 *
 * Navigation roots are exempt: the graph root (`depth 0`) and depth-1
 * composite/index nodes (top-level collections like `/architecture`) are
 * primary entry points reached from root and legitimately carry no inbound
 * links. Depth-1 *leaf* Things are NOT exempt — a stray top-level file nobody
 * links is still an orphan.
 *
 * @param inDegree - Count of incoming typed-link references (caller-computed).
 *   When undefined the detector can't decide and returns null.
 * @param depth - The node's tree depth (root = 0).
 * @param nodeType - "leaf" or "composite".
 */
export function detectOrphanNode(
  inDegree: number | undefined,
  depth: number | undefined,
  nodeType: NodeAuditInput["nodeType"],
): Finding | null {
  if (inDegree === undefined || inDegree > 0) return null;
  // Exempt navigation roots: the graph root and top-level collection indexes.
  if (depth === 0) return null;
  if (depth === 1 && nodeType === "composite") return null;
  return {
    kind: "orphan_node",
    severity: "advisory",
    message:
      "No other node links to this Thing — reachable only via its parent collection.",
  };
}
```

(`NodeAuditInput` is already imported at the top of `heuristics.ts`, so `NodeAuditInput["nodeType"]` needs no new import.)

- [ ] **Step 7: Run the unit tests to verify they pass**

Run: `npx vitest run test/audit-heuristics.test.ts -t "detectOrphanNode"`
Expected: PASS — all 6 cases green.

- [ ] **Step 8: Verify the whole project still typechecks and the full suite is green**

Run: `npm run build && npm test`
Expected: build succeeds (the new `switch` case and union member satisfy exhaustiveness); all existing tests pass. Behavior is unchanged because `detectOrphanNode` is not yet called from `auditNode`.

- [ ] **Step 9: Commit**

```bash
git add src/audit/types.ts src/compiler/types.ts src/compiler/audit-pass.ts src/audit/heuristics.ts test/audit-heuristics.test.ts
git commit -m "$(cat <<'EOF'
Impl: add detectOrphanNode detector + orphan_node finding type

Pure detector returning an orphan_node Finding when a node has zero
inbound typed links, exempting nav roots (graph root + depth-1 collection
index nodes). Type plumbing (FindingKind, ValidationWarning union,
findingKindToWarningType) lands here to keep the build green. Not yet
wired into auditNode — that follows in the next commit.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 2: Wire `detectOrphanNode` into the audit pass

**Files:**
- Modify: `src/audit/heuristics.ts` (`auditNode`)
- Modify: `src/compiler/audit-pass.ts` (per-node `NodeAuditInput` literal)
- Test: `test/audit-pass.test.ts`

- [ ] **Step 1: Write the failing integration tests**

Append this `describe` block to the end of `test/audit-pass.test.ts` (the `makeNode`, `storeWithNodes`, and `SpandrelEdge` imports already exist at the top of the file):

```typescript
describe("orphan_node detection", () => {
  it("flags unlinked nodes and exempts nav roots + linked nodes", async () => {
    const root = makeNode({
      path: "/",
      name: "Root",
      nodeType: "composite",
      depth: 0,
      parent: null,
      children: ["/architecture", "/toplevel-note"],
    });
    const collection = makeNode({
      path: "/architecture",
      name: "Architecture",
      description:
        "The architecture collection — a top-level entry point reached from the graph root and not linked from anywhere",
      nodeType: "composite",
      depth: 1,
      parent: "/",
      children: ["/architecture/orphan", "/architecture/linked"],
    });
    const orphan = makeNode({
      path: "/architecture/orphan",
      name: "Orphan",
      description:
        "A leaf Thing that was authored but nothing in the graph ever links to it across the whole tree",
      nodeType: "leaf",
      depth: 2,
      parent: "/architecture",
    });
    const linked = makeNode({
      path: "/architecture/linked",
      name: "Linked",
      description:
        "A leaf Thing that the orphan node points at via a typed link, so it has a non-zero in-degree here",
      nodeType: "leaf",
      depth: 2,
      parent: "/architecture",
    });
    const topLevelLeaf = makeNode({
      path: "/toplevel-note",
      name: "Top-level note",
      description:
        "A stray top-level leaf file that sits directly under the root and that nothing in the graph links to",
      nodeType: "leaf",
      depth: 1,
      parent: "/",
    });
    const edges: SpandrelEdge[] = [
      {
        from: "/architecture/orphan",
        to: "/architecture/linked",
        type: "link",
        linkType: "relates-to",
        description: "relates to the linked node",
      },
    ];
    const store = await storeWithNodes(
      [root, collection, orphan, linked, topLevelLeaf],
      edges,
    );

    await runAuditPass(store, "2026-05-10T00:00:00Z");

    const orphanPaths = (await store.getWarnings())
      .filter((w) => w.type === "orphan_node")
      .map((w) => w.path);

    // The deep unlinked leaf and the stray top-level leaf are orphans.
    expect(orphanPaths).toContain("/architecture/orphan");
    expect(orphanPaths).toContain("/toplevel-note");
    // The linked leaf has an inbound typed link — not an orphan.
    expect(orphanPaths).not.toContain("/architecture/linked");
    // Nav roots are exempt: the graph root and the depth-1 collection index.
    expect(orphanPaths).not.toContain("/");
    expect(orphanPaths).not.toContain("/architecture");
  });

  it("uses the documented orphan_node message", async () => {
    const root = makeNode({
      path: "/",
      name: "Root",
      nodeType: "composite",
      depth: 0,
      parent: null,
      children: ["/a"],
    });
    const a = makeNode({
      path: "/a",
      name: "A",
      description:
        "A depth-one leaf that nothing links to, so it should be flagged as an orphan node by the pass here",
      nodeType: "leaf",
      depth: 1,
      parent: "/",
    });
    const store = await storeWithNodes([root, a]);

    await runAuditPass(store, "2026-05-10T00:00:00Z");

    const orphan = (await store.getWarnings()).find(
      (w) => w.type === "orphan_node" && w.path === "/a",
    );
    expect(orphan).toBeDefined();
    expect(orphan?.message).toContain("[orphan_node]");
    expect(orphan?.message).toContain("No other node links to this Thing");
  });
});
```

- [ ] **Step 2: Run the integration tests to verify they fail**

Run: `npx vitest run test/audit-pass.test.ts -t "orphan_node detection"`
Expected: FAIL — no `orphan_node` warnings are produced yet (`detectOrphanNode` isn't called, and the input lacks `depth`/`nodeType`).

- [ ] **Step 3: Call `detectOrphanNode` from `auditNode` in `src/audit/heuristics.ts`**

`auditNode` ends with the freshness block followed by `return findings;`. Insert the orphan call immediately before `return findings;`:

```typescript
  // --- Structural detectors -----------------------------------------------
  // Orphan: nothing in the graph links to this node. Uses caller-computed
  // inDegree plus depth/nodeType for the nav-root exemption.
  const orphanFinding = detectOrphanNode(
    input.inDegree,
    input.depth,
    input.nodeType,
  );
  if (orphanFinding) findings.push(orphanFinding);

  return findings;
}
```

- [ ] **Step 4: Populate `depth` and `nodeType` on the per-node input in `src/compiler/audit-pass.ts`**

In the `const input: NodeAuditInput = { ... }` literal inside the node loop, the `inDegree` line reads:

```typescript
      inDegree: inDegree.get(node.path) ?? 0,
```

Add the two new fields directly after it:

```typescript
      inDegree: inDegree.get(node.path) ?? 0,
      depth: node.depth,
      nodeType: node.nodeType,
```

- [ ] **Step 5: Run the integration tests to verify they pass**

Run: `npx vitest run test/audit-pass.test.ts -t "orphan_node detection"`
Expected: PASS — both tests green.

- [ ] **Step 6: Run the full suite to confirm no regressions**

Run: `npm run build && npm test`
Expected: all green. Note: the audit pass now emits `orphan_node` on real unlinked nodes, but existing assertions are unaffected — the `toEqual([])` cases use depth-0 nodes (exempt) or single-root graphs, and count-comparison tests compare two runs of the same graph. If any existing test fails because a genuinely-unlinked fixture node now (correctly) flags as an orphan, update that test's expectation to include the orphan finding rather than suppressing the detector.

- [ ] **Step 7: Commit**

```bash
git add src/audit/heuristics.ts src/compiler/audit-pass.ts test/audit-pass.test.ts
git commit -m "$(cat <<'EOF'
Impl: wire orphan_node detection into the audit pass

auditNode now calls detectOrphanNode; audit-pass populates depth and
nodeType on the per-node input so the nav-root exemption applies.
Integration tests cover deep orphans, stray top-level leaves, exempt
roots/collections, and linked nodes.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

### Task 3: Surface `orphan_node` in the `spandrel audit` CLI

**Files:**
- Modify: `src/cli-audit.ts` (`AUDIT_TYPES`)
- Test: `test/cli-audit.test.ts`

- [ ] **Step 1: Write the failing CLI test**

Append this `describe` block to the end of `test/cli-audit.test.ts` (`tmpGraph`, `rmrf`, `makeSink`, and `runAudit` are already available in the file). The shared `tmpGraph()` fixture contains `/people/alice`, `/people/carol`, and `/people/dave` — depth-2 leaves with no inbound typed links — plus `/people/bob`, which `alice` links to via `led-by`:

```typescript
describe("runAudit — orphan_node surfacing", () => {
  let root: string;
  beforeEach(() => {
    root = tmpGraph();
  });
  afterEach(() => {
    rmrf(root);
  });

  it("--kinds orphan_node surfaces nodes nothing links to", async () => {
    const out = makeSink();
    const err = makeSink();
    const result = await runAudit({
      rootDir: root,
      kinds: ["orphan_node"],
      stdout: out.write,
      stderr: err.write,
    });

    expect(result.code).toBe(0);
    const paths = result.warnings.map((w) => w.path);
    // alice, carol, dave have no inbound typed links → orphans.
    expect(paths).toContain("/people/alice");
    expect(paths).toContain("/people/carol");
    expect(paths).toContain("/people/dave");
    // bob is linked-to by alice (led-by) → not an orphan.
    expect(paths).not.toContain("/people/bob");
    // The People collection (depth-1 composite) is an exempt nav root.
    expect(paths).not.toContain("/people");
    // The --kinds filter held: every surfaced warning is the orphan type.
    expect(result.warnings.every((w) => w.type === "orphan_node")).toBe(true);
    expect(out.lines.join("\n")).toMatch(/\[orphan_node\]/);
  });
});
```

- [ ] **Step 2: Run the CLI test to verify it fails**

Run: `npx vitest run test/cli-audit.test.ts -t "orphan_node surfacing"`
Expected: FAIL — `orphan_node` is not in `AUDIT_TYPES`, so `filterAuditWarnings` drops every orphan warning (`AUDIT_TYPES.has(w.type)` is false). `result.warnings` is empty and the `toContain` assertions fail.

- [ ] **Step 3: Add `"orphan_node"` to `AUDIT_TYPES` in `src/cli-audit.ts`**

The `AUDIT_TYPES` set's WS-B1 section ends with `"staleness",`. Add the new type right after it:

```typescript
  // WS-B1 — heuristic detectors
  "weak_description",
  "weak_edge_description",
  "stub_marker",
  "thin_body",
  "overlong_body",
  "staleness",
  "orphan_node",
```

- [ ] **Step 4: Run the CLI test to verify it passes**

Run: `npx vitest run test/cli-audit.test.ts -t "orphan_node surfacing"`
Expected: PASS.

- [ ] **Step 5: Run the full suite**

Run: `npm run build && npm test`
Expected: all green.

- [ ] **Step 6: Manual smoke test against the framework's own graph**

Run: `node dist/cli.js audit --kinds orphan_node docs/`
Expected: a list of any `docs/` nodes nothing links to (e.g. unlinked top-level leaves like `philosophy.md`/`hypothesis.md` if nothing references them), each rendered as `[orphan_node] No other node links to this Thing …`. This is the feature working end-to-end; the findings are advisory and may be real authoring gaps to wire up later. (If `dist/` isn't built, run `npm run build` first.)

- [ ] **Step 7: Commit**

```bash
git add src/cli-audit.ts test/cli-audit.test.ts
git commit -m "$(cat <<'EOF'
Impl: surface orphan_node findings in `spandrel audit`

Register orphan_node in AUDIT_TYPES so it shows in audit output and is
filterable via --kinds orphan_node. Completes the orphan-node feature.

Co-Authored-By: Claude Opus 4.7 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Self-Review

**Spec coverage:**
- "Detects zero-inbound-link nodes" → Task 1 (`detectOrphanNode`), Task 2 (wiring). ✓
- "Exempt nav roots (root + depth-1 composite)" → Task 1 detector logic + unit tests; Task 2 integration tests. ✓
- "Lives in audit/types, heuristics, audit-pass, compiler/types, cli-audit" → Tasks 1–3 touch exactly those files. ✓
- "No new command; rides `spandrel audit`" → Task 3 (`AUDIT_TYPES`), CLI test via `--kinds`. ✓
- "Message form `[orphan_node] No other node links to this Thing …`" → Task 1 message + Task 2/3 assertions on `[orphan_node]` prefix (added by `formatFindingMessage`). ✓
- "Testing: unit cases + integration assertion" → Task 1 unit (6 cases), Task 2 integration (2 tests), Task 3 CLI (1 test). ✓
- "Deterministic, no `now` dependency" → detector takes no time input; tests pass a fixed `now` only to silence freshness detectors. ✓
- "Out of scope: auto-fix, body-inline rescue, configurable thresholds" → none added. ✓

**Placeholder scan:** No TBD/TODO/"handle edge cases"; every code step shows complete code and exact commands. ✓

**Type consistency:** `detectOrphanNode(inDegree, depth, nodeType)` signature is identical across the function definition (Task 1 Step 6), unit tests (Task 1 Step 1), and the `auditNode` call site (Task 2 Step 3). `orphan_node` spelled identically in `FindingKind`, `ValidationWarning["type"]`, the `switch` case, `AUDIT_TYPES`, the `--kinds` value, and all assertions. ✓
