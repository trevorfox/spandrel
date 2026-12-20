import { INLINE_MENTION_LINK_TYPE } from "../links/inline.js";
import { dateText } from "../links/declared.js";
import type { SpandrelNode, SpandrelEdge } from "../compiler/types.js";
import type {
  AccessLevel,
  AccessConfig,
  Actor,
  Policy,
  ShapedNode,
  ShapedEdge,
} from "./types.js";

const ACCESS_LEVEL_ORDER: AccessLevel[] = [
  "none",
  "exists",
  "description",
  "content",
  "traverse",
];

export function isAccessLevel(value: unknown): value is AccessLevel {
  return ACCESS_LEVEL_ORDER.includes(value as AccessLevel);
}

export function accessLevelAtLeast(level: AccessLevel, minimum: AccessLevel): boolean {
  return ACCESS_LEVEL_ORDER.indexOf(level) >= ACCESS_LEVEL_ORDER.indexOf(minimum);
}

/**
 * Inline `[text](/path)` body links compile to `link` edges typed
 * `mentions`. They expose the structure of the source's body, so they are
 * visible only to an actor who can read that body.
 */
export function isBodyDerivedEdge(edge: { type?: string; linkType?: string | null }): boolean {
  return (edge.type === undefined || edge.type === "link") && edge.linkType === INLINE_MENTION_LINK_TYPE;
}

export function pathMatchesPattern(nodePath: string, pattern: string): boolean {
  if (pattern === "/**") return true;
  if (pattern.endsWith("/**")) {
    const prefix = pattern.slice(0, -3);
    return nodePath === prefix || nodePath.startsWith(prefix + "/");
  }
  return nodePath === pattern;
}

function matchesDenyRule(
  metadata: Record<string, unknown>,
  deny: { where: Record<string, string[]> }
): boolean {
  return Object.entries(deny.where).some(([field, denied]) => deniesValue(denied, metadata[field]));
}

/** A value as the config or a page may write it: `2026-05-01` is a date to YAML, `1.0` a number. */
function formsOf(value: unknown): string[] {
  if (value instanceof Date) return [String(value), dateText(value)];
  return [String(value)];
}

/**
 * Whether a field's value is one a deny rule lists. Compared as text on both
 * sides, since YAML reads `true` and `3` as other types. The config is not
 * always as typed: a single value may stand without a list.
 *
 * A mapping, or anything else that is no plain value, cannot be compared, so it
 * counts as denied: a mistake on a page must not show it to more readers.
 */
export function deniesValue(denied: unknown, value: unknown): boolean {
  if (value === undefined) return false;
  if (Array.isArray(value)) return value.some((v) => v !== undefined && deniesValue(denied, v));
  if (typeof value === "object" && value !== null && !(value instanceof Date)) return true;
  if (denied === null || denied === undefined) return true; // A rule without values: hide, rather than guess.
  const forms = formsOf(value);
  if (typeof denied === "string" && forms.some((f) => denied.includes(f))) return true;
  return (Array.isArray(denied) ? denied : [denied]).some(
    (d) => formsOf(d).some((f) => forms.includes(f)) || (typeof value === "number" && typeof d === "string" && d.trim() !== "" && Number(d) === value),
  );
}

/** `operations` may be one word instead of a list, or be left out. */
function allows(operations: unknown, operation: string): boolean {
  return (Array.isArray(operations) || typeof operations === "string") && operations.includes(operation);
}

function actorIdentity(actor: Actor): string | null {
  return actor.tier === "anonymous" ? null : actor.id ?? null;
}

function resolveDefaultRole(config: AccessConfig): string {
  for (const [roleName, roleConfig] of Object.entries(config.roles)) {
    if (roleConfig?.default) return roleName;
  }
  return "public";
}

function lookupMembershipRole(config: AccessConfig, identity: string | null): string | null {
  if (identity === null) return null;
  for (const [roleName, roleConfig] of Object.entries(config.roles)) {
    if (roleConfig?.members?.includes(identity)) return roleName;
  }
  return null;
}

function candidateRoles(config: AccessConfig, actor: Actor): string[] {
  if (actor.roles && actor.roles.length > 0) return actor.roles;
  const identity = actorIdentity(actor);
  const membership = lookupMembershipRole(config, identity);
  if (membership !== null) return [membership];
  return [resolveDefaultRole(config)];
}

/**
 * One actor per audience a config can produce: each tier with no known
 * identity (which resolves to the default role), and one actor per role, named
 * under `roles` or only under `policies` (a host can assign either through
 * `Actor.roles`). Member identities resolve to one of those roles.
 *
 * For checks that must hold for every reader. An actor holding several roles
 * gets the highest level any of them grants, so "reads A implies sees B" holds
 * for a combination of roles whenever it holds for each role alone.
 */
export function policyAudiences(config: AccessConfig): Actor[] {
  const roles = new Set([...Object.keys(config.roles), ...Object.keys(config.policies)]);
  return [
    { tier: "anonymous" },
    { tier: "identified" },
    { tier: "authenticated" },
    ...[...roles].map((role): Actor => ({ tier: "authenticated", roles: [role] })),
  ];
}

