import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import * as spandrel from "../src/index.js";
import type { ValidationWarning } from "../src/compiler/types.js";
import {
  FINDING_TYPES,
  LEVELS,
  WARNING_SUBKINDS,
  WARNING_TYPES,
  countIncomingPages,
  describeFinding,
  factsOf,
  findingType,
  identityOf,
  mergeFindings,
  rankFindings,
  startHere,
  type FindingInput,
} from "../src/audit/levels.js";
import { everyWarning, messageOnly } from "./finding-fixtures.js";

const kindOf = (w: { type: string; subkind?: string | null }) => (w.subkind ? `${w.type}.${w.subkind}` : w.type);
const DECLARED = WARNING_TYPES.flatMap((type) => [type, ...WARNING_SUBKINDS[type].map((s) => `${type}.${s}`)]);

/** A finding with only the old fields. `kind` is the tag in the message. */
const f = (type: string, kind = "", over: Partial<FindingInput> = {}): FindingInput => ({
  path: "/a", type, message: kind ? `[${kind}] text` : "text", ...over,
});

let all: ValidationWarning[];
beforeAll(async () => {
  all = await everyWarning();
});
const one = (kind: string, where: (w: ValidationWarning) => boolean = () => true) => {
  const found = all.find((w) => kindOf(w) === kind && where(w));
  if (!found) throw new Error(`no ${kind} in the fixture`);
  return found;
};

describe("the fields on a warning", () => {
  it("has a real example of every declared type and subkind, and nothing undeclared", () => {
    const seen = new Set(all.map(kindOf));
    // Types whose findings always have a subkind never appear bare.
    const always = WARNING_TYPES.filter((t) => WARNING_SUBKINDS[t].length > 0 && t !== "missing_link" && t !== "invalid_frontmatter");
    expect([...seen].sort()).toEqual(DECLARED.filter((k) => !(always as string[]).includes(k)).sort());
  });

  it.each<[string, Partial<ValidationWarning>]>([
    ["invalid_frontmatter.ignored_fields", { path: "/notes/mixed", data: { terms: ["`author`", "link 1"] } }],
    ["broken_link", { path: "/notes/broken", relatedPath: "/gone", linkType: "uses" }],
    ["unlisted_child", { path: "/notes", relatedPath: "/notes/nameless" }],
    ["unknown_link_type", { linkType: "rhymes-with" }],
    ["weak_description.vague_qualifiers", { data: { terms: ["various", "different", "covers", "things"] } }],
    ["weak_description.topic_opening", { path: "/shops/mill", data: { wordCount: 5 } }],
    ["weak_description.thin", { path: "/shops/far", data: { wordCount: 3 } }],
    ["weak_description.judged_indistinct", { data: { similarTo: ["Mill"] } }],
    ["weak_edge_description.missing", { relatedPath: "/shops/mill", linkType: "uses" }],
    ["weak_edge_description.tautologous", { relatedPath: "/shops/station", linkType: "uses", data: { description: "uses", repeats: "type" } }],
    ["weak_edge_description.thin", { relatedPath: "/shops/mill", linkType: "owned-by", data: { description: "yes!" } }],
    ["weak_edge_description.judged_generic", { relatedPath: "/shops/mill", linkType: "owned-by" }],
    ["stub_marker.author_todo", { data: { terms: ["TODO"] } }],
    ["thin_body", { path: "/shops/mill", data: { wordCount: 4 } }],
    ["overlong_body", { path: "/shops/station", data: { wordCount: 3100 } }],
    ["staleness.absolute", { data: { days: 800 } }],
    ["staleness.differential", { data: { days: 790 } }],
    ["staleness.graph_age", { path: "/", data: { pageCount: 2, pageTotal: 6, days: 180 } }],
    ["staleness.linked_newer", { path: "/notes/odd", relatedPath: "/shops", linkType: "rhymes-with", data: { days: 80, relatedName: "Shops" } }],
    ["staleness.high_fanin", { path: "/shops/mill", data: { days: 800, linkCount: 7 } }],
    ["missing_required_link", { linkType: "owned-by" }],
    ["disallowed_link_type", { relatedPath: "/shops", linkType: "rhymes-with" }],
    ["link_target_mismatch", { relatedPath: "/shops/mill", linkType: "uses", data: { targetPrefix: "/recipes/" } }],
    ["missing_required_subcollection", { data: { folder: "menus" } }],
    ["naming_violation", { data: { stem: "Bad Stem", pattern: "^[a-z-]+$" } }],
    ["link_mismatch.judged_wrong_kind", { relatedPath: "/shops/mill", linkType: "owned-by" }],
    ["link_mismatch.judged_contradicted", { relatedPath: "/shops/mill", linkType: "owned-by" }],
    ["duplicate_node.judged", { relatedPath: "/shops/mill" }],
    ["content_conflict.judged", { relatedPath: "/shops/mill" }],
    ["content_conflict.judged_frontmatter", { data: { fields: [{ name: "status", value: "open" }, { name: "lead", value: 'Ana "Flour" Poe' }] } }],
    ["missing_link.judged", { relatedPath: "/shops/mill", linkType: "owned-by", score: 0.95 }],
    ["missing_link", { relatedPath: "/shops/mill" }],
  ])("%s carries its facts", (kind, expected) => {
    expect(all.filter((w) => kindOf(w) === kind)).toContainEqual(expect.objectContaining(expected));
  });

  it("underused_link_type counts uses", () => {
    expect(one("underused_link_type", (w) => w.linkType === "owned-by").data).toEqual({ uses: 1 });
  });

  it("never sets a field to undefined, null or empty", () => {
    for (const w of all) {
      for (const [key, value] of Object.entries(w)) expect(value, `${kindOf(w)} ${key}`).not.toBeOneOf([undefined, null, ""]);
      if (w.data) expect(Object.keys(w.data).length).toBeGreaterThan(0);
    }
  });
});

