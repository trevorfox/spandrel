/** The links and other fields an author wrote at the top of a page, made safe to use. */

/** Text as written. Undefined for nothing, null for a value that is no text. */
export function textIn(value: unknown): string | undefined | null {
  if (typeof value === "string") return value || undefined;
  if (value === undefined || value === null || value === false || value === 0 || Number.isNaN(value)) return undefined;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return dateText(value);
  return null;
}

/** `2026-05-01`, with the time only when there is one. */
export function dateText(date: Date): string {
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().replace(/T00:00:00\.000Z$/, "");
}

export interface DeclaredLink {
  to: string;
  type?: string;
  description?: string;
}

/** The links in `links:`, and the names of what is left out because it is of the wrong kind. */
export function readDeclaredLinks(value: unknown): { links: DeclaredLink[]; leftOut: string[] } {
  if (value === undefined || value === null) return { links: [], leftOut: [] };
  if (!Array.isArray(value)) return { links: [], leftOut: ["`links`"] };
  const links: DeclaredLink[] = [];
  const leftOut: string[] = [];
  value.forEach((entry: unknown, i) => {
    const { to, type, description } = (entry ?? {}) as Record<string, unknown>;
    if (typeof to !== "string" || to.trim() === "") {
      leftOut.push(`link ${i + 1}`);
      return;
    }
    const [typeText, descriptionText] = [textIn(type), textIn(description)];
    if (typeText === null) leftOut.push(`the type of link ${i + 1}`);
    if (descriptionText === null) leftOut.push(`the description of link ${i + 1}`);
    links.push({ to, type: typeText ?? undefined, description: descriptionText ?? undefined });
  });
  return { links, leftOut };
}
