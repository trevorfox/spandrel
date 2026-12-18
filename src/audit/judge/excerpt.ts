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
  const paragraphs = splitParagraphs(body);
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

function splitParagraphs(body: string): string[] {
  return body
    .replace(/\r\n/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

/**
 * Leading-paragraph excerpt without a trailing marker, plus whether anything
 * was cut. For state that carries an explicit `*_is_partial` flag instead.
 */
export function excerptWithFlag(
  body: string,
  budget: number = EXCERPT_CHAR_BUDGET,
): { text: string; partial: boolean } {
  const full = splitParagraphs(body).join("\n\n");
  const text = excerptBody(body, budget);
  if (text === full) return { text, partial: false };
  const stripped = text.endsWith(EXCERPT_ELLIPSIS)
    ? text.slice(0, -EXCERPT_ELLIPSIS.length).trimEnd()
    : text;
  return { text: stripped, partial: true };
}

/**
 * Excerpt that keeps the paragraphs mentioning the most `terms`, in their
 * original order, under `budget`. The first paragraph is always kept when it
 * fits (it usually says what the node is). Gaps are marked with an ellipsis
 * paragraph so a reader knows text was skipped.
 *
 * Used by the pair judge: a contradiction between two nodes sits in the
 * paragraphs that talk about what they share, which may be deep in a long
 * body that a leading-paragraph cut would drop. With no terms, or a body that
 * fits, this is the same as `excerptBody`.
 */
export function excerptByTerms(
  body: string,
  terms: Iterable<string>,
  budget: number = EXCERPT_CHAR_BUDGET,
): string {
  const paragraphs = splitParagraphs(body);
  if (paragraphs.length === 0) return "";
  const termList = [...new Set([...terms].map((t) => t.toLowerCase()).filter((t) => t.length > 0))];
  const full = paragraphs.join("\n\n");
  if (full.length <= budget || termList.length === 0) return excerptBody(body, budget);

  const hits = paragraphs.map((p) => {
    const lower = p.toLowerCase();
    let n = 0;
    for (const t of termList) if (lower.includes(t)) n++;
    return n;
  });

  // Greedy: first paragraph, then by hit count (ties: earlier first).
  const order = paragraphs
    .map((_, i) => i)
    .filter((i) => i !== 0 && hits[i] > 0)
    .sort((x, y) => hits[y] - hits[x] || x - y);
  const chosen = new Set<number>();
  let used = 0;
  const cost = (i: number) => paragraphs[i].length + 2 + EXCERPT_ELLIPSIS.length + 2;
  if (cost(0) <= budget) {
    chosen.add(0);
    used += cost(0);
  }
  for (const i of order) {
    if (used + cost(i) > budget) continue;
    chosen.add(i);
    used += cost(i);
  }
  if (chosen.size === 0) return excerptBody(body, budget);

  const out: string[] = [];
  let prev = -1;
  for (const i of [...chosen].sort((x, y) => x - y)) {
    if (i !== prev + 1) out.push(EXCERPT_ELLIPSIS);
    out.push(paragraphs[i]);
    prev = i;
  }
  if (prev !== paragraphs.length - 1) out.push(EXCERPT_ELLIPSIS);
  return out.join("\n\n");
}
