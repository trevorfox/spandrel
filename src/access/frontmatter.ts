import type { SpandrelNode } from "../compiler/types.js";
import type { WarningType } from "../compiler/warning-types.js";
import type { GraphStore } from "../storage/graph-store.js";
import { accessLevelAtLeast, type AccessPolicy } from "./policy.js";
import type { AccessLevel, Actor } from "./types.js";

interface Reader {
  store: GraphStore;
  policy: AccessPolicy;
  actor: Actor;
}
type Fields = Record<string, unknown>;

const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && [Object.prototype, null].includes(Object.getPrototypeOf(v) as object | null);

/** Files that could not be read: their pages exist, but the graph does not hold them. */
const UNREAD: readonly WarningType[] = ["invalid_frontmatter", "file_too_large", "compile_timeout"];

/**
 * The page address a value may be: `/a/b`, also as `/a/b#part`, `/a/b/` or
 * `a/b.md`. A single word is never one, or a tag could pass for a page.
 */
function addressIn(value: string): { path: string; rooted: boolean } | null {
  const rooted = value.startsWith("/");
  if (/\s*\n/.test(value) || (!rooted && (!value.includes("/") || value.includes(":")))) return null;
  let path = value.trim().split(/[#?]/, 1)[0].replace(/\.md$/i, "").replace(/\/+$/, "");
  try {
    path = decodeURI(path);
  } catch {
    // Not percent-encoded; take it as written.
  }
  return { path: rooted ? path || "/" : `/${path}`, rooted };
}

/** `/a/b/c` → `/a/b`, `/a`. The root says nothing about what is below it. */
function above(path: string): string[] {
  const parts = path.split("/").slice(1, -1);
  return parts.map((_, i) => `/${parts.slice(0, parts.length - i).join("/")}`);
}

/** Every string in a value, keys included. */
function* stringsIn(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const v of value) yield* stringsIn(v);
  else if (isFields(value)) for (const [k, v] of Object.entries(value)) yield* [k, ...stringsIn(v)];
}

/** Which of these strings are the address of a page the actor may not know of. */
async function hiddenAmong({ store, policy, actor }: Reader, strings: Iterable<string>) {
  const addresses = new Map<string, { path: string; rooted: boolean }>();
  for (const s of strings) {
    const address = addressIn(s);
    if (address) addresses.set(s, address);
  }
  const paths = [...addresses.values()].flatMap(({ path }) => [path, ...above(path)]);
  const nodes = paths.length > 0 ? await store.getNodes([...new Set(paths)]) : new Map<string, SpandrelNode>();
  const unknown = paths.some((p) => !nodes.has(p)) ? await store.getWarnings() : [];
  const unread = new Set(unknown.filter((w) => UNREAD.includes(w.type)).map((w) => w.path));

  const levelOf = (path: string): AccessLevel => {
    const node = nodes.get(path);
    return node ? policy.resolveLevel(actor, path, node.frontmatter ?? {}) : policy.resolveUnknownPage(actor, path);
  };
  const unseen = (path: string) => !accessLevelAtLeast(levelOf(path), "exists");
  return {
    /**
     * A path that is no page (`/assets/logo.png`) is judged by the nearest page
     * above it, and kept if there is none.
     */
    isHidden(value: string): boolean {
      const address = addresses.get(value);
      if (!address) return false;
      const candidates = address.rooted ? [address.path, ...above(address.path)] : [address.path];
      const page = candidates.find((p) => nodes.has(p) || unread.has(p));
      return page !== undefined && unseen(page);
    },
    /** By the rule for showing a link, which also covers a page that does not exist. */
    isHiddenLink(from: string, fromLevel: AccessLevel, link: Fields): boolean {
      if (typeof link.to !== "string" || !link.to.startsWith("/")) return false;
      const { path } = addresses.get(link.to) ?? { path: link.to };
      const linkType = typeof link.type === "string" ? link.type : undefined;
      return policy.shapeEdge({ from, to: path, type: "link", linkType }, fromLevel, levelOf(path)) === null;
    },
  };
}

const GONE = Symbol("left out");

/**
 * The value without what names a hidden page. An object that holds the address
 * of one goes as a whole: the rest of it is about that page. So does a list or
 * object with nothing left in it. Returns the same value if nothing changed.
 */
function without(value: unknown, isHidden: (v: string) => boolean): unknown {
  if (typeof value === "string") return isHidden(value) ? GONE : value;
  if (Array.isArray(value)) {
    const kept = value.map((v) => without(v, isHidden));
    if (kept.every((v, i) => v === value[i])) return value;
    const left = kept.filter((v) => v !== GONE);
    return left.length > 0 ? left : GONE;
  }
  if (!isFields(value)) return value;
  if (Object.values(value).some((v) => typeof v === "string" && isHidden(v))) return GONE;
  return withoutFields(value, isHidden);
}

function withoutFields(fields: Fields, isHidden: (v: string) => boolean): Fields | typeof GONE {
  const entries = Object.entries(fields);
  const kept = entries.filter(([k]) => !isHidden(k)).map(([k, v]) => [k, without(v, isHidden)] as const);
  if (kept.length === entries.length && kept.every(([k, v]) => v === fields[k])) return fields;
  const left = kept.filter(([, v]) => v !== GONE);
  return left.length > 0 ? Object.fromEntries(left) : GONE;
}

/**
 * A page's frontmatter for a reader who may read that page: without the links,
 * and without any other value, that would tell them of a page they may not see.
 * Use it wherever frontmatter reaches a reader; `AccessPolicy.shapeNode` returns
 * it as stored.
 *
 * Covers values that are a page's address, at any depth. It does not look
 * inside running text, which is the author's own, like the body.
 *
 * `store` must hold the whole graph. The node is not changed; the same object
 * comes back when there is nothing to leave out.
 */
export async function shapeFrontmatter(reader: Reader, node: Pick<SpandrelNode, "path" | "frontmatter">): Promise<Fields> {
  const { policy, actor } = reader;
  const stored = node.frontmatter;
  if (policy.seesEverything(actor)) return stored;

  const { isHidden, isHiddenLink } = await hiddenAmong(reader, stringsIn(stored));
  const level = policy.resolveLevel(actor, node.path, stored);
  const { links, ...rest } = stored;
  let fields = stored;
  if (Array.isArray(links)) {
    const shown = links.filter((l) => !isFields(l) || !isHiddenLink(node.path, level, l));
    if (shown.length < links.length) fields = shown.length > 0 ? { ...stored, links: shown } : rest;
  }
  const result = withoutFields(fields, isHidden);
  return result === GONE ? {} : (result as Fields);
}

/** A page's `author` for this reader: null if it is the address of a page they may not see. */
export async function shapeAuthor(reader: Reader, author: string | null): Promise<string | null> {
  if (author === null || typeof author !== "string" || reader.policy.seesEverything(reader.actor)) return author;
  return (await hiddenAmong(reader, [author])).isHidden(author) ? null : author;
}
