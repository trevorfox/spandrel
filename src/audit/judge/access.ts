/**
 * Access boundary for missing-link suggestions.
 *
 * Rule: never suggest a link from A to B when any audience that can read A
 * cannot see that B exists. Following such a suggestion writes B's path into a
 * page those readers can open.
 *
 * - "Can read A" is level `description` or higher on A: the level from which a
 *   page's links are served. At `exists` a reader gets A's path and name only.
 * - "Can see that B exists" is level `exists` or higher on B.
 *
 * Levels come from `AccessPolicy.resolveLevel`, called with each page's
 * frontmatter as every wire surface does, so default roles and deny rules
 * apply here exactly as they do to readers.
 *
 * Spec: `specs/2026-12-18-jev-graph-judges.md`, "Access boundaries".
 */

import { accessConfigProblem } from "../../access/config.js";
import { AccessPolicy, accessLevelAtLeast, policyAudiences } from "../../access/policy.js";
import type { AccessConfig, Actor } from "../../access/types.js";
import type { SpandrelNode } from "../../compiler/types.js";

/** Optional input to the judges (`JudgeGraph.access`). Absent: no boundary. */
export interface LinkAccess {
  /** May a link from `from` to `to` be suggested? */
  allowsLink(from: SpandrelNode, to: SpandrelNode): boolean;
  /** Set when the config is unusable. `allowsLink` is then always false. */
  problem?: string;
}

/** The safe answer when who can read what is unknown: allow no link. */
export function unknownAccess(problem: string): LinkAccess {
  return { allowsLink: () => false, problem };
}

/**
 * The rule for an access config, wherever it is stored. No config → undefined
 * (the graph is open, so nothing is held back). Invalid → `unknownAccess`.
 */
export function linkAccess(config: AccessConfig | null | undefined): LinkAccess | undefined {
  if (config === null || config === undefined) return undefined;
  const problem = accessConfigProblem(config);
  if (problem) return unknownAccess(problem);
  return linkAccessFromPolicy(new AccessPolicy(config), policyAudiences(config));
}

/** The rule for a host with its own policy; `audiences` must cover every kind of reader. */
export function linkAccessFromPolicy(policy: Pick<AccessPolicy, "resolveLevel">, audiences: Actor[]): LinkAccess {
  const level = (actor: Actor, node: SpandrelNode) => policy.resolveLevel(actor, node.path, node.frontmatter);
  return {
    allowsLink: (from, to) =>
      audiences.every(
        (actor) =>
          !accessLevelAtLeast(level(actor, from), "description") || accessLevelAtLeast(level(actor, to), "exists"),
      ),
  };
}
