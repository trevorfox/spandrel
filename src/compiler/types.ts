import type { WarningSubkind, WarningType } from "./warning-types.js";

export interface SpandrelNode {
  path: string;
  name: string;
  description: string;
  nodeType: "leaf" | "composite";
  depth: number;
  parent: string | null;
  children: string[];
  content: string;
  frontmatter: Record<string, unknown>;
  created: string | null;
  updated: string | null;
  author: string | null;
  /**
   * Distinguishes curated graph content (`node`, default) from reference
   * material (`document`). Documents are searchable and linkable but excluded
   * from default child listings unless `includeNonNavigable` is requested.
   * Companion files (DESIGN.md, SKILL.md, AGENT.md, README.md, CLAUDE.md,
   * AGENTS.md) compile as `document` nodes with `navigable: false`.
   */
  kind?: "node" | "document";
  /**
   * When false, excluded from default `getChildren` and collection-index
   * listings. Default true. Companion-file nodes are emitted with
   * `navigable: false`.
   */
  navigable?: boolean;
}

export interface SpandrelEdge {
  from: string;
  to: string;
  type: "hierarchy" | "link" | "authored_by";
  linkType?: string;
  description?: string;
}

/** The values inside a warning's message. Each is set only by the warnings it makes sense for. */
export interface WarningData {
  /** Words in the description or body. */
  wordCount?: number;
  /**
   * Days without an update, days behind the pages around it
   * (`staleness.differential`) or behind `relatedPath` (`staleness.linked_newer`),
   * or the age that counts as old (`staleness.graph_age`).
   */
  days?: number;
  /** Old pages, out of `pageTotal` pages with a date (`staleness.graph_age`). */
  pageCount?: number;
  pageTotal?: number;
  /** The name of the page at `relatedPath` (`staleness.linked_newer`). */
  relatedName?: string;
  /** How many more linked pages changed later (`staleness.linked_newer`). Absent when none. */
  others?: number;
  /** Links pointing at the page (`staleness.high_fanin`). Counts links, not pages. */
  linkCount?: number;
  /** How often the link type is used (`underused_link_type`). */
  uses?: number;
  /** The vague words or stub markers found, or the fields left out (`invalid_frontmatter.ignored_fields`). */
  terms?: string[];
  /** The link description at fault. */
  description?: string;
  /** What that description only repeats. */
  repeats?: "type" | "target";
  /** Names of the pages the description fits as well. */
  similarTo?: string[];
  /** Frontmatter fields the body disagrees with. */
  fields?: { name: string; value: string }[];
  /** Where links of this type must point (`link_target_mismatch`). */
  targetPrefix?: string;
  /** The subcollection that is missing. */
  folder?: string;
  /** The name that breaks `pattern` (`naming_violation`). */
  stem?: string;
  pattern?: string;
}

export interface ValidationWarning {
  path: string;
  type: WarningType;
  /** What exactly is wrong, for the types that have subkinds (see `WARNING_SUBKINDS`). */
  subkind?: WarningSubkind;
  /** The other page or address the finding is about, e.g. a link's target as written. */
  relatedPath?: string;
  /** The type of the link the finding is about. For a `missing_link`, the suggested type. */
  linkType?: string;
  data?: WarningData;
  /** Rank within its type, higher first. Set only by findings meant to be worked as a ranked list (judged `missing_link`). */
  score?: number;
  /** For people. Programs should read the fields above. */
  message: string;
}

/**
 * The wire-shape of a link-type entry, exposed via REST `GET /linkTypes`,
 * `Graph.linkTypes` in the prerendered manifest, and consumed by the web
 * viewer's drawer for type-grouped edge rendering.
 *
 * Sourced from `_links/config.yaml` (NOT from `/linkTypes/{stem}.md` Things
 * — that pattern was removed in 0.9.0). The canonical key is `stem`; there
 * is no separate display name. Description is optional.
 */
export interface LinkTypeInfo {
  stem: string;
  description?: string;
  /** `follow_changes`: whether a change to the linked page concerns the page that links to it. Absent when the graph does not say. */
  followChanges?: boolean;
}

export interface SpandrelGraph {
  nodes: Map<string, SpandrelNode>;
  edges: SpandrelEdge[];
  warnings: ValidationWarning[];
  linkTypes: Map<string, LinkTypeInfo>;
}

export interface HistoryEntry {
  hash: string;
  date: string;
  author: string;
  message: string;
}
