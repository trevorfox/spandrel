/**
 * Audit pass — runs the cheap heuristics from `src/audit/heuristics.ts` against
 * every node in the store and pushes their Findings onto the store's
 * `ValidationWarning` list. Wired into the compile pipeline (WS-B1).
 *
 * Design notes:
 * - Pure side effect: mutates the store's warnings via `replaceWarnings`. Never
 *   throws — audit is advisory and must not block compile.
 * - `now` is captured once at function entry so every node sees the same
 *   reference time. Callers (CI, tests) can inject a fixed `now` for
 *   deterministic output; otherwise we default to `new Date().toISOString()`.
 * - `inDegree` is pre-computed once via a single edge sweep, giving O(n) total
 *   instead of the O(n²) of calling `resolveReferences` per node.
 * - `neighborUpdates` are the `updated` timestamps of a node's parent plus all
 *   siblings, no filter — the differential detector's median does the work.
 *
 * The Finding → ValidationWarning conversion is documented in the plan
 * (WS-B1) and the type mapping comments below. The short of it: one
 * `weak_description` covers 5 node-level Finding kinds (kind goes in the
 * message); `weak_edge_description` and `staleness` collapse multi-subkind
 * Finding families to one ValidationWarning.type each (subkind in message);
 * `stub_marker` / `thin_body` / `overlong_body` stay distinct because the
 * Finding layer already chose three on purpose.
 */

import fs from "node:fs";
import path from "node:path";
import type { GraphStore } from "../storage/graph-store.js";
import type { LinkTypeInfo, SpandrelNode, ValidationWarning } from "./types.js";
import type { WarningSubkind } from "./warning-types.js";
import { auditNode, detectAbsoluteStaleness, OLD_PAGE_DAYS } from "../audit/heuristics.js";
import { followsChanges } from "../links/follow.js";
import { isInlineLink } from "../links/inline.js";
import { UnsafeDataError, withTimeLimit } from "../safe-data.js";
import type {
  EdgeAuditInput,
  Finding,
  LinkedPage,
  NodeAuditInput,
} from "../audit/types.js";

import {
  validateGraphSchema,
  validateMember,
  type CollectionSchema,
  type GraphSchema,
  type MemberValidationInput,
  type SchemaWarning,
} from "../audit/schemas.js";

/**
 * Map a Finding kind to its ValidationWarning.type. Node-level Finding kinds
 * collapse to `weak_description`; body and freshness kinds map by their own
 * names. See `src/compiler/types.ts` for the warning-type vocabulary.
 */
function findingKindToWarningType(
  kind: Finding["kind"],
): ValidationWarning["type"] {
  switch (kind) {
    case "toc_overlap":
    case "vague_qualifiers":
    case "topic_opening":
    case "thin":
    case "tautology":
      return "weak_description";
    case "weak_edge_description":
      return "weak_edge_description";
    case "stub_marker":
      return "stub_marker";
    case "thin_body":
      return "thin_body";
    case "overlong_body":
      return "overlong_body";
    case "staleness":
      return "staleness";
    case "orphan_node":
      return "orphan_node";
  }
}

/** The typed fields of a Finding's ValidationWarning; everything but its path and message. */
function findingFields({ kind, detail, relatedPath, linkType, data }: Finding): Omit<ValidationWarning, "path" | "message"> {
  const type = findingKindToWarningType(kind);
  const subkind = (type === "weak_description" ? kind : detail?.subkind) as WarningSubkind | undefined;
  return {
    type,
    ...(subkind && { subkind }),
    ...(relatedPath && { relatedPath }),
    ...(linkType && { linkType }),
    ...(data && { data }),
  };
}

/**
 * Format a Finding's `message` for the ValidationWarning. Prefixes with the
 * Finding kind in brackets (e.g. `[toc_overlap]`); if the Finding carries a
 * `subkind` in `detail`, includes it as `[kind.subkind]`. The bracketed prefix
 * lets people grep CLI output by subcode; programs read `ValidationWarning.subkind`.
 */
function formatFindingMessage(finding: Finding): string {
  const subkind = finding.detail?.subkind;
  const prefix =
    typeof subkind === "string" ? `[${finding.kind}.${subkind}]` : `[${finding.kind}]`;
  return `${prefix} ${finding.message}`;
}

