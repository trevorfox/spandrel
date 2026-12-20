import { factsOf, type FindingFacts } from "../audit/levels.js";
import type { SpandrelEdge, SpandrelNode, ValidationWarning } from "../compiler/types.js";
import type { WarningType } from "../compiler/warning-types.js";
import type { GraphStore } from "../storage/graph-store.js";
import { accessLevelAtLeast, type AccessPolicy } from "./policy.js";
import type { AccessLevel, Actor } from "./types.js";

/** What a warning says besides facts about its own page, so what else the reader must be able to see. */
interface Says {
  /**
   * The other page it names, and the level the reader needs there: `exists`
   * where it only speaks of a link, `content` where it tells what that page says.
   */
  page?: "exists" | "content";
  /**
   * It names a link type or description, not the link. `some`: it is true if
   * any such link is visible. `every`: one of them is meant, but not which.
   */
  link?: "some" | "every";
  /** It quotes the collection's rules, which are on its DESIGN page. */
  rules?: true;
  /** It names pages beside its own. */
  siblings?: true;
  /**
   * It counts pages or links, or says there are none. Showing it only while
   * the count is complete would give a hidden link away by its absence, so the
   * reader must be able to read every page.
   */
  wholeGraph?: true;
}

const OWN_PAGE: Says = {};
const RULES: Says = { rules: true };
const WHOLE_GRAPH: Says = { wholeGraph: true };
const LINK: Says = { page: "exists" };
const OTHER_PAGE: Says = { page: "content" };

const BY_TYPE = {
  missing_index: OWN_PAGE,
  missing_name: OWN_PAGE,
  missing_description: OWN_PAGE,
  file_too_large: OWN_PAGE,
  compile_timeout: OWN_PAGE,
  invalid_frontmatter: OWN_PAGE,
  companion_file_lowercase: OWN_PAGE,
  weak_description: OWN_PAGE,
  stub_marker: OWN_PAGE,
  thin_body: OWN_PAGE,
  overlong_body: OWN_PAGE,
  staleness: OWN_PAGE,
  broken_link: LINK,
  unlisted_child: LINK,
  weak_edge_description: LINK,
  unknown_link_type: { link: "some" },
  underused_link_type: WHOLE_GRAPH,
  orphan_node: WHOLE_GRAPH,
  missing_required_field: RULES,
  field_enum_violation: RULES,
  schema_violation: RULES,
  naming_violation: RULES,
  invalid_graph_schema: RULES,
  disallowed_link_type: { ...RULES, link: "every" },
  link_target_mismatch: { ...RULES, ...LINK },
  missing_required_link: { ...RULES, ...WHOLE_GRAPH },
  missing_required_subcollection: { ...RULES, ...WHOLE_GRAPH },
  missing_link: OTHER_PAGE,
  link_mismatch: OTHER_PAGE,
  duplicate_node: OTHER_PAGE,
  content_conflict: OTHER_PAGE,
} satisfies Record<WarningType, Says>;

const BY_SUBKIND: Record<string, Says> = {
  "content_conflict.judged_frontmatter": OWN_PAGE,
  "staleness.differential": WHOLE_GRAPH,
  "staleness.graph_age": WHOLE_GRAPH,
  "staleness.high_fanin": WHOLE_GRAPH,
  // It names one page, says when that changed, and counts the others.
  "staleness.linked_newer": { ...OTHER_PAGE, ...WHOLE_GRAPH },
  "weak_description.toc_overlap": WHOLE_GRAPH,
  "weak_description.judged_contents_list": WHOLE_GRAPH,
  "weak_description.judged_indistinct": { siblings: true },
  "weak_edge_description.tautologous": { link: "every" },
  "weak_edge_description.judged_no_reason": OTHER_PAGE,
  "weak_edge_description.judged_generic": OTHER_PAGE,
  "weak_edge_description.judged_contradicts_target": OTHER_PAGE,
};

const pageOf = (address: string) => address.split("#", 1)[0];
const designOf = (path: string) => `${path.slice(0, path.lastIndexOf("/"))}/DESIGN`;

interface Reading {
  warning: ValidationWarning;
  /** Null for a type that is not Spandrel's. */
  says: Says | null;
  facts: FindingFacts;
  /** What the message says, whatever the fields say. */
  said: FindingFacts;
  /** Every page named, in a field or in the message. */
  pages: string[];
}

function readingOf(warning: ValidationWarning): Reading {
  const { path, type, message } = warning;
  const facts = factsOf(warning);
  const said = factsOf({ path, type, message, ...(warning.subkind && { subkind: warning.subkind }) });
  const key = `${type}.${facts.subkind}`;
  const says = Object.hasOwn(BY_SUBKIND, key) ? BY_SUBKIND[key] : Object.hasOwn(BY_TYPE, type) ? BY_TYPE[type] : null;
  const named = [facts.relatedPath, said.relatedPath, facts.data.targetPrefix, said.data.targetPrefix];
  const pages = named.filter((p) => p != null).map(pageOf);
  return { warning, says, facts, said, pages: [...new Set(pages)] };
}