describe("levels", () => {
  // Adding a warning type without giving it a level fails here (and in `tsc`).
  it.each(WARNING_TYPES)("%s has a level, not the catch-all", (type) => {
    for (const subkind of [undefined, ...WARNING_SUBKINDS[type]]) {
      expect(findingType({ type, subkind, message: "" })).not.toBe("other");
    }
  });

  it.each([
    ["content_conflict.judged", "contradiction", "wrong"],
    ["content_conflict.judged_frontmatter", "contradiction", "wrong"],
    ["link_mismatch.judged_wrong_kind", "wrong_link", "wrong"],
    ["broken_link", "broken_link", "wrong"],
    ["weak_description.judged_body_mismatch", "wrong_description", "wrong"],
    ["weak_edge_description.judged_contradicts_target", "wrong_description", "wrong"],
    ["missing_link.judged", "missing_link", "missed"],
    ["missing_link", "missing_link", "missed"],
    ["orphan_node", "orphan", "missed"],
    ["weak_description.judged_indistinct", "lookalike", "missed"],
    ["duplicate_node.judged", "repeated", "missed"],
    ["missing_name", "missing_text", "missed"],
    ["missing_description", "missing_text", "missed"],
    ["file_too_large", "unreadable", "missed"],
    ["invalid_frontmatter", "unreadable", "missed"],
    ["invalid_frontmatter.ignored_fields", "structure", "polish"],
    ["invalid_frontmatter.outside_link", "unreadable", "missed"],
    ["weak_description.tautology", "vague_description", "polish"],
    ["weak_description.judged_topic_label", "vague_description", "polish"],
    ["weak_edge_description.missing", "vague_link_description", "polish"],
    ["thin_body", "page_length", "polish"],
    ["stub_marker.author_todo", "page_length", "polish"],
    ["staleness.absolute", "stale", "polish"],
    ["schema_violation", "structure", "polish"],
    ["missing_required_link", "structure", "polish"],
  ] as const)("%s is %s (%s)", (kind, type, level) => {
    for (const w of [one(kind), messageOnly(one(kind))]) {
      expect(findingType(w)).toBe(type);
      expect(FINDING_TYPES[findingType(w)].level).toBe(level);
    }
  });

  it("puts a type it does not know under other, as polish", () => {
    expect(findingType(f("brand_new", "brand_new.x"))).toBe("other");
    expect(FINDING_TYPES.other.level).toBe("polish");
  });

  it("has words for every finding type, and lists types in level order", () => {
    const order = LEVELS.map((l) => l.id);
    const levels = Object.values(FINDING_TYPES).map((t) => order.indexOf(t.level));
    expect(levels).toEqual([...levels].sort());
    for (const t of Object.values(FINDING_TYPES)) expect(t.label && t.why && t.fix).toBeTruthy();
  });
});