/** For one page. A normal check takes a few milliseconds. */
const RULES_TIME_LIMIT_MS = 2_000;

/**
 * A page that more pages than this link to is a common one, such as a glossary
 * or a person. Its changes rarely concern each of them, and one edit would
 * report them all. So one page causes at most this many findings. It counts
 * links, not dates, so a finding does not come and go with other pages' edits.
 */
const MAX_FOLLOWERS = 5;

/**
 * For each page, the pages it links to whose changes may concern it. Left out:
 * links in the text, link types that are not followed, common pages, and the
 * page's own parent and children, which it lists rather than builds on.
 */
function followedPages(
  declaredLinks: Map<string, EdgeAuditInput[]>,
  nodes: Map<string, SpandrelNode>,
  linkTypes: ReadonlyMap<string, LinkTypeInfo>,
): Map<string, LinkedPage[]> {
  const followed = new Map<string, LinkedPage[]>();
  const followers = new Map<string, number>();
  for (const [from, links] of declaredLinks) {
    const source = nodes.get(from);
    if (!source || source.kind === "document") continue;
    const pages = new Map<string, LinkedPage>();
    for (const link of links) {
      if (!followsChanges(link.type, linkTypes)) continue;
      const to = nodes.get(link.to.split("#", 1)[0]);
      if (!to || to === source || pages.has(to.path) || to.path === source.parent || to.parent === from) continue;
      pages.set(to.path, { path: to.path, name: to.name, updated: to.updated, ...(link.type && { linkType: link.type }) });
    }
    for (const path of pages.keys()) followers.set(path, (followers.get(path) ?? 0) + 1);
    followed.set(from, [...pages.values()]);
  }
  for (const [from, pages] of followed) followed.set(from, pages.filter((p) => followers.get(p.path)! <= MAX_FOLLOWERS));
  return followed;
}

/** How many pages are old, as one finding on the root page. Null when none is. */
function graphAge(nodes: SpandrelNode[], now: string): ValidationWarning | null {
  const dated = nodes.filter((n) => n.kind !== "document" && n.updated && !Number.isNaN(Date.parse(n.updated)));
  const old = dated.filter((n) => detectAbsoluteStaleness(n.updated, now) !== null).length;
  if (old === 0) return null;
  const pages = `${old} of ${dated.length} page${dated.length === 1 ? "" : "s"}`;
  return {
    path: "/",
    type: "staleness",
    subkind: "graph_age",
    data: { pageCount: old, pageTotal: dated.length, days: OLD_PAGE_DAYS },
    message: `[staleness.graph_age] ${pages} ${old === 1 ? "was" : "were"} not updated in ${OLD_PAGE_DAYS} days (subkind: graph_age)`,
  };
}

/**
 * Run the audit pass against every node in the store and append the resulting
 * ValidationWarnings to the existing warnings list.
 *
 * Must be called after `walkTree()` + `validate()` + `addGitMetadata()` — the
 * freshness detectors need `updated` timestamps populated by `addGitMetadata`.
 * If `addGitMetadata` didn't run (no git repo), freshness detectors silently
 * skip per their contract in `auditNode`.
 *
 * Audit findings ride the same warnings pipeline as other validation
 * warnings — they surface in the CLI output, manifest counts, and any
 * downstream consumer of `store.getWarnings()`.
 *
 * @param store - The graph store. Warnings are mutated in place.
 * @param now - Optional reference time (ISO string). Injecting a fixed `now`
 *   makes audit output deterministic across runs — useful for CI and tests.
 *   Defaults to `new Date().toISOString()` captured once at function entry.
 * @param rootDir - Optional graph root directory. When provided, the
 *   collection-schema validator (WS-C3) can distinguish leaf members
 *   (`/clients/foo.md`) from composite members (`/clients/foo/index.md`)
 *   by stat'ing each member's source file. Without `rootDir`, the validator
 *   falls back to the compiled `nodeType` — which marks zero-children
 *   composites as `leaf`, causing `required_subcollections` to skip them.
 *   CLI callers (`compileOnly`, `runAudit`, watcher) supply this; the
 *   pure-store tests in `test/audit-pass.test.ts` omit it.
 */