function policyForRole(
  config: AccessConfig,
  role: string,
  nodePath: string
): Policy | null {
  const policy = config.policies[role];
  if (!policy) return null;
  if (!policy.paths.some((p) => pathMatchesPattern(nodePath, p))) return null;
  return policy;
}

function maxLevel(a: AccessLevel, b: AccessLevel): AccessLevel {
  return accessLevelAtLeast(a, b) ? a : b;
}

/**
 * The single enforcement contract every wire surface calls into. Constructed
 * once at boot from the loaded access config, then queried per request.
 *
 * Operates on inputs (path, node, edge) given to its methods — never holds
 * a reference to the graph store. This keeps the policy stateless and cheap
 * to share across surfaces.
 */
export class AccessPolicy {
  constructor(private readonly config: AccessConfig | null) {}

  /**
   * Return the access level this actor has at the given path.
   * When no config is loaded, all reads return at level `traverse` (open mode).
   *
   * Pass `null` as `metadata` when it is not known (the page's file could not
   * be read). A role with a deny rule then grants nothing, since the page might
   * be one it denies.
   */
  resolveLevel(
    actor: Actor,
    nodePath: string,
    metadata: Record<string, unknown> | null = {}
  ): AccessLevel {
    if (!this.config) return "traverse";

    const roles = candidateRoles(this.config, actor);
    let best: AccessLevel = "none";
    for (const role of roles) {
      const policy = policyForRole(this.config, role, nodePath);
      if (!policy) continue;
      if (policy.deny && (metadata === null || matchesDenyRule(metadata, policy.deny))) continue;
      best = maxLevel(best, policy.access_level);
    }
    return best;
  }

  /**
   * The level on a page whose metadata is not known, because the graph does not
   * hold it. Fails closed: rules that depend on metadata grant nothing.
   *
   * An overridden `resolveLevel` may not expect `null`, so it gets metadata that
   * looks empty and notes whether it was read.
   */
  resolveUnknownPage(actor: Actor, nodePath: string): AccessLevel {
    if (this.resolveLevel === AccessPolicy.prototype.resolveLevel) return this.resolveLevel(actor, nodePath, null);
    let read = false;
    const noted = <T>(value: T) => () => ((read = true), value);
    const metadata = new Proxy<Record<string, unknown>>({}, {
      get: noted(undefined),
      has: noted(false),
      ownKeys: noted([]),
      getOwnPropertyDescriptor: noted(undefined),
    });
    const level = this.resolveLevel(actor, nodePath, metadata);
    return read ? "none" : level;
  }

  /**
   * Whether the config lets this actor read every page there is or could be:
   * one role grants `content` or more on `/**` with no deny rule, or no config
   * is loaded.
   *
   * The config says nothing about rules a host adds by overriding
   * `resolveLevel` or `shapeEdge`, so this is then false for everyone. Such a
   * host can override this method too; false is always safe.
   */
  seesEverything(actor: Actor): boolean {
    const own = AccessPolicy.prototype;
    if (this.resolveLevel !== own.resolveLevel || this.shapeEdge !== own.shapeEdge) return false;
    const config = this.config;
    if (!config) return true;
    return candidateRoles(config, actor).some((role) => {
      const policy = config.policies[role];
      return policy?.paths.includes("/**") && !policy.deny && accessLevelAtLeast(policy.access_level, "content");
    });
  }

  /**
   * Return whether this actor can write at the given path.
   * When no config is loaded, writes are denied (closed by default).
   *
   * Layering invariant: a yes here implies the actor also has read access at
   * level `content` or higher. Implementations of this contract are required
   * to maintain that property.
   */
  canWrite(actor: Actor, nodePath: string): boolean {
    if (!this.config) return false;

    const roles = candidateRoles(this.config, actor);
    return roles.some((role) => {
      const policy = policyForRole(this.config!, role, nodePath);
      if (!policy) return false;
      return allows(policy.operations, "write") || allows(policy.operations, "admin");
    });
  }

  /**
   * Trim a node to what's visible at the given level.
   * Returns null when the level is `none`.
   */
  shapeNode(node: SpandrelNode, level: AccessLevel): ShapedNode | null {
    if (level === "none") return null;
    if (level === "exists") {
      return { path: node.path, name: node.name };
    }
    if (level === "description") {
      return {
        path: node.path,
        name: node.name,
        description: node.description,
        nodeType: node.nodeType,
        depth: node.depth,
        parent: node.parent,
        children: node.children,
      };
    }
    return { ...node };
  }

  /**
   * Gate an edge by endpoint visibility. Returns null when either endpoint
   * is invisible to the actor, or when the edge is a body-derived `mentions`
   * link and the actor cannot read the source's body (level < `content`).
   */
  shapeEdge(
    edge: SpandrelEdge,
    fromLevel: AccessLevel,
    toLevel: AccessLevel
  ): ShapedEdge | null {
    if (!accessLevelAtLeast(fromLevel, "exists")) return null;
    if (!accessLevelAtLeast(toLevel, "exists")) return null;
    if (isBodyDerivedEdge(edge) && !accessLevelAtLeast(fromLevel, "content")) return null;
    return {
      from: edge.from,
      to: edge.to,
      type: edge.type,
      linkType: edge.linkType,
      description: edge.description,
    };
  }
}
