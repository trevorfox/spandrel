/**
 * How much a finding matters, in what order to work through findings, what to
 * say about each, and what makes two findings the same one.
 *
 * The level comes from the kind of finding. It is a general rule, never a
 * rating given by a model. See "Levels" in `design.md`.
 *
 * Pure, and loads nothing but the list of warning types, so it runs in a
 * browser: `import { … } from "spandrel/audit/levels.js"`.
 */
import type { ValidationWarning, WarningData } from "../compiler/types.js";
import type { WarningType } from "../compiler/warning-types.js";

export { WARNING_SUBKINDS, WARNING_TYPES } from "../compiler/warning-types.js";
export type { WarningSubkind, WarningType } from "../compiler/warning-types.js";

// ---------------------------------------------------------------------------
// Levels and types
// ---------------------------------------------------------------------------

export type Level = "wrong" | "missed" | "polish";

/** Most important first. */
export const LEVELS: readonly { id: Level; label: string; help: string }[] = [
  { id: "wrong", label: "Wrong answers", help: "An agent could say something false." },
  { id: "missed", label: "Missed answers", help: "An agent may not find the right page." },
  { id: "polish", label: "Polish", help: "This works, but could be clearer." },
];

interface TypeInfo {
  level: Level;
  label: string;
  why: string;
  fix: string;
}

/** Most important first. The keys are part of a finding's identity: do not rename them. */
export const FINDING_TYPES = {
  contradiction: {
    level: "wrong",
    label: "Contradictions",
    why: "An agent may read either one and repeat the wrong one as fact.",
    fix: "Decide which one is right and correct the other.",
  },
  wrong_link: {
    level: "wrong",
    label: "Wrong links",
    why: "An agent follows links to answer questions, so a wrong link becomes a wrong answer.",
    fix: "Point the link at the right page, change its type, or remove it.",
  },
  broken_link: {
    level: "wrong",
    label: "Broken links",
    why: "An agent may mention the missing page as if it existed, and cannot read what should be there.",
    fix: "Correct the address, create the missing page, or remove the link.",
  },
  wrong_description: {
    level: "wrong",
    label: "Descriptions that do not match",
    why: "An agent often reads only the description, so it repeats what the description says.",
    fix: "Rewrite the description so it agrees with the page.",
  },
  missing_link: {
    level: "missed",
    label: "Missing links",
    why: "An agent on the first page has no way to know that the second one exists.",
    fix: "Add a link from the first page to the second, and say why it is there.",
  },
  orphan: {
    level: "missed",
    label: "Pages nothing links to",
    why: "An agent moves from link to link, so it may never reach this page.",
    fix: "Add a link to this page from a page about the same subject.",
  },
  repeated: {
    level: "missed",
    label: "Repeated pages",
    why: "An agent may read the copy and miss what only the other page says.",
    fix: "Merge the two pages, or leave them if the overlap is intended.",
  },
  lookalike: {
    level: "missed",
    label: "Pages hard to tell apart",
    why: "An agent picks a page by its description, so it may open the wrong one.",
    fix: "Say in the description what only this page covers.",
  },
  missing_text: {
    level: "missed",
    label: "Missing names or descriptions",
    why: "An agent picks a page by its name and description, so it may pass over this one.",
    fix: "Add the missing text at the top of the page’s file.",
  },
  unreadable: {
    level: "missed",
    label: "Pages that could not be read",
    why: "The page is not in the graph, so no agent can find it.",
    fix: "Correct the page’s file, then compile the graph again.",
  },
  vague_description: {
    level: "polish",
    label: "Vague page descriptions",
    why: "A clear description helps an agent decide faster whether to open the page.",
    fix: "Say in one sentence what the page states and when to open it.",
  },
  vague_link_description: {
    level: "polish",
    label: "Vague link descriptions",
    why: "A clear description tells an agent whether the link is worth following.",
    fix: "Say why this page points to that one.",
  },
  page_length: {
    level: "polish",
    label: "Very short, long or unfinished pages",
    why: "A thin page answers little, and a very long one is harder to use.",
    fix: "Finish the page, or split it into smaller ones.",
  },
  stale: {
    level: "polish",
    label: "Pages that may be out of date",
    why: "Old text can still be right, but it may no longer be true.",
    fix: "Read the page again and update what has changed.",
  },
  structure: {
    level: "polish",
    label: "Structure checks",
    why: "Pages that follow the same structure are easier for an agent to use.",
    fix: "Change the page to follow the rule, or change the rule.",
  },
  other: {
    level: "polish",
    label: "Other checks",
    why: "This is a check there is no advice for yet.",
    fix: "Read the message and decide whether it matters here.",
  },
} as const satisfies Record<string, TypeInfo>;

