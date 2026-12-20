/**
 * Every `ValidationWarning` type, with the subkinds its findings can carry.
 * A value, not only a type, so a consumer can test that it handles them all.
 *
 * Adding a type or subkind here is not enough: `src/audit/levels.ts` must say
 * how much it matters and how to explain it. `tsc` and
 * `test/finding-levels.test.ts` fail until it does.
 *
 * Imports nothing, so it also runs in a browser.
 */
export const WARNING_SUBKINDS = {
  // --- Compiler ---
  missing_index: [],
  missing_name: [],
  missing_description: [],
  broken_link: [],
  unlisted_child: [],
  file_too_large: [],
  compile_timeout: [],
  // The page is left out, with `outside_link` because it is a link that leads
  // out of the graph's folder. With `ignored_fields`, only those fields are.
  invalid_frontmatter: ["ignored_fields", "outside_link"],
  unknown_link_type: [], // replaces undeclared_link_type
  underused_link_type: [], // min_uses governance
  companion_file_lowercase: [], // a compile error since 0.6.0; kept for stored findings

  // --- Audit pass ---
  // Advisory heuristics from `src/audit/`. The subkind is also in the message,
  // as `[<subkind>]` for `weak_description` and `[<type>.<subkind>]` otherwise,
  // so people can grep for it. `judged_*` subkinds come from `audit --judge`.
  weak_description: [
    "toc_overlap",
    "vague_qualifiers",
    "topic_opening",
    "thin",
    "tautology",
    "judged_contents_list",
    "judged_topic_label",
    "judged_no_claim",
    "judged_indistinct",
    "judged_body_mismatch",
    "judged_no_purpose",
  ],
  weak_edge_description: [
    "missing",
    "tautologous",
    "thin",
    "judged_no_reason",
    "judged_generic",
    "judged_contradicts_target",
  ],
  stub_marker: ["framework_scaffold", "template_placeholder", "author_todo"],
  thin_body: [],
  overlong_body: [],
  // `graph_age` is one finding for the whole graph, on the root page.
  // `absolute` was one for each old page up to 0.17.1; kept for stored findings.
  staleness: ["graph_age", "linked_newer", "differential", "high_fanin", "absolute"],
  orphan_node: [], // zero inbound typed links

  // --- Collection schemas ---
  // Emitted by `src/audit/schemas.ts` when a DESIGN.md declares `schema:`
  // and/or `graph:` and a member doesn't conform.
  missing_required_field: [], // `required` names a key the member doesn't have
  field_enum_violation: [], // a value isn't in the declared `enum`
  schema_violation: [], // any other JSON Schema failure
  missing_required_link: [], // a required outgoing-link type is absent
  disallowed_link_type: [], // enforce: true + link type not declared
  link_target_mismatch: [], // edge targets outside the declared prefix
  missing_required_subcollection: [], // composites only
  naming_violation: [], // stem doesn't match child_path_pattern
  invalid_graph_schema: [], // DESIGN's own graph: (or schema:) block is malformed

  // --- Semantic and judged tiers ---
  // `missing_link` without a subkind comes from `audit --semantic` (the pages
  // are close in meaning); `judged` comes from `audit --judge`.
  missing_link: ["judged"],
  link_mismatch: ["judged_wrong_kind", "judged_contradicted"], // the target doesn't play the role the link claims
  duplicate_node: ["judged"], // two nodes describe the same entity
  content_conflict: ["judged", "judged_frontmatter"], // a pair of nodes, or a node's fields and body, disagree
} as const satisfies Record<string, readonly string[]>;

export type WarningType = keyof typeof WARNING_SUBKINDS;
export type WarningSubkind = (typeof WARNING_SUBKINDS)[WarningType][number];

/** Every warning type. */
export const WARNING_TYPES = Object.keys(WARNING_SUBKINDS) as WarningType[];
