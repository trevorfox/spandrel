/**
 * Whether a page should be read again when a page it links to changes.
 *
 * That depends on the link type: what a price list says matters to a page that
 * needs it, and what a person's page says does not matter to a page they own.
 * A graph says so per type, with `follow_changes` in `_links/config.yaml`.
 */
import type { LinkTypeInfo } from "../compiler/types.js";

/**
 * Not followed unless the graph says otherwise. Kept to types with one common
 * meaning: the first two name who is responsible, and the last names a page
 * that is out of use. Any other type is followed, since leaving one out would
 * hide findings without a sign.
 */
const NOT_FOLLOWED = new Set(["authored-by", "owned-by", "supersedes"]);

export function followsChanges(linkType: string, declared: ReadonlyMap<string, LinkTypeInfo>): boolean {
  return declared.get(linkType)?.followChanges ?? !NOT_FOLLOWED.has(linkType.toLowerCase().replace(/_/g, "-"));
}