export type FindingType = keyof typeof FINDING_TYPES;
export const FINDING_TYPE_IDS = Object.keys(FINDING_TYPES) as FindingType[];

/** `satisfies` makes a new warning type a compile error until it is placed here. */
const BY_WARNING_TYPE: Partial<Record<string, FindingType>> = {
  content_conflict: "contradiction",
  link_mismatch: "wrong_link",
  broken_link: "broken_link",
  missing_link: "missing_link",
  orphan_node: "orphan",
  duplicate_node: "repeated",
  missing_name: "missing_text",
  missing_description: "missing_text",
  file_too_large: "unreadable",
  compile_timeout: "unreadable",
  invalid_frontmatter: "unreadable",
  weak_description: "vague_description",
  weak_edge_description: "vague_link_description",
  stub_marker: "page_length",
  thin_body: "page_length",
  overlong_body: "page_length",
  staleness: "stale",
  missing_index: "structure",
  unlisted_child: "structure",
  unknown_link_type: "structure",
  underused_link_type: "structure",
  companion_file_lowercase: "structure",
  missing_required_field: "structure",
  field_enum_violation: "structure",
  schema_violation: "structure",
  missing_required_link: "structure",
  disallowed_link_type: "structure",
  link_target_mismatch: "structure",
  missing_required_subcollection: "structure",
  naming_violation: "structure",
  invalid_graph_schema: "structure",
} satisfies Record<WarningType, FindingType>;

/** Subkinds that matter more than the rest of their type. */
const BY_SUBKIND: Partial<Record<string, FindingType>> = {
  "weak_description.judged_body_mismatch": "wrong_description",
  "weak_edge_description.judged_contradicts_target": "wrong_description",
  "weak_description.judged_indistinct": "lookalike",
  // The page itself is in the graph.
  "invalid_frontmatter.ignored_fields": "structure",
};

// ---------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------

/** `ai` for the judged checks, `rule` for the rest. */
export type FindingSource = "rule" | "ai";

/** A `ValidationWarning`, as compiled or as read back from storage. */
export interface FindingInput {
  path: string;
  /** Types from a newer Spandrel are allowed, and fall under `other`. */
  type: ValidationWarning["type"] | (string & {});
  message: string;
  subkind?: string | null;
  relatedPath?: string | null;
  linkType?: string | null;
  data?: WarningData | null;
  score?: number | null;
  /** Left out, it follows from the subkind. */
  source?: FindingSource;
}

export interface FindingFacts {
  subkind: string | null;
  relatedPath: string | null;
  linkType: string | null;
  data: WarningData;
}

const TAG = /^\[([\w-]+)(?:\.([\w.-]+))?\]\s*/;
const textOf = (message: string) => message.replace(TAG, "");

/** `[type.subkind]`, or `[subkind]` on its own. `[type]` has no subkind. */
function subkindIn(type: string, message: string): string | null {
  const tag = TAG.exec(message);
  return tag?.[2] ?? (tag && tag[1] !== type ? tag[1] : null);
}

type ReadFacts = Partial<Omit<FindingFacts, "subkind">>;
type Reader = (text: string, path: string) => ReadFacts;

/** Reads the groups of a pattern; no match reads nothing. */
const read =
  (pattern: RegExp, facts: (groups: string[]) => ReadFacts): Reader =>
  (text) => {
    const m = pattern.exec(text);
    return m ? facts(m.slice(1)) : {};
  };

