/**
 * Frontmatter fields a judge may compare with the rest of the graph.
 *
 * Only short, readable values: a judge asks whether the body agrees with
 * `status: lost`, which a person could answer at a glance. Nested objects,
 * links, URLs, email addresses and long text are left out.
 */

import type { SpandrelNode } from "../../compiler/types.js";

export interface RecordField {
  key: string;
  value: string;
}

/** Most fields sent per page, in the order the author wrote them. */
export const MAX_RECORD_FIELDS = 12;
/** Longer values are prose, not a field. */
export const MAX_FIELD_VALUE_CHARS = 120;

/** Read by the compiler or judged elsewhere, so not facts to check here. */
const NOT_FACTS = new Set(["name", "description", "links", "author", "kind", "navigable", "created", "updated"]);

/** A date with a time, as JSON writes dates. */
const ISO_DATE_TIME = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * The day alone. YAML gives a date a time nobody wrote, and a store that keeps
 * frontmatter as JSON gives it back as text. Same short form for both, so the
 * model and the finding say what the page says.
 */
function plainDate(text: string): string {
  const day = ISO_DATE_TIME.exec(text)?.[1];
  return day && !Number.isNaN(Date.parse(text)) ? day : text;
}

function scalarText(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text.length === 0 || /:\/\/|\S@\S/.test(text)) return null;
  return plainDate(text);
}

function fieldText(value: unknown): string | null {
  let text: string | null;
  if (Array.isArray(value)) {
    const parts = value.map(scalarText);
    if (parts.length === 0 || parts.includes(null)) return null;
    text = parts.join(", ");
  } else {
    text = scalarText(value);
  }
  return text !== null && text.length <= MAX_FIELD_VALUE_CHARS ? text : null;
}

export function recordFields(node: SpandrelNode, max = MAX_RECORD_FIELDS): RecordField[] {
  const ownSlug = node.path.split("/").pop();
  const out: RecordField[] = [];
  for (const [key, raw] of Object.entries(node.frontmatter ?? {})) {
    if (NOT_FACTS.has(key)) continue;
    const value = fieldText(raw);
    // `slug: acme` on /clients/acme restates the address; it is not a fact.
    if (value !== null && value !== ownSlug) out.push({ key, value });
    if (out.length >= max) break;
  }
  return out;
}

const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Whether a field's value is `target`'s path, slug or name, or part of the
 * name (`owner: jane` for "Jane Doe"). List values match on any item.
 */
export function fieldNamesNode(field: RecordField, target: SpandrelNode): boolean {
  const slug = target.path.split("/").pop() ?? "";
  const known = new Set([...words(target.name), ...words(slug)]);
  return field.value.split(",").some((item) => {
    const text = item.trim();
    if (text === target.path) return true;
    const w = words(text);
    return w.length > 0 && w.every((x) => known.has(x));
  });
}

/** Words that say which way a relationship runs: `reports to`, `owner of`, `replaced by`. */
const DIRECTION = new Set(["by", "to", "of", "on", "in", "for", "from", "with"]);
const FILLER = new Set(["is", "has"]);

/** Same word in another form (`owner` / `owned`), by a long shared beginning. */
function sameStem(a: string, b: string): boolean {
  if (a === b) return true;
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n >= 3 && n / Math.min(a.length, b.length) >= 0.7;
}

/**
 * Whether a word names who does something (`owner`, `dependents`), judged
 * beside its other form: in `covers` / `covered` the ending is part of the verb.
 */
function namesDoer(word: string, other: string): boolean {
  if (/(er|or|ent|ant)$/.test(word)) return true;
  return /(er|or|ent|ant)s$/.test(word) && !other.startsWith(word.slice(0, -1));
}

/**
 * Whether a field states the same relationship as a link: it names the target
 * and its key says what the link type says (`owner: jane` on an `owned-by`
 * link to Jane). Every word must have a match on the other side, so
 * `former_owner` and `replaced` never confirm a link. It must also run the same
 * way: `owner: jane` does not confirm `owns`, nor `replaced_by` `replaces`.
 * Anything unsure is false: the questions are then asked, with the fields in view.
 */
export function fieldConfirmsLink(field: RecordField, linkType: string, target: SpandrelNode): boolean {
  if (!fieldNamesNode(field, target)) return false;
  const split = (s: string) => {
    const all = words(s).filter((w) => !FILLER.has(w));
    return { meaning: all.filter((w) => !DIRECTION.has(w)), way: all.filter((w) => DIRECTION.has(w)).join(" ") };
  };
  const key = split(field.key);
  const type = split(linkType);
  if (key.meaning.length === 0 || type.meaning.length === 0) return false;
  const matches = (from: string[], to: string[]) => from.every((x) => to.some((y) => sameStem(x, y)));
  if (!matches(key.meaning, type.meaning) || !matches(type.meaning, key.meaning)) return false;

  const singular = (ws: string[]) => ws.map((w) => w.replace(/s$/, "")).join(" ");
  const doer = (ws: string[], others: string[]) =>
    ws.some((w) => namesDoer(w, others.find((o) => sameStem(w, o))!));
  const keyDoer = doer(key.meaning, type.meaning);
  const typeDoer = doer(type.meaning, key.meaning);
  if (key.way === type.way) return singular(key.meaning) === singular(type.meaning) || keyDoer === typeDoer;
  // `owner` is who it is `owned by`.
  return (key.way === "" && keyDoer && type.way === "by") || (type.way === "" && typeDoer && key.way === "by");
}
