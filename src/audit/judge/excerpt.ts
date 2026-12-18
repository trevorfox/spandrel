/**
 * Body excerpts for judge state.
 *
 * Judges send a trimmed slice of a node's markdown body, never the whole
 * thing: enough for a reader to see what the node says, cut deliberately at
 * paragraph boundaries under a recorded character budget (spec rule 4,
 * "bodies trimmed deliberately").
 *
 * Shared by the edge, node and pair judges.
 */

/** Default character budget for one body excerpt. */
export const EXCERPT_CHAR_BUDGET = 1200;

/** Appended when the excerpt is shorter than the body it came from. */
export const EXCERPT_ELLIPSIS = "…";

/**
 * Leading paragraphs of `body` that fit within `budget` characters.
 *
 * - Paragraphs (blank-line separated) are kept whole, in order, until the
 *   next one would exceed the budget.
 * - If the first paragraph alone is over budget, it is cut at the last
 *   sentence end (else the last word boundary) under the budget.
 * - Anything cut is marked with a trailing ellipsis.
 * - Returns `""` for an empty body, so callers can omit the field rather than
 *   send an empty string.
 */
export function excerptBody(body: string, budget: number = EXCERPT_CHAR_BUDGET): string {
  const paragraphs = body
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (paragraphs.length === 0) return "";

  const kept: string[] = [];
  let length = 0;
  for (const p of paragraphs) {
    const added = kept.length === 0 ? p.length : p.length + 2; // "\n\n" joiner
    if (length + added > budget) break;
    kept.push(p);
    length += added;
  }

  if (kept.length === paragraphs.length) return kept.join("\n\n");
  if (kept.length > 0) return kept.join("\n\n") + "\n\n" + EXCERPT_ELLIPSIS;
  return cutParagraph(paragraphs[0], budget) + EXCERPT_ELLIPSIS;
}

/** Cut one over-budget paragraph at a sentence end, else a word boundary. */
function cutParagraph(p: string, budget: number): string {
  const head = p.slice(0, Math.max(0, budget - EXCERPT_ELLIPSIS.length));
  const sentenceEnd = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  if (sentenceEnd > head.length / 2) return head.slice(0, sentenceEnd + 1);
  const space = head.lastIndexOf(" ");
  if (space > 0) return head.slice(0, space).trimEnd();
  return head;
}