const wordCount = read(/\((\d+) words\b/, ([n]) => ({ data: { wordCount: Number(n) } }));
const judgedLink = read(
  /^(?:"(.+?)" link|Link) to (?:".*" \((\/.*)\)|(\/.*)): (?:the target is|something in|the description) /,
  ([linkType, named, bare]) => ({ linkType, relatedPath: named ?? bare }),
);
const pairWith =
  (claim: string): Reader =>
  (text, path) => {
    const end = text.lastIndexOf(claim);
    return text.startsWith(`${path} and `) && end > 0 ? { relatedPath: text.slice(path.length + 5, end) } : {};
  };

/** `status: "open", lead: "Ana"`, with the values in JSON. */
function fieldsIn(text: string): WarningData {
  try {
    const fields = [...text.matchAll(/(.+?): ("(?:[^"\\]|\\.)*")(?:, |$)/g)].map(([, name, json]) => ({ name, value: JSON.parse(json) as string }));
    return fields.length > 0 ? { fields } : {};
  } catch {
    return {}; // Not a message Spandrel wrote.
  }
}

/**
 * What the message says, by type or `type.subkind`. Only for findings stored
 * before warnings had fields: a new warning needs its fields set, not a
 * pattern here.
 */
const READERS: Record<string, Reader> = {
  broken_link: (text, path) => {
    const [start, end] = [`Node ${path} links to `, " which does not exist"];
    return text.startsWith(start) && text.endsWith(end) ? { relatedPath: text.slice(start.length, -end.length) } : {};
  },
  "invalid_frontmatter.ignored_fields": read(/ of the wrong kind: (.+)$/, ([terms]) => ({ data: { terms: terms.split(", ") } })),
  unlisted_child: (text, path) => {
    const [start, end] = [`Node ${path} has child `, " not mentioned in its content"];
    return text.startsWith(start) && text.endsWith(end) ? { relatedPath: text.slice(start.length, -end.length) } : {};
  },
  unknown_link_type: read(/^Link edge uses linkType "(.+)" which is not declared /, ([linkType]) => ({ linkType })),
  underused_link_type: read(/^Link type "(.+)" used (\d+) times? /, ([linkType, n]) => ({ linkType, data: { uses: Number(n) } })),
  "weak_description.vague_qualifiers": read(/ vague qualifiers: (.+)$/, ([terms]) => ({ data: { terms: terms.split(", ") } })),
  "weak_description.topic_opening": wordCount,
  "weak_description.thin": wordCount,
  "weak_description.judged_indistinct": read(/ Confusable with: "(.+)"\.$/, ([names]) => ({ data: { similarTo: names.split('", "') } })),
  "weak_edge_description.missing": read(
    /^Edge of type "(.*?)" to (.+) has no description \(subkind: missing\)$/,
    ([linkType, relatedPath]) => ({ linkType, relatedPath }),
  ),
  "weak_edge_description.tautologous": read(
    /^Edge description "([^]*)" restates its (type|target) ?(?:path)? ?\(subkind: tautologous\)$/,
    ([description, repeats]) => ({ data: { description, repeats: repeats as WarningData["repeats"] } }),
  ),
  "weak_edge_description.thin": read(
    /^Edge of type "(.*?)" to (.+) has a single-word description "([^]*)" \(subkind: thin\)$/,
    ([linkType, relatedPath, description]) => ({ linkType, relatedPath, data: { description } }),
  ),
  "weak_edge_description.judged_no_reason": judgedLink,
  "weak_edge_description.judged_generic": judgedLink,
  "weak_edge_description.judged_contradicts_target": judgedLink,
  stub_marker: read(/^Body contains stub markers: (.+) \(subkind: /, ([terms]) => ({ data: { terms: terms.split(", ") } })),
  thin_body: wordCount,
  overlong_body: wordCount,
  // These two have always had fields. They are read here too because
  // `shapeWarnings` checks what a message says against what its fields say.
  "staleness.graph_age": read(/^(\d+) of (\d+) pages? (?:was|were) not updated in (\d+) days /, ([n, total, days]) => ({
    data: { pageCount: Number(n), pageTotal: Number(total), days: Number(days) },
  })),
  "staleness.linked_newer": read(
    /^(?:"(.+?)" link|Link) to "(.*)" \((\/.*)\): that page was updated (\d+) days after this one(?:, and (\d+) other linked pages? (?:was|were) too)? \(subkind: linked_newer\)$/,
    ([linkType, relatedName, relatedPath, days, others]) => ({ linkType, relatedPath, data: { days: Number(days), relatedName, ...(others && { others: Number(others) }) } }),
  ),
  "staleness.absolute": read(/^Not updated in (\d+) days /, ([days]) => ({ data: { days: Number(days) } })),
  "staleness.differential": read(/^Last updated (\d+) days before /, ([days]) => ({ data: { days: Number(days) } })),
  "staleness.high_fanin": read(/\((\d+) refs\) not updated in (\d+) days /, ([links, days]) => ({
    data: { linkCount: Number(links), days: Number(days) },
  })),
  missing_required_link: read(/ outgoing link of type `(.+)`\.$/, ([linkType]) => ({ linkType })),
  disallowed_link_type: read(/^Link type `(.+)` is not declared /, ([linkType]) => ({ linkType })),
  link_target_mismatch: read(
    /^Link of type `(.*?)` targets `(.+?)` but declared target prefix is `(.+)` \(/,
    ([linkType, relatedPath, targetPrefix]) => ({ linkType, relatedPath, data: { targetPrefix } }),
  ),
  missing_required_subcollection: read(/ required subcollection `(.+)`\.$/, ([folder]) => ({ data: { folder } })),
  naming_violation: read(/^Path stem `(.*?)` does not match .*? \(`(.+)`\)\.$/, ([stem, pattern]) => ({ data: { stem, pattern } })),
  link_mismatch: judgedLink,
  duplicate_node: pairWith(" are about the same thing"),
  content_conflict: pairWith(" appear to state contradictory"),
  "content_conflict.judged_frontmatter": read(/^Frontmatter says (.+), but the body says otherwise; /, ([said]) => ({ data: fieldsIn(said) })),
  missing_link: read(/^Considered linking to (.+) \(cos [\d.]+\)$/, ([relatedPath]) => ({ relatedPath })),
  "missing_link.judged": (text, path) => {
    const start = `${path} → `;
    const end = text.indexOf(`: ${path} refers to`);
    if (!text.startsWith(start) || end < 0) return {};
    return { relatedPath: text.slice(start.length, end), linkType: / Suggested type: (.+)\.$/.exec(text)?.[1] };
  },
};

/** By subkind if there is an entry for it, else by type. */
const lookUp = <T>(table: Partial<Record<string, T>>, type: string, subkind: string | null): T | undefined =>
  table[`${type}.${subkind}`] ?? table[type];

/**
 * What a finding is about, from its fields. Findings stored before the fields
 * existed are read from their message. Null or absent means not known.
 */
export function factsOf(f: FindingInput): FindingFacts {
  const subkind = f.subkind ?? subkindIn(f.type, f.message);
  const said = lookUp(READERS, f.type, subkind)?.(textOf(f.message), f.path) ?? {};
  return {
    subkind,
    relatedPath: f.relatedPath ?? said.relatedPath ?? null,
    linkType: f.linkType || said.linkType || null,
    data: f.data ?? said.data ?? {},
  };
}

export function findingType(f: Pick<FindingInput, "type" | "message" | "subkind">): FindingType {
  return lookUp(BY_SUBKIND, f.type, f.subkind ?? subkindIn(f.type, f.message)) ?? BY_WARNING_TYPE[f.type] ?? "other";
}

// ---------------------------------------------------------------------------
// Plain words
// ---------------------------------------------------------------------------

/** `detail` returns undefined when it lacks a fact; the message is shown instead. */
interface Words {
  title: string;
  detail?: (facts: FindingFacts, text: string) => string | undefined;
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
const quote = (s: string) => `"${s}"`;
/** `"uses" link to /b`, with what is known of it. */
const theLink = ({ linkType, relatedPath }: FindingFacts) =>
  `${linkType ? `${quote(linkType)} ` : ""}link${relatedPath ? ` to ${relatedPath}` : ""}`;
const always = (text: string) => () => text;
const withWords = (say: (words: string) => string) => ({ data }: FindingFacts) =>
  data.wordCount === undefined ? undefined : say(count(data.wordCount, "word"));

const CONTENTS_TITLE = "Description only lists contents";
const TOPIC_TITLE = "Description only names a topic";

/** By `type.subkind`, else by type: a title, and what is wrong in plain words. */
const WORDS: Record<string, Words> = {
  content_conflict: { title: "Facts contradict each other" },
  "content_conflict.judged": {
    title: "Two pages contradict each other",
    detail: always("They seem to state different facts about the same subject."),
  },
  "content_conflict.judged_frontmatter": {
    title: "Fields and text disagree",
    detail: ({ data }) =>
      data.fields &&
      `The fields at the top of the page say ${data.fields.map((f) => `${f.name}: ${JSON.stringify(f.value)}`).join(", ")}, but the text says otherwise. One of them is out of date.`,
  },
  link_mismatch: { title: "Link looks wrong" },
  "link_mismatch.judged_wrong_kind": {
    title: "Link points to the wrong kind of page",
    detail: ({ linkType, relatedPath }) =>
      relatedPath ? `${linkType ? `The ${quote(linkType)}` : "This"} link goes to ${relatedPath}, which is not the kind of page it should point to.` : undefined,
  },
  "link_mismatch.judged_contradicted": {
    title: "Pages disagree with this link",
    detail: (f) => `Something on one of the two pages says that the ${theLink(f)} is not true.`,
  },
  weak_edge_description: { title: "Link description could be clearer" },
  "weak_edge_description.missing": {
    title: "Link has no description",
    detail: (f) => `The ${theLink(f)} has no description.`,
  },
  "weak_edge_description.tautologous": {
    title: "Link description repeats the link",
    detail: ({ relatedPath, data }) =>
      data.description && data.repeats
        ? `The description ${quote(data.description)}${relatedPath ? ` on the link to ${relatedPath}` : ""} only repeats the link’s ${data.repeats === "type" ? "type" : "address"}.`
        : undefined,
  },
  "weak_edge_description.thin": {
    title: "Link description is one word",
    detail: (f) => f.data.description && `The ${theLink(f)} is described only as ${quote(f.data.description)}.`,
  },
  "weak_edge_description.judged_no_reason": {
    title: "Link description does not say why",
    detail: (f) => `The description of the ${theLink(f)} does not say why that page matters here.`,
  },
  "weak_edge_description.judged_generic": {
    title: "Link description is too general",
    detail: (f) => `The description of the ${theLink(f)} would fit any link of this type.`,
  },
  "weak_edge_description.judged_contradicts_target": {
    title: "Link description contradicts the linked page",
    detail: (f) => `The description of the ${theLink(f)} contradicts what that page says about itself.`,
  },
  weak_description: { title: "Description could be clearer" },
  "weak_description.toc_overlap": {
    title: CONTENTS_TITLE,
    detail: always("The description mostly lists the pages inside this one."),
  },
  "weak_description.vague_qualifiers": {
    title: "Description uses vague words",
    detail: ({ data }) => data.terms && `Vague words in the description: ${data.terms.join(", ")}.`,
  },
  "weak_description.topic_opening": {
    title: TOPIC_TITLE,
    detail: withWords((words) => `The description names a subject but says little about it (${words}).`),
  },
  "weak_description.thin": {
    title: "Description is very short",
    detail: withWords((words) => `The description has only ${words}.`),
  },
  "weak_description.tautology": {
    title: "Description repeats the name",
    detail: always("The description says little more than the page’s name."),
  },
  "weak_description.judged_contents_list": {
    title: CONTENTS_TITLE,
    detail: always("The description lists what the page contains instead of saying what the thing is or does."),
  },
  "weak_description.judged_topic_label": {
    title: TOPIC_TITLE,
    detail: always("The description only names a topic; it says nothing about it."),
  },
  "weak_description.judged_no_claim": {
    title: "Description does not say what this is",
    detail: always("The description does not say what the thing is or does."),
  },
  "weak_description.judged_indistinct": {
    title: "Description fits another page too",
    detail: ({ data }) =>
      `The description would fit a neighboring page just as well, so a reader cannot tell them apart.${
        data.similarTo ? ` Easily confused with: ${data.similarTo.map(quote).join(", ")}.` : ""
      }`,
  },
  "weak_description.judged_body_mismatch": {
    title: "Description does not match the page",
    detail: always("The description does not match the text: the text is about something else or contradicts it."),
  },
  "weak_description.judged_no_purpose": {
    title: "Description does not say when to open this page",
    detail: always("The description does not say what the page is for or when a reader should open it."),
  },
  duplicate_node: {
    title: "Two pages repeat each other",
    detail: always("They are about the same thing, and one repeats the other."),
  },
  missing_link: {
    title: "Possible missing link",
    detail: always("The two pages read alike, but this one does not link to the other."),
  },
  "missing_link.judged": {
    title: "Missing link",
    detail: always("The first page refers to what the second one describes, but does not link to it."),
  },
  broken_link: {
    title: "Broken link",
    detail: ({ relatedPath }) => `This page links to ${relatedPath ?? "a page"}, which does not exist.`,
  },
  orphan_node: {
    title: "No other page links here",
    detail: always("It can be reached only from the folder it is in."),
  },
  missing_name: { title: "No name", detail: always("The page’s file has no name at the top.") },
  missing_description: { title: "No description", detail: always("The page’s file has no description at the top.") },
  // The messages of these three name a file on the machine that compiled the graph.
  file_too_large: { title: "File is too large", detail: always("The page was left out because its file is too large.") },
  compile_timeout: {
    title: "Page took too long to read",
    detail: always("The page was left out because reading it took too long."),
  },
  invalid_frontmatter: {
    title: "Fields at the top cannot be read",
    detail: always("The page was left out because the fields at the top of its file cannot be used. They must be YAML or JSON."),
  },
  "invalid_frontmatter.outside_link": {
    title: "Page is a link to somewhere else",
    detail: always("The page was left out because it is a link that leads outside the graph’s folder."),
  },
  "invalid_frontmatter.ignored_fields": {
    title: "Some fields are left out",
    detail: ({ data }) => data.terms && `Not used, because the value is of the wrong kind: ${data.terms.join(", ")}.`,
  },
  stub_marker: {
    title: "Page looks unfinished",
    detail: ({ data }) => data.terms && `The text still contains: ${data.terms.join(", ")}.`,
  },
  thin_body: {
    title: "Page is very short",
    detail: ({ data: { wordCount: n } }) => (n === undefined ? undefined : n === 0 ? "The page has no text." : `The page has only ${count(n, "word")}.`),
  },
  overlong_body: { title: "Page is very long", detail: withWords((words) => `The page has ${words}.`) },
  staleness: {
    title: "Page may be out of date",
    detail: ({ subkind, data: { days, linkCount } }) => {
      if (days === undefined) return undefined;
      const age = count(days, "day");
      if (subkind === "differential") return `Last updated ${age} before the pages around it.`;
      if (linkCount === undefined) return `Not updated in ${age}.`;
      return `${count(linkCount, "link")} point${linkCount === 1 ? "s" : ""} to this page, and it was not updated in ${age}.`;
    },
  },
  "staleness.graph_age": {
    title: "Share of old pages",
    detail: ({ data: { pageCount: n, pageTotal, days } }) =>
      n !== undefined && pageTotal !== undefined && days !== undefined
        ? `${n} of ${count(pageTotal, "page")} ${n === 1 ? "was" : "were"} not updated in ${count(days, "day")}.`
        : undefined,
  },
  "staleness.linked_newer": {
    title: "A linked page changed later",
    detail: ({ relatedPath, data: { days, relatedName, others } }) => {
      const page = relatedName ?? relatedPath;
      if (!page || days === undefined) return undefined;
      return `${page} changed ${count(days, "day")} after this page did.${others ? ` ${count(others, "other linked page")} also changed later.` : ""}`;
    },
  },
  missing_index: {
    title: "Folder has no page of its own",
    detail: always("This folder has no index.md, so it has no description of its own."),
  },
  unlisted_child: {
    title: "Page does not mention a page inside it",
    detail: ({ relatedPath }) => `The text does not mention ${relatedPath ?? "a page inside it"}.`,
  },
  unknown_link_type: {
    title: "Link type is not on the list",
    detail: ({ linkType }) =>
      linkType ? `This page uses the link type ${quote(linkType)}, which is not listed in _links/config.yaml.` : undefined,
  },
  underused_link_type: {
    title: "Link type is rarely used",
    detail: ({ linkType, data }) =>
      linkType && data.uses !== undefined
        ? `The link type ${quote(linkType)} is used ${count(data.uses, "time")}. A type you already have may fit.`
        : undefined,
  },
  companion_file_lowercase: { title: "File name should be in capitals" },
  missing_required_field: { title: "A required field is missing" },
  field_enum_violation: { title: "A field has a value that is not allowed" },
  schema_violation: { title: "A field has the wrong form", detail: (_, text) => text.replace(/ \(keyword: \w+\)\.$/, ".") },
  missing_required_link: {
    title: "A required link is missing",
    detail: ({ linkType }) => (linkType ? `Pages in this folder need a link of type ${quote(linkType)}.` : undefined),
  },
  disallowed_link_type: {
    title: "Link type is not allowed here",
    detail: ({ linkType, relatedPath }) => {
      if (!linkType) return undefined;
      return relatedPath
        ? `The link to ${relatedPath} has the type ${quote(linkType)}, which pages in this folder may not use.`
        : `Pages in this folder may not have links of type ${quote(linkType)}.`;
    },
  },
  link_target_mismatch: {
    title: "Link goes to the wrong folder",
    detail: ({ linkType, relatedPath, data }) =>
      linkType && relatedPath && data.targetPrefix
        ? `The ${quote(linkType)} link goes to ${relatedPath}, but it should go to a page in ${data.targetPrefix}.`
        : undefined,
  },
  missing_required_subcollection: {
    title: "A required folder is missing",
    detail: ({ data }) => data.folder && `This page needs a folder named ${quote(data.folder)}.`,
  },
  naming_violation: {
    title: "File name does not follow the pattern",
    detail: ({ data: { stem, pattern } }) =>
      stem && pattern ? `The name ${quote(stem)} does not follow this folder’s pattern, ${pattern}.` : undefined,
  },
  invalid_graph_schema: { title: "This folder’s rules cannot be read" },
};

function wordsFor(f: FindingInput, facts: FindingFacts): { title: string; detail: string } {
  const words = lookUp(WORDS, f.type, facts.subkind);
  const text = textOf(f.message);
  return { title: words?.title ?? "Something to check", detail: words?.detail?.(facts, text) || text };
}

/** What is wrong, in plain words. */
export function describeFinding(f: FindingInput): { title: string; detail: string } {
  return wordsFor(f, factsOf(f));
}

/** One line about the finding. `{a}` and `{b}` stand for the two pages. */
function headlineFor(type: FindingType, title: string, { subkind, linkType, relatedPath }: FindingFacts): string {
  if (relatedPath !== null) {
    switch (type) {
      case "contradiction":
        return "{a} and {b} contradict each other";
      case "repeated":
        return "{a} and {b} repeat each other";
      case "missing_link":
        return subkind === "judged" ? "{a} should link to {b}" : "{a} could link to {b}";
      case "broken_link":
        return "{a}: link to {b} is broken";
      case "wrong_link":
        return `{a}: ${linkType ? `“${linkType}” ` : ""}link to {b} looks wrong`;
      case "wrong_description":
        return "{a}: description of the link to {b} does not match that page";
      case "stale":
        return "{a}: linked page {b} changed later";
      case "vague_link_description":
        return `{a}: ${subkind === "missing" ? "no" : "vague"} description on the link to {b}`;
    }
  }
  return `{a}: ${title[0].toLowerCase()}${title.slice(1)}`;
}

// ---------------------------------------------------------------------------
// Identity and merging
// ---------------------------------------------------------------------------

/** The two pages share the problem, so their order means nothing. */
const isSymmetric = (type: FindingType, relatedPath: string | null) =>
  relatedPath !== null && (type === "contradiction" || type === "repeated");

/**
 * The other page, as far as it counts for identity. Some old messages never
 * named it, and a poorly described link to another site never counted as a
 * page; using it there would change the identity of stored findings.
 */
function identityPage(f: FindingInput, type: FindingType, { subkind, relatedPath }: FindingFacts): string | null {
  if (f.type === "disallowed_link_type") return null;
  if (type === "stale") return null; // The newest linked page, which another can become.
  if (type === "vague_link_description" && (subkind === "tautologous" || !relatedPath?.startsWith("/"))) return null;
  return relatedPath;
}

/**
 * What makes two findings the same problem, across sources, runs and compiles:
 * its type and the pages it is about. Not the wording, which changes. Types
 * that hold several separate rules add the rule, and a structure check adds its
 * message, because one page can break several at once.
 *
 * Products store this string, so it must not change for a finding that exists.
 */
export function identityOf(f: FindingInput): string {
  return identityFrom(f, findingType(f), factsOf(f));
}

function identityFrom(f: FindingInput, type: FindingType, facts: FindingFacts): string {
  const other = identityPage(f, type, facts);
  const pages = isSymmetric(type, other) ? [f.path, other].sort() : [f.path, other];
  let rule: string[] = [];
  if (type === "structure" || type === "other" || (type === "vague_link_description" && other === null)) {
    rule = [f.type, textOf(f.message)];
  } else if (type === "missing_text" || type === "page_length") {
    rule = [f.type, ""];
  } else if (type === "stale" && (facts.subkind === "graph_age" || facts.subkind === "linked_newer")) {
    // The older rules share one identity. These say something else about the page.
    rule = [f.type, facts.subkind];
  }
  return JSON.stringify([type, ...pages, ...rule]);
}

export interface MergedFinding {
  identity: string;
  type: FindingType;
  level: Level;
  /** Has `{a}` for `path` and `{b}` for `relatedPath`. */
  headline: string;
  path: string;
  relatedPath: string | null;
  /** How relevant a missing link is, 0 to 1. Null for everything else. */
  score: number | null;
  suggestedLinkType: string | null;
  sources: FindingSource[];
  /** What each check said. */
  notes: { source: FindingSource; title: string; detail: string }[];
}

/** One entry per problem, however many checks found it. */
export function mergeFindings(findings: Iterable<FindingInput>): MergedFinding[] {
  const merged = new Map<string, MergedFinding>();
  for (const f of findings) {
    const type = findingType(f);
    const facts = factsOf(f);
    const identity = identityFrom(f, type, facts);
    const source = f.source ?? (facts.subkind?.startsWith("judged") ? "ai" : "rule");
    const note = { source, ...wordsFor(f, facts) };
    const known = merged.get(identity);
    if (!known) {
      merged.set(identity, {
        identity,
        type,
        level: FINDING_TYPES[type].level,
        headline: headlineFor(type, note.title, facts),
        path: f.path,
        relatedPath: facts.relatedPath,
        score: f.score ?? null,
        suggestedLinkType: type === "missing_link" ? facts.linkType : null,
        sources: [source],
        notes: [note],
      });
      continue;
    }
    if (!known.sources.includes(source)) known.sources.push(source);
    if (!known.notes.some((n) => n.source === source && n.title === note.title && n.detail === note.detail)) known.notes.push(note);
    known.score ??= f.score ?? null;
    if (type === "missing_link") known.suggestedLinkType ??= facts.linkType;
    // The same poor description on links to several pages: name none of them.
    if (!isSymmetric(type, facts.relatedPath) && known.relatedPath !== null && known.relatedPath !== facts.relatedPath) {
      known.relatedPath = null;
      known.headline = headlineFor(type, note.title, { ...facts, relatedPath: null });
    }
  }
  return [...merged.values()];
}

// ---------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------

/**
 * How many pages link to each page. Counts pages, not links, and leaves out a
 * page's links to itself. A link to a section (`/a#hours`) is a link to its
 * page. Pages nothing links to are absent.
 */
export function countIncomingPages(edges: Iterable<{ from: string; to: string; type: string }>): Map<string, number> {
  const sources = new Map<string, Set<string>>();
  for (const { from, to, type } of edges) {
    const page = to.split("#", 1)[0];
    if (type !== "link" || page === from) continue;
    const known = sources.get(page);
    if (known) known.add(from);
    else sources.set(page, new Set([from]));
  }
  return new Map([...sources].map(([page, from]) => [page, from.size]));
}

export type RankedFinding = MergedFinding & {
  /** How many pages link to `path`. */
  inDegree: number;
};

const LEVEL_ORDER = Object.fromEntries(LEVELS.map((l, i) => [l.id, i])) as Record<Level, number>;
const TYPE_ORDER = Object.fromEntries(FINDING_TYPE_IDS.map((t, i) => [t, i])) as Record<FindingType, number>;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function compareRanked(a: RankedFinding, b: RankedFinding): number {
  return (
    LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] ||
    b.inDegree - a.inDegree ||
    TYPE_ORDER[a.type] - TYPE_ORDER[b.type] ||
    (b.score ?? 0) - (a.score ?? 0) ||
    byText(a.path, b.path) ||
    byText(a.identity, b.identity)
  );
}

/**
 * By level, then the pages most others link to (see `countIncomingPages`). A
 * pair leads with its more linked page.
 */
export function rankFindings(findings: MergedFinding[], inDegree: (path: string) => number): RankedFinding[] {
  return findings
    .map((f) => {
      const here = inDegree(f.path);
      if (isSymmetric(f.type, f.relatedPath)) {
        const there = inDegree(f.relatedPath!);
        if (there > here || (there === here && f.relatedPath! < f.path)) {
          return { ...f, path: f.relatedPath!, relatedPath: f.path, inDegree: there };
        }
      }
      return { ...f, inDegree: here };
    })
    .sort(compareRanked);
}

/**
 * The first few to work on, most important first. No page appears more than
 * twice, and no type more than twice while there are others to show.
 */
export function startHere<T extends Omit<RankedFinding, "identity">>(ranked: T[], limit = 5, perPage = 2, perType = 2): T[] {
  const used = new Map<string, number>();
  const types = new Map<FindingType, number>();
  const picked = new Set<T>();
  for (const anyType of [false, true]) {
    for (const f of ranked) {
      if (picked.size >= limit) break;
      if (picked.has(f) || (!anyType && (types.get(f.type) ?? 0) >= perType)) continue;
      const pages = isSymmetric(f.type, f.relatedPath) ? [f.path, f.relatedPath!] : [f.path];
      if (pages.some((p) => (used.get(p) ?? 0) >= perPage)) continue;
      for (const p of pages) used.set(p, (used.get(p) ?? 0) + 1);
      types.set(f.type, (types.get(f.type) ?? 0) + 1);
      picked.add(f);
    }
  }
  return ranked.filter((f) => picked.has(f));
}