export async function runAuditPass(
  store: GraphStore,
  now?: string,
  rootDir?: string,
): Promise<void> {
  const referenceNow = now ?? new Date().toISOString();

  const allNodes = await store.getAllNodes();
  const allEdges = await store.getEdges();

  // Pre-compute in-degree map: count of incoming `link`-type edges per
  // node. O(n) sweep beats calling `resolveReferences` per node O(n²).
  // We count only `link` edges to match the semantics of `getIncomingLinks`
  // in graph-ops (hierarchy and authored_by edges aren't "references" in
  // the audit sense).
  const inDegree = new Map<string, number>();
  for (const edge of allEdges) {
    if (edge.type !== "link") continue;
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  // Index nodes by path for parent/sibling lookup.
  const nodesByPath = new Map<string, (typeof allNodes)[number]>();
  for (const node of allNodes) {
    nodesByPath.set(node.path, node);
  }

  // Pre-compute outgoing link edges per node — same O(n) idea. We need
  // `linkType` and `description` to build `EdgeAuditInput`; only `link`
  // edges qualify (hierarchy edges have no description).
  //
  // Collection schemas see every link: one in the text can meet a declared
  // requirement. The description rules see only links the author declared.
  const outgoingLinks = new Map<string, EdgeAuditInput[]>();
  const declaredLinks = new Map<string, EdgeAuditInput[]>();
  const add = (map: typeof outgoingLinks, from: string, link: EdgeAuditInput) => {
    const list = map.get(from);
    if (list) list.push(link);
    else map.set(from, [link]);
  };
  for (const edge of allEdges) {
    if (edge.type !== "link") continue;
    const link = { to: edge.to, type: edge.linkType ?? "", description: edge.description ?? null };
    add(outgoingLinks, edge.from, link);
    if (!isInlineLink(edge, nodesByPath.get(edge.from))) add(declaredLinks, edge.from, link);
  }

  const linkedPages = followedPages(declaredLinks, nodesByPath, await store.getLinkTypes());

  const auditWarnings: ValidationWarning[] = [];
  const age = graphAge(allNodes, referenceNow);
  if (age) auditWarnings.push(age);

  for (const node of allNodes) {
    // Skip companion documents (DESIGN.md, SKILL.md, etc.) — they have
    // generic default names/descriptions and aren't authored content the
    // audit is trying to improve. Mirrors `validate()`'s same exemption.
    if (node.kind === "document") continue;

    // Build neighborUpdates: parent's `updated` + every sibling's `updated`.
    // No filter on recency — the differential detector's median takes care
    // of the noise. Skip neighbors with no `updated` timestamp.
    const neighborUpdates: string[] = [];
    if (node.parent) {
      const parent = nodesByPath.get(node.parent);
      if (parent?.updated) neighborUpdates.push(parent.updated);
      if (parent) {
        for (const siblingPath of parent.children) {
          if (siblingPath === node.path) continue;
          const sibling = nodesByPath.get(siblingPath);
          if (sibling?.updated) neighborUpdates.push(sibling.updated);
        }
      }
    }

    // Build childNames from the node's direct children. We look up each
    // child by path and use its `name` (frontmatter) — the audit's TOC
    // detector wants display names, not path segments.
    const childNames: string[] = [];
    // Track child descriptions to compute the container-composite
    // suppression signal (item #8). Skip companion documents — their
    // descriptions come from `defaultDescription()` and don't reflect
    // authored content.
    const childDescriptionWordCounts: number[] = [];
    for (const childPath of node.children) {
      const child = nodesByPath.get(childPath);
      if (!child) continue;
      childNames.push(child.name);
      if (child.kind === "document") continue;
      const desc = child.description ?? "";
      const wc = desc.trim().split(/\s+/).filter(Boolean).length;
      childDescriptionWordCounts.push(wc);
    }
    const avgChildDescriptionWords =
      childDescriptionWordCounts.length > 0
        ? childDescriptionWordCounts.reduce((a, b) => a + b, 0) /
          childDescriptionWordCounts.length
        : undefined;

    // Body: `content` is the parsed markdown body (post-frontmatter). When
    // the node has no body, `content` is "" — pass it through so the
    // body detectors fire `thin_body` rather than skipping. Callers can
    // omit the field entirely (pass `undefined`) to disable body audits,
    // but here we always have *something* to audit.
    const body: string = node.content;

    const input: NodeAuditInput = {
      name: node.name,
      description: node.description,
      childNames,
      avgChildDescriptionWords,
      links: declaredLinks.get(node.path) ?? [],
      body,
      updated: node.updated,
      created: node.created,
      inDegree: inDegree.get(node.path) ?? 0,
      depth: node.depth,
      nodeType: node.nodeType,
      neighborUpdates,
      linkedPages: linkedPages.get(node.path),
      now: referenceNow,
    };

    const findings = auditNode(input);
    for (const finding of findings) {
      auditWarnings.push({
        path: node.path,
        ...findingFields(finding),
        message: formatFindingMessage(finding),
      });
    }
  }

  // --- Collection-schema validation pass (WS-C3) ----------------------------
  // After the heuristic pass, walk every DESIGN.md companion node, parse its
  // `schema:` and `graph:` declarations, and validate each member of its
  // containing collection. Shares the pre-computed maps above to keep the
  // total cost O(n + m) where n is node count and m is edge count.
  const schemaWarnings = collectSchemaWarnings(
    allNodes,
    nodesByPath,
    outgoingLinks,
    rootDir,
  );
  for (const sw of schemaWarnings) auditWarnings.push(sw);

  if (auditWarnings.length === 0) return;

  const existing = await store.getWarnings();
  await store.replaceWarnings([...existing, ...auditWarnings]);
}

/**
 * Walk every `DESIGN.md` companion-file node and validate its containing
 * collection's members against the declared `schema:` and `graph:` blocks.
 *
 * Identification rule (per WS-C1 spec): a companion-file node at path
 * `<collection>/DESIGN` (with `kind: document`) governs the direct children
 * of `<collection>`. The DESIGN node itself is exempt (it's a companion
 * document), as are its sibling companion nodes (DESIGN, SKILL, AGENT, etc.).
 * Subcollections are NOT inherited — `/clients/DESIGN.md`'s declarations
 * don't apply to members of `/clients/acme/contracts/`; that subcollection
 * needs its own `DESIGN.md`.
 *
 * Both halves of the declaration (`schema:` and `graph:`) are validated
 * independently per spec — a malformed `graph:` doesn't disable the
 * `schema:` half, and vice versa.
 */
function collectSchemaWarnings(
  allNodes: Awaited<ReturnType<GraphStore["getAllNodes"]>>,
  nodesByPath: Map<string, (typeof allNodes)[number]>,
  outgoingLinks: Map<string, EdgeAuditInput[]>,
  rootDir: string | undefined,
): ValidationWarning[] {
  const warnings: ValidationWarning[] = [];

  for (const node of allNodes) {
    // Only DESIGN companions carry collection-schema declarations. SKILL /
    // AGENT / README are companion files too but the spec scopes the
    // declarations to DESIGN (see "Where the declaration lives" — design.md
    // is the documented home for collection conventions).
    if (node.kind !== "document") continue;
    if (!node.path.endsWith("/DESIGN")) continue;
    if (node.parent === null) continue;

    const fm = node.frontmatter;
    const rawSchema = fm.schema;
    const rawGraph = fm.graph;
    if (rawSchema === undefined && rawGraph === undefined) continue;

    // Meta-validate the graph: block first. Per spec strictness rule: if
    // meta-validation fails, the graph half is disabled for this collection
    // (the schema half is independent and still runs).
    const collectionSchema: CollectionSchema = {};
    if (rawSchema !== undefined && rawSchema !== null) {
      if (typeof rawSchema !== "object" || Array.isArray(rawSchema)) {
        warnings.push({
          path: node.path,
          type: "invalid_graph_schema",
          message: `\`schema:\` must be a mapping (object), got ${
            Array.isArray(rawSchema) ? "array" : typeof rawSchema
          }.`,
        });
        // Don't set collectionSchema.schema — skip this half.
      } else {
        collectionSchema.schema = rawSchema as object;
      }
    }
    if (rawGraph !== undefined && rawGraph !== null) {
      const metaWarnings = validateGraphSchema(rawGraph, node.path);
      if (metaWarnings.length > 0) {
        for (const w of metaWarnings) {
          warnings.push(schemaToValidation(w));
        }
        // Skip the graph half for this collection — partial enforcement
        // confuses authors more than no enforcement.
      } else {
        collectionSchema.graph = rawGraph as GraphSchema;
      }
    }

    // Nothing usable left after meta-validation? Move on.
    if (
      collectionSchema.schema === undefined &&
      collectionSchema.graph === undefined
    ) {
      continue;
    }

    // The collection's root is the DESIGN node's parent (`/clients/DESIGN`'s
    // parent is `/clients`). Direct children of that root are the members,
    // EXCEPT for companion-file nodes (DESIGN, SKILL, etc.) which are not
    // collection members.
    const collectionRoot = nodesByPath.get(node.parent);
    if (!collectionRoot) continue;

    for (const memberPath of collectionRoot.children) {
      const member = nodesByPath.get(memberPath);
      if (!member) continue;
      if (member.kind === "document") continue; // companion files exempt

      // Determine compositeness for `required_subcollections` (per WS-C1
      // review clarification: leaves are silently skipped).
      //
      // The "composite" signal we want is "has a directory form on disk"
      // (i.e., `<member-path>/index.md`), NOT "has compiled children." A
      // directory-form member with no subdirectories is conceptually
      // composite — the directory exists, but the subcollections aren't
      // there yet, which is exactly the case `required_subcollections`
      // wants to catch.
      //
      // With `rootDir`, we resolve the source file to discriminate
      // directory-form from leaf-form. Without `rootDir`, we fall back to
      // the compiled `nodeType` — which marks zero-child composites as
      // `leaf`, so this fallback understates compositeness. That's
      // acceptable for the pure-store tests, which don't exercise
      // `required_subcollections`.
      const isComposite = isCompositeForm(rootDir, member);

      // childPaths: direct children of THIS member, used by
      // `required_subcollections` to check sub-stems. Filter out companion
      // documents — `/clients/acme/DESIGN` shouldn't satisfy a required
      // `contracts` subcollection.
      const childPaths = member.children.filter((p) => {
        const child = nodesByPath.get(p);
        return child !== undefined && child.kind !== "document";
      });

      const memberLinks = (outgoingLinks.get(member.path) ?? []).map((l) => ({
        to: l.to,
        type: l.type,
        description: l.description,
      }));

      const input: MemberValidationInput = {
        path: member.path,
        frontmatter: member.frontmatter,
        links: memberLinks,
        isComposite,
        childPaths,
      };

      let memberWarnings: SchemaWarning[];
      try {
        memberWarnings = withTimeLimit(() => validateMember(collectionSchema, input), RULES_TIME_LIMIT_MS);
      } catch (err) {
        if (!(err instanceof UnsafeDataError)) throw err;
        warnings.push({
          path: node.path,
          type: "invalid_graph_schema",
          message: "Checking a page against the rules in this file took too long, so the rest of the collection was not checked. A pattern in `schema:` or `graph:` is the likely cause.",
        });
        break;
      }
      for (const w of memberWarnings) {
        warnings.push(schemaToValidation(w));
      }
    }
  }

  return warnings;
}

function schemaToValidation({ code, ...rest }: SchemaWarning): ValidationWarning {
  return { ...rest, type: code };
}

/**
 * Determine whether a member has a directory form (`<path>/index.md` exists
 * under `rootDir`).
 *
 * The "composite" signal we want here is "has a directory form on disk"
 * (i.e., `<member-path>/index.md`), not "has compiled children." A
 * directory-form member with no subdirectories is conceptually composite —
 * the directory exists, but the subcollections aren't there yet, which is
 * exactly the case `required_subcollections` wants to catch.
 *
 * When `rootDir` is undefined, fall back to the compiled `nodeType` — which
 * marks zero-child composites as `leaf`, so this fallback understates
 * compositeness. That's acceptable for the pure-store tests
 * (`test/audit-pass.test.ts`), which don't exercise
 * `required_subcollections`.
 */
function isCompositeForm(
  rootDir: string | undefined,
  member: { path: string; nodeType: "leaf" | "composite" },
): boolean {
  if (!rootDir) return member.nodeType === "composite";
  const rel = member.path === "/" ? "" : member.path.slice(1);
  if (rel === "") return true; // root is always composite
  const dirIndex = path.join(rootDir, rel, "index.md");
  if (fs.existsSync(dirIndex)) return true;
  // No directory form — leaf member, or directory exists without index.md
  // (rare; the compiler still treats it as a node but it's not a curated
  // collection member). Fall back to compiled nodeType.
  return member.nodeType === "composite";
}