/** Facts Spandrel's old messages left out, so they cannot be read back. */
const NOT_IN_MESSAGE: Record<string, (keyof ValidationWarning)[]> = {
  broken_link: ["linkType"],
  "weak_edge_description.tautologous": ["relatedPath", "linkType"],
  disallowed_link_type: ["relatedPath"],
};

describe("findings stored before the fields existed", () => {
  it("read the same facts from the message, for every type and subkind", () => {
    for (const w of all) {
      const facts = { ...factsOf(w) };
      for (const key of NOT_IN_MESSAGE[kindOf(w)] ?? []) facts[key as "linkType"] = null;
      expect(factsOf(messageOnly(w)), w.message).toEqual(facts);
    }
  });

  it("keep their identity, for every type and subkind", () => {
    for (const w of all) expect(identityOf(messageOnly(w)), w.message).toBe(identityOf(w));
  });

  it("are explained in the same words, unless the message left the page out", () => {
    for (const w of all) {
      if (NOT_IN_MESSAGE[kindOf(w)]?.includes("relatedPath")) continue;
      expect(describeFinding(messageOnly(w))).toEqual(describeFinding(w));
      expect(mergeFindings([messageOnly(w)])).toEqual(mergeFindings([w]));
    }
  });

  it("prefers the fields to the message", () => {
    const w = { path: "/a", type: "broken_link", message: "Node /a links to /old which does not exist", relatedPath: "/new" };
    expect(factsOf(w).relatedPath).toBe("/new");
  });

  it("reads a path that holds the words around it", () => {
    const message = "Node /a b links to /x which is links to y which does not exist";
    expect(factsOf({ path: "/a b", type: "broken_link", message }).relatedPath).toBe("/x which is links to y");
  });
});