/**
 * The warnings this actor may see, unchanged. Use it wherever warnings reach a
 * reader.
 *
 * A warning is left out whole unless the actor can read its page (`content`)
 * and see everything else it says: the pages it names, the rules it quotes,
 * the links it counts. It is also left out when that cannot be told, as for a
 * message that does not read as Spandrel wrote it or a type Spandrel does not
 * have. An actor who may see everything gets every warning.
 *
 * Works from the message too, so warnings stored without fields are safe to pass.
 * `store` must hold the whole graph, not one already cut down for the reader.
 */
export async function shapeWarnings(
  { store, policy, actor }: { store: GraphStore; policy: AccessPolicy; actor: Actor },
  warnings: ValidationWarning[],
): Promise<ValidationWarning[]> {
  if (warnings.length === 0 || policy.seesEverything(actor)) return warnings;

  const readings = warnings.map(readingOf);
  const needs = (key: keyof Says) => readings.some(({ says }) => says?.[key]);

  const edges = needs("link") || needs("wholeGraph") ? await store.getEdges({ type: "link" }) : [];
  const linksFrom = new Map<string, SpandrelEdge[]>(needs("link") ? readings.map((r) => [r.warning.path, []]) : []);
  for (const e of edges) linksFrom.get(e.from)?.push(e);
  const everyPage = needs("wholeGraph") || needs("siblings") ? await store.getAllNodes() : [];

  const nodes = new Map<string, SpandrelNode>();
  const load = async (paths: Iterable<string>) => {
    const missing = [...new Set(paths)].filter((p) => !nodes.has(p));
    for (const [p, node] of await store.getNodes(missing)) nodes.set(p, node);
  };
  const levelOf = (path: string): AccessLevel => {
    const node = nodes.get(path);
    return node ? policy.resolveLevel(actor, path, node.frontmatter ?? {}) : policy.resolveUnknownPage(actor, path);
  };
  const can = (path: string, level: AccessLevel) => accessLevelAtLeast(levelOf(path), level);
  const linkShown = (from: string, to: string, linkType?: string | null) =>
    policy.shapeEdge({ from, to, type: "link", linkType: linkType ?? undefined }, levelOf(from), levelOf(pageOf(to))) !== null;

  const parents = new Map(everyPage.map((n) => [n.path, n.parent]));
  const besides = (path: string) => everyPage.filter((n) => n.path !== path && n.parent === parents.get(path));
  await load([
    ...readings.flatMap(({ warning, pages }) => [warning.path, designOf(warning.path), ...pages]),
    ...[...linksFrom.values()].flat().map((e) => pageOf(e.to)),
    ...readings.filter(({ says }) => says?.siblings).flatMap(({ warning }) => besides(warning.path).map((n) => n.path)),
  ]);

  // Deny rules only ever lower a level, so most readers are settled by paths alone.
  const readsAll = async () => {
    const paths = everyPage.map((n) => n.path);
    if (!paths.every((p) => accessLevelAtLeast(policy.resolveLevel(actor, p), "content"))) return false;
    await load(paths);
    if (!paths.every((p) => can(p, "content"))) return false;
    // A host's `shapeEdge` can still hide links between pages that are visible.
    return edges.every((e) => !nodes.has(e.from) || !nodes.has(pageOf(e.to)) || linkShown(e.from, e.to, e.linkType));
  };
  const wholeGraph = needs("wholeGraph") && (await readsAll());

  const linksShown = ({ warning, facts }: Reading, which: "some" | "every") => {
    const { description } = facts.data;
    const meant = (linksFrom.get(warning.path) ?? []).filter(
      (e) => (facts.linkType === null || e.linkType === facts.linkType) && (description === undefined || e.description === description),
    );
    return meant.length > 0 && meant[which]((e) => linkShown(e.from, e.to, e.linkType));
  };
  const siblingsShown = ({ warning, facts, said }: Reading) => {
    if (!said.data.similarTo) return false;
    const beside = besides(warning.path);
    return [...said.data.similarTo, ...(facts.data.similarTo ?? [])].every((name) => {
      const named = beside.filter((n) => n.name === name);
      return named.length > 0 && named.every((n) => can(n.path, "content"));
    });
  };

  return readings
    .filter((r) => {
      const { warning, says, facts, said, pages } = r;
      if (!says || !can(warning.path, "content")) return false;
      if (says.page && said.relatedPath === null) return false;
      if (!pages.every((p) => can(p, says.page ?? "exists") && linkShown(warning.path, p, facts.linkType))) return false;
      // A field that names the page settles which link is meant.
      if (says.link && pages.length === 0 && !linksShown(r, says.link)) return false;
      if (says.rules && !can(designOf(warning.path), "content")) return false;
      if (says.siblings && !siblingsShown(r)) return false;
      return !says.wholeGraph || wholeGraph;
    })
    .map((r) => r.warning);
}
