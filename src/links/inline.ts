/**
 * Links written in a page's text, such as `[Billing](/services/billing)`.
 *
 * The compiler makes an edge of each, with this type and the words of the link
 * as its description. The author wrote neither, so rules about types and
 * descriptions do not apply. An author may also declare a link of this type in
 * frontmatter; that one is theirs.
 */
import type { SpandrelEdge, SpandrelNode } from "../compiler/types.js";

export const INLINE_MENTION_LINK_TYPE = "mentions";

/**
 * Whether the edge comes from its source's text. Edges do not record where they
 * came from, so this looks for the link in the source's frontmatter. A link
 * that is in both, with the same description, counts as declared.
 */
export function isInlineLink(edge: SpandrelEdge, source: Pick<SpandrelNode, "frontmatter"> | undefined): boolean {
  if (edge.type !== "link" || edge.linkType !== INLINE_MENTION_LINK_TYPE) return false;
  const declared: unknown = source?.frontmatter?.links;
  if (!Array.isArray(declared)) return true;
  return !declared.some(
    (l) => l?.to === edge.to && l.type === INLINE_MENTION_LINK_TYPE && (l.description || undefined) === (edge.description || undefined),
  );
}