describe("plain words", () => {
  const JARGON = /\b(jev|judge[ds]?|nodes?|edges?|frontmatter|sibling|noul|composite|subkind|p=|keyword|cos)\b|^\[|tmp|undefined|null|\{/i;

  it("explains every type and subkind without jargon", () => {
    for (const w of all) {
      const { title, detail } = describeFinding(w);
      // These repeat the author's own rule or the parser's error.
      if (w.type !== "invalid_graph_schema") expect(`${title} ${detail}`, w.message).not.toMatch(JARGON);
      expect(title).not.toBe("Something to check");
      expect(detail).toMatch(/\.$|DESIGN\.md$/);
    }
  });

  it("has a title for every declared type, even with a subkind it does not know", () => {
    for (const type of WARNING_TYPES) {
      expect(describeFinding(f(type, `${type}.new_one`)).title, type).not.toBe("Something to check");
    }
  });

  it.each([
    ["broken_link", "This page links to /gone, which does not exist."],
    ["weak_edge_description.missing", 'The "uses" link to /shops/mill has no description.'],
    ["weak_edge_description.tautologous", 'The description "uses" on the link to /shops/station only repeats the link’s type.'],
    ["disallowed_link_type", 'The link to /shops has the type "rhymes-with", which pages in this folder may not use.'],
    ["staleness.high_fanin", "7 links point to this page, and it was not updated in 800 days."],
    ["thin_body", "The page has only 4 words."],
    ["link_target_mismatch", 'The "uses" link goes to /shops/mill, but it should go to a page in /recipes/.'],
    ["content_conflict.judged_frontmatter", 'The fields at the top of the page say status: "open", lead: "Ana \\"Flour\\" Poe", but the text says otherwise. One of them is out of date.'],
  ])("says what is wrong: %s", (kind, detail) => {
    expect(all.filter((w) => kindOf(w) === kind).map((w) => describeFinding(w).detail)).toContain(detail);
  });

  it("does not fail on a message Spandrel never wrote", () => {
    const message = '[content_conflict.judged_frontmatter] Frontmatter says a: "\\q", but the body says otherwise; one of them is out of date.';
    expect(describeFinding({ path: "/a", type: "content_conflict", message }).title).toBe("Fields and text disagree");
  });

  it("says one word, one day and one link in the singular", () => {
    const say = (type: string, subkind: string | undefined, data: object) => describeFinding({ path: "/a", type, subkind, data, message: "" }).detail;
    expect(say("thin_body", undefined, { wordCount: 1 })).toBe("The page has only 1 word.");
    expect(say("thin_body", undefined, { wordCount: 0 })).toBe("The page has no text.");
    expect(say("staleness", "absolute", { days: 1 })).toBe("Not updated in 1 day.");
  });

  it("shows the message when it has nothing better", () => {
    expect(describeFinding(f("brand_new", "brand_new.x"))).toEqual({ title: "Something to check", detail: "text" });
    expect(describeFinding(f("thin_body", "thin_body")).detail).toBe("text");
  });
});

describe("identity", () => {
  // Products store these strings. Changing one brings back findings people dismissed.
  it.each<[FindingInput, string]>([
    [{ path: "/a", type: "broken_link", message: "Node /a links to /b which does not exist" }, '["broken_link","/a","/b"]'],
    [f("weak_description", "thin"), '["vague_description","/a",null]'],
    [f("missing_name"), '["missing_text","/a",null,"missing_name",""]'],
    [f("stub_marker", "stub_marker.author_todo"), '["page_length","/a",null,"stub_marker",""]'],
    [f("schema_violation"), '["structure","/a",null,"schema_violation","text"]'],
    [{ path: "/b", type: "content_conflict", subkind: "judged", relatedPath: "/a", message: "" }, '["contradiction","/a","/b"]'],
    [{ path: "/a", type: "weak_edge_description", message: '[weak_edge_description.missing] Edge of type "uses" to /b has no description (subkind: missing)' }, '["vague_link_description","/a","/b"]'],
    [
      { path: "/a", type: "weak_edge_description", subkind: "tautologous", relatedPath: "/b", message: '[weak_edge_description.tautologous] Edge description "uses" restates its type (subkind: tautologous)' },
      '["vague_link_description","/a",null,"weak_edge_description","Edge description \\"uses\\" restates its type (subkind: tautologous)"]',
    ],
    [
      { path: "/a", type: "weak_edge_description", subkind: "missing", relatedPath: "https://example.com", message: '[weak_edge_description.missing] Edge of type "uses" to https://example.com has no description (subkind: missing)' },
      '["vague_link_description","/a",null,"weak_edge_description","Edge of type \\"uses\\" to https://example.com has no description (subkind: missing)"]',
    ],
  ])("stays as it is stored: %#", (finding, identity) => {
    expect(identityOf(finding)).toBe(identity);
  });

  it("does not depend on who found it, its wording, or the order of a pair", () => {
    expect(identityOf(f("weak_description", "thin"))).toBe(identityOf(f("weak_description", "weak_description.judged_no_claim", { message: "other" })));
    const pair = f("content_conflict", "content_conflict.judged", { path: "/b", relatedPath: "/a" });
    expect(identityOf(pair)).toBe(identityOf({ ...pair, path: "/a", relatedPath: "/b" }));
  });

  it("keeps directions, links and separate rules apart", () => {
    const link = f("missing_link", "missing_link.judged", { relatedPath: "/b" });
    expect(identityOf(link)).not.toBe(identityOf({ ...link, path: "/b", relatedPath: "/a" }));
    expect(identityOf(f("missing_name"))).not.toBe(identityOf(f("missing_description")));
    expect(identityOf(f("schema_violation", "", { message: "x" }))).not.toBe(identityOf(f("schema_violation", "", { message: "y" })));
    const similar = (to: string) => f("missing_link", "", { message: `[missing_link] Considered linking to ${to} (cos 0.80)` });
    expect(identityOf(similar("/b"))).not.toBe(identityOf(similar("/c")));
  });
});

describe("merging and order", () => {
  it("counts one problem found by a rule and the AI once, and knows which is which", () => {
    const merged = mergeFindings([f("weak_description", "thin"), f("weak_description", "weak_description.judged_no_claim")]);
    expect(merged).toHaveLength(1);
    expect(merged[0].sources).toEqual(["rule", "ai"]);
    expect(merged[0].notes).toHaveLength(2);
    expect(mergeFindings([f("broken_link", "", { source: "ai" })])[0].sources).toEqual(["ai"]);
  });

  it("names no single page when links with the same poor description share an identity", () => {
    const same = (relatedPath: string): FindingInput => ({
      path: "/a", type: "weak_edge_description", subkind: "tautologous", relatedPath, linkType: "uses",
      data: { description: "uses", repeats: "type" }, message: 'Edge description "uses" restates its type (subkind: tautologous)',
    });
    const [merged, ...rest] = mergeFindings([same("/b"), same("/c")]);
    expect(rest).toEqual([]);
    expect(merged.relatedPath).toBeNull();
    expect(merged.headline).toBe("{a}: link description repeats the link");
    expect(merged.notes.map((n) => n.detail)).toEqual([expect.stringContaining("/b"), expect.stringContaining("/c")]);
  });

  it.each([
    ["content_conflict.judged", "{a} and {b} contradict each other"],
    ["duplicate_node.judged", "{a} and {b} repeat each other"],
    ["missing_link.judged", "{a} should link to {b}"],
    ["missing_link", "{a} could link to {b}"],
    ["broken_link", "{a}: link to {b} is broken"],
    ["link_mismatch.judged_wrong_kind", "{a}: “owned-by” link to {b} looks wrong"],
    ["weak_edge_description.judged_contradicts_target", "{a}: description of the link to {b} does not match that page"],
    ["weak_edge_description.missing", "{a}: no description on the link to {b}"],
    ["weak_edge_description.thin", "{a}: vague description on the link to {b}"],
    ["orphan_node", "{a}: no other page links here"],
  ])("sums up %s in a line", (kind, headline) => {
    expect(mergeFindings([one(kind)])[0].headline).toBe(headline);
  });

  it("suggests a link type only for a missing link", () => {
    expect(mergeFindings([one("missing_link.judged")])[0]).toMatchObject({ suggestedLinkType: "owned-by", score: 0.95 });
    expect(mergeFindings([one("link_mismatch.judged_wrong_kind")])[0].suggestedLinkType).toBeNull();
  });

  const links: Record<string, number> = { "/hub": 18, "/mid": 5 };
  const incoming = (p: string) => links[p] ?? 0;

  it("sorts by level, then by links to the page, and puts the more linked page of a pair first", () => {
    const ranked = rankFindings(
      mergeFindings([
        f("thin_body", "", { path: "/hub" }),
        f("broken_link", "", { path: "/low", relatedPath: "/x" }),
        f("orphan_node", "", { path: "/z" }),
        f("content_conflict", "content_conflict.judged", { path: "/a", relatedPath: "/hub" }),
        f("broken_link", "", { path: "/mid", relatedPath: "/x" }),
      ]),
      incoming,
    );
    expect(ranked.map((r) => [r.level, r.path, r.inDegree])).toEqual([
      ["wrong", "/hub", 18], ["wrong", "/mid", 5], ["wrong", "/low", 0], ["missed", "/z", 0], ["polish", "/hub", 18],
    ]);
    expect(ranked[0].relatedPath).toBe("/a");
  });

  it("puts the surest missing link first among equals", () => {
    const link = (relatedPath: string, score: number) => f("missing_link", "missing_link.judged", { relatedPath, score });
    expect(rankFindings(mergeFindings([link("/b", 0.7), link("/c", 0.9)]), incoming).map((r) => r.relatedPath)).toEqual(["/c", "/b"]);
  });

  it("starts with five, at most two on a page, counting both pages of a pair", () => {
    const many = ["1", "2", "3"].map((n) => f("broken_link", "", { path: "/hub", relatedPath: `/x${n}` }));
    const pair = f("content_conflict", "content_conflict.judged", { path: "/a", relatedPath: "/hub" });
    const rest = ["/p", "/q", "/r", "/s"].map((path) => f("broken_link", "", { path, relatedPath: "/x" }));
    const top = startHere(rankFindings(mergeFindings([...many, pair, ...rest]), incoming));
    expect(top).toHaveLength(5);
    expect(top.filter((i) => i.path === "/hub" || i.relatedPath === "/hub")).toHaveLength(2);
  });

  const top = (findings: FindingInput[]) => startHere(rankFindings(mergeFindings(findings), incoming)).map((i) => i.type);
  const orphans = ["/a", "/b", "/c", "/d", "/e", "/f"].map((path) => f("orphan_node", "", { path }));
  it("takes two of a type while there are others, most important first", () => {
    const thin = ["/p", "/q", "/r"].map((path) => f("thin_body", "", { path }));
    expect(top([...orphans, ...thin, f("broken_link", "", { path: "/z", relatedPath: "/x" })])).toEqual([
      "broken_link", "orphan", "orphan", "page_length", "page_length",
    ]);
  });
  it("fills up with the same type when the others run out", () => {
    expect(top([...orphans, f("thin_body", "", { path: "/p" })])).toEqual(["orphan", "orphan", "orphan", "orphan", "page_length"]);
    expect(top(orphans.slice(0, 3))).toHaveLength(3);
  });
});

describe("countIncomingPages", () => {
  const link = (from: string, to: string, type = "link") => ({ from, to, type });
  it("counts pages, not links, and leaves out a page's links to itself", () => {
    const counts = countIncomingPages([link("/a", "/hub"), link("/a", "/hub"), link("/b", "/hub"), link("/hub", "/hub")]);
    expect(counts.get("/hub")).toBe(2);
    expect(countIncomingPages([link("/hub", "/hub")]).get("/hub") ?? 0).toBe(0);
  });
  it("counts a link to a section as a link to its page", () => {
    const counts = countIncomingPages([link("/a", "/hub#hours"), link("/a", "/hub"), link("/hub", "/hub#top")]);
    expect([...counts]).toEqual([["/hub", 1]]);
  });
  it("counts only links, not folders or authors", () => {
    expect(countIncomingPages([link("/", "/hub", "hierarchy"), link("/a", "/ana", "authored_by")]).size).toBe(0);
  });
});

describe("the module", () => {
  it("runs in a browser: it loads only the list of warning types", () => {
    const loads = (file: string) =>
      [...readFileSync(file, "utf8").matchAll(/^(import|export)(?! type)[^;]*? from "(.+?)";/gm)].map((m) => m[2]);
    expect([...new Set(loads("src/audit/levels.ts"))]).toEqual(["../compiler/warning-types.js"]);
    expect(loads("src/compiler/warning-types.ts")).toEqual([]);
  });

  it("is exported from the package", () => {
    expect(spandrel).toMatchObject({ WARNING_TYPES, WARNING_SUBKINDS, LEVELS, FINDING_TYPES, mergeFindings, rankFindings, startHere, countIncomingPages });
  });
});
