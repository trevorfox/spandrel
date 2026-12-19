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

function scalarText(value: unknown): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text.length === 0 || /:\/\/|\S@\S/.test(text)) return null;
  return text;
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

export function recordFields(node: SpandrelNode): RecordField[] {
  const ownSlug = node.path.split("/").pop();
  const out: RecordField[] = [];
  for (const [key, raw] of Object.entries(node.frontmatter ?? {})) {
    if (NOT_FACTS.has(key)) continue;
    const value = fieldText(raw);
    // `slug: acme` on /clients/acme restates the address; it is not a fact.
    if (value !== null && value !== ownSlug) out.push({ key, value });
    if (out.length === MAX_RECORD_FIELDS) break;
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

/** Words that join a relationship name together but carry no meaning of their own. */
const JOINERS = new Set(["by", "to", "of", "on", "in", "for", "from", "with", "is", "has"]);
const meaningWords = (s: string): string[] => words(s).filter((w) => !JOINERS.has(w));

/** Same word in another form (`owner` / `owned`), by a long shared beginning. */
function sameStem(a: string, b: string): boolean {
  if (a === b) return true;
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n >= 3 && n / Math.min(a.length, b.length) >= 0.7;
}

/**
 * Whether a field states the same relationship as a link: it names the target
 * and its key says what the link type says (`owner: jane` on an `owned-by`
 * link to Jane). Every word must have a match on the other side, so
 * `former_owner` and `replaced` never confirm a link. Anything unsure is
 * false: the question is then asked, with the fields in view.
 */
export function fieldConfirmsLink(field: RecordField, linkType: string, target: SpandrelNode): boolean {
  if (!fieldNamesNode(field, target)) return false;
  const key = meaningWords(field.key);
  const type = meaningWords(linkType);
  if (key.length === 0 || type.length === 0) return false;
  return key.every((k) => type.some((t) => sameStem(k, t))) && type.every((t) => key.some((k) => sameStem(k, t)));
}
