/**
 * A graph reads and writes only inside its own folder. A symbolic link in it can
 * point anywhere on the machine, so a file reached through one counts only if
 * it really is in the folder. Compared by real path: through linked folders,
 * chains of links, and a graph whose own folder is a link.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAccessConfig, readAccessConfig, requireAccessConfig } from "../src/access/config.js";
import { describeFinding, findingType } from "../src/audit/levels.js";
import { publish } from "../src/cli-publish.js";
import { compile, recompileNode } from "../src/compiler/compiler.js";
import { realPathInside } from "../src/graph-folder.js";
import { deleteThingWithReferrers, moveThing } from "../src/server/mutations.js";
import { createThing, deleteThing, updateThing } from "../src/server/writer.js";
import { storeToGraph } from "../src/storage/store-to-graph.js";
import { page } from "./finding-fixtures.js";

let base: string;
let root: string;
let away: string;
const SECRET = page("name: Vault\ndescription: Vermilion", "vermilion");
const ACCESS = 'roles:\n  public: { default: true }\npolicies:\n  public: { paths: ["/shop"], access_level: content, operations: [read] }\n';
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const link = (target: string, rel: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.symlinkSync(target, path.join(root, rel));
};

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "spandrel-links-"));
  root = path.join(base, "graph");
  // Starts with the same letters as the graph's folder.
  away = path.join(base, "graph-vault");
  write(path.join(root, "index.md"), page("name: Bakery\ndescription: A bakery"));
  write(path.join(root, "shop.md"), page("name: Shop\ndescription: The shop"));
  for (const f of ["index.md", "note.md", "DESIGN.md", "folder/index.md", "folder/deep.md"]) write(path.join(away, f), SECRET);
  write(path.join(away, "_access/config.yaml"), ACCESS);
  write(path.join(away, "_links/config.yaml"), "types:\n  vermilion: {}\n");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const read = async (dir = root) => {
  const store = await compile(dir);
  const warnings = await store.getWarnings();
  return { store, pages: (await store.getAllNodes()).map((n) => n.path).sort(), warnings, refused: warnings.filter((w) => w.subkind === "outside_link") };
};
const everythingAway = () => {
  const out: string[] = [];
  for (const f of fs.readdirSync(away, { recursive: true, encoding: "utf-8" }).sort()) {
    const full = path.join(away, f);
    out.push(fs.statSync(full).isFile() ? `${f}=${fs.readFileSync(full, "utf-8")}` : f);
  }
  return out;
};

describe("a page that is a link out of the folder", () => {
  it.each<[string, string, () => void]>([
    ["a folder's page", "/out", () => link(path.join(away, "index.md"), "out/index.md")],
    ["a page", "/out", () => link(path.join(away, "note.md"), "out.md")],
    ["a companion file", "/shops/DESIGN", () => { write(path.join(root, "shops/index.md"), page("name: Shops")); link(path.join(away, "DESIGN.md"), "shops/DESIGN.md"); }],
    ["a relative link", "/out", () => link("../../graph-vault/index.md", "out/index.md")],
    ["a linked folder", "/out", () => link(path.join(away, "folder"), "out")],
    ["a chain of links", "/out", () => { link(path.join(away, "index.md"), "_one"); link("_one", "_two"); link("../_two", "out/index.md"); }],
    ["a link through a linked folder", "/out", () => { link(away, "_vault"); link("../_vault/note.md", "out/index.md"); }],
  ])("is left out and reported, without its target: %s", async (_, at, make) => {
    make();
    const { pages, store, warnings, refused } = await read();
    expect(pages.filter((p) => !["/", "/shop", "/shops"].includes(p))).toEqual([]);
    expect(refused.map((w) => w.path)).toEqual([at]);
    expect(JSON.stringify([await store.getAllNodes(), warnings])).not.toMatch(/vermilion|vault/i);
    expect(findingType(refused[0])).toBe("unreadable");
    const words = { title: "Page is a link to somewhere else", detail: "The page was left out because it is a link that leads outside the graph’s folder." };
    expect(describeFinding(refused[0])).toEqual(words);
    expect(describeFinding({ path: at, type: "invalid_frontmatter", message: refused[0].message })).toEqual(words);
  });

  it("is left out when it is the root page", async () => {
    fs.rmSync(path.join(root, "index.md"));
    link(path.join(away, "index.md"), "index.md");
    const { pages, refused } = await read();
    expect([pages, refused.map((w) => w.path)]).toEqual([["/shop"], ["/"]]);
  });

  it("is left out when only that page is compiled again, also inside a linked folder", async () => {
    const { store } = await read();
    link(path.join(away, "note.md"), "out.md");
    link(path.join(away, "folder"), "far");
    for (const f of ["out.md", "far/index.md", "far/deep.md", "../graph-vault/note.md"]) {
      await recompileNode(store, root, path.join(root, f));
      expect((await store.getAllNodes()).map((n) => n.path).sort()).toEqual(["/", "/shop"]);
      expect((await store.getWarnings()).some((w) => w.subkind === "outside_link")).toBe(true);
    }
  });

  it("is not looked for in folders and files that are no part of the graph", async () => {
    for (const rel of ["_notes", ".hidden", "node_modules"]) link(path.join(away, "folder"), rel);
    for (const rel of ["photo.png", ".draft.md", "_draft.md"]) link(path.join(away, "note.md"), rel);
    expect((await read()).refused).toEqual([]);
  });
});

describe("links that stay inside", () => {
  it("work as before, also when the graph's folder is a link", async () => {
    write(path.join(root, "_shared/page.md"), page("name: Shared\ndescription: Shared text"));
    link("../_shared/page.md", "a/index.md");
    link("_shared/page.md", "leaf.md"); // A linked page other than index.md was never read.
    write(path.join(root, "_real/access.yaml"), ACCESS);
    link("../_real/access.yaml", "_access/config.yaml");
    fs.symlinkSync(root, path.join(base, "entry"));
    for (const dir of [root, path.join(base, "entry"), path.relative(process.cwd(), root)]) {
      const { pages, store, refused } = await read(dir);
      expect(pages).toEqual(["/", "/a", "/shop"]);
      expect((await store.getNode("/a"))?.name).toBe("Shared");
      expect(refused).toEqual([]);
      expect(readAccessConfig(dir).config?.policies.public.paths).toEqual(["/shop"]);
    }
    updateThing(path.join(base, "entry"), "/a", { name: "New" });
    expect(fs.readFileSync(path.join(root, "_shared/page.md"), "utf-8")).toContain("name: New");
    createThing(path.join(base, "entry"), "/new", { name: "New", description: "New" });
    expect(fs.existsSync(path.join(root, "new.md"))).toBe(true);
  });
});

describe("configs that are links out of the folder", () => {
  it.each<[string, () => void]>([
    ["the file", () => link(path.join(away, "_access/config.yaml"), "_access/config.yaml")],
    ["its folder", () => link(path.join(away, "_access"), "_access")],
    ["its folder, with no config there", () => link(path.join(away, "folder"), "_access")],
    ["a chain", () => { link(path.join(away, "_access/config.yaml"), "_one"); link("../_one", "_access/config.yaml"); }],
  ])("rules on access cannot be used, which is never the same as no rules: %s", async (_, make) => {
    make();
    const { config, problem } = readAccessConfig(root);
    expect([config, problem]).toEqual([null, expect.stringMatching(/outside the graph's folder/)]);
    expect(problem).not.toMatch(/vault/);
    expect(() => requireAccessConfig(root)).toThrow(/cannot be used/);
    expect(() => loadAccessConfig(root)).toThrow(/outside the graph's folder/);
    await expect(publish(root, { out: path.join(base, "site") })).rejects.toThrow(/cannot be used/);
  });

  it("rules on access that point nowhere cannot be used either", () => {
    link(path.join(away, "gone.yaml"), "_access/config.yaml");
    expect(readAccessConfig(root).problem).toMatch(/does not exist/);
    expect(() => loadAccessConfig(root)).toThrow();
  });

  it.each([["the file", "_links/config.yaml"], ["its folder", "_links"]])("link types are not read: %s", async (_, rel) => {
    link(path.join(away, rel), rel);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await (await read()).store.getLinkTypes()).size).toBe(0);
      expect(error.mock.calls.flat().join(" ")).toMatch(/outside the graph's folder/);
      expect(error.mock.calls.flat().join(" ")).not.toMatch(/vault/);
    } finally {
      error.mockRestore();
    }
  });

  it("`publish` does not copy a CNAME from outside", async () => {
    link(path.join(away, "note.md"), "CNAME");
    const quiet = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")].map((s) => s.mockImplementation(() => {}));
    try {
      await publish(root, { out: path.join(base, "site") });
    } finally {
      quiet.forEach((s) => s.mockRestore());
    }
    expect(fs.existsSync(path.join(base, "site/CNAME"))).toBe(false);
    expect(fs.existsSync(path.join(base, "site/robots.txt"))).toBe(true);
  });
});

describe("the write, move and delete tools", () => {
  const THING = { name: "New", description: "New" };
  const outside = /outside the graph's folder/;
  const unchanged = async (work: () => unknown) => {
    const before = everythingAway();
    await work();
    expect(everythingAway()).toEqual(before);
  };

  it("do not write through a link out of the folder", async () => {
    link(path.join(away, "index.md"), "a/index.md");
    link(path.join(away, "note.md"), "b.md");
    link(path.join(away, "folder"), "c");
    link(path.join(away, "not-there.md"), "d.md");
    await unchanged(() => {
      for (const p of ["/a", "/b", "/c", "/c/deep"]) expect(() => updateThing(root, p, { name: "New" }), p).toThrow(outside);
      // Below a page that is a link, which would be read and turned into a folder.
      for (const p of ["/c/new", "/d", "/b/new"]) expect(() => createThing(root, p, THING), p).toThrow(outside);
    });
    expect(fs.lstatSync(path.join(root, "b.md")).isSymbolicLink()).toBe(true);
  });

  it("do not leave the folder through `..` either", async () => {
    const graph = await storeToGraph((await read()).store);
    await unchanged(() => {
      for (const p of ["/../graph-vault/new", "../graph-vault/new", "/shop/../../graph-vault/new"]) expect(() => createThing(root, p, THING), p).toThrow(outside);
      expect(() => updateThing(root, "/../graph-vault/note", { name: "New" })).toThrow(outside);
      expect(() => deleteThing(root, "/../graph-vault/note")).toThrow(outside);
      expect(() => moveThing(root, "/shop", "/../graph-vault/shop", graph)).toThrow(outside);
    });
    expect(fs.existsSync(path.join(root, "shop.md"))).toBe(true);
  });

  /** A graph that was compiled before its files became links. */
  async function graphThenLinks() {
    write(path.join(root, "far/index.md"), page("name: Far\ndescription: Far"));
    write(path.join(root, "far/deep.md"), page("name: Deep\ndescription: Deep\nlinks: [{ to: /shop }]"));
    write(path.join(root, "tip.md"), page("name: Tip\ndescription: Tip"));
    const graph = await storeToGraph((await read()).store);
    fs.rmSync(path.join(root, "far"), { recursive: true });
    link(path.join(away, "folder"), "far");
    return graph;
  }

  it("do not move or delete inside a linked folder", async () => {
    const graph = await graphThenLinks();
    await unchanged(() => {
      expect(() => moveThing(root, "/far/deep", "/near", graph)).toThrow(outside);
      expect(() => moveThing(root, "/tip", "/far/tip", graph)).toThrow(outside);
      expect(() => deleteThingWithReferrers(root, "/far/deep", graph)).toThrow(outside);
      expect(() => deleteThing(root, "/far/deep")).toThrow(outside);
    });
    expect(fs.existsSync(path.join(root, "tip.md"))).toBe(true);
  });

  it("change nothing when one page to rewrite is outside, also in a dry run", async () => {
    const graph = await graphThenLinks();
    for (const dryRun of [true, false]) {
      await unchanged(() => {
        expect(() => moveThing(root, "/shop", "/store", graph, { dryRun })).toThrow(outside);
        expect(() => deleteThingWithReferrers(root, "/shop", graph, { cascade: "remove-link", dryRun })).toThrow(outside);
      });
    }
    expect(fs.existsSync(path.join(root, "shop.md"))).toBe(true);
  });

  it("can delete the link itself, and leave its target alone", async () => {
    link(path.join(away, "note.md"), "b.md");
    link(path.join(away, "index.md"), "a/index.md");
    await unchanged(() => {
      deleteThing(root, "/b");
      deleteThing(root, "/a");
    });
    expect(fs.readdirSync(root).sort()).toEqual(["index.md", "shop.md"]);
  });

  it("name the page and not where the link goes", () => {
    link(path.join(away, "note.md"), "b.md");
    expect(() => updateThing(root, "/b", { name: "New" })).toThrow("/b cannot be changed: it leads outside the graph's folder");
  });
});

describe("realPathInside", () => {
  it("gives the real path, for a file that is there or could be", () => {
    const real = fs.realpathSync.native(root);
    expect(realPathInside(root, path.join(root, "shop.md"))).toBe(path.join(real, "shop.md"));
    expect(realPathInside(root, path.join(root, "x/y/z.md"))).toBe(path.join(real, "x/y/z.md"));
    expect(realPathInside(root, root)).toBe(real);
    expect(realPathInside(path.join(base, "new"), path.join(base, "new/index.md"))).toBe(path.join(path.dirname(real), "new/index.md"));
    write(path.join(root, "..notes.md"), "x");
    expect(realPathInside(root, path.join(root, "..notes.md"))).not.toBeNull();
  });

  it("gives null for what leads outside, in circles or nowhere", () => {
    link("loop-b", "loop-a");
    link("loop-a", "loop-b");
    link("nowhere", "dangling");
    link("..", "up");
    for (const f of ["loop-a", "dangling", "dangling/x", "up", "up/graph-vault/note.md", "../graph-vault", ".."]) expect(realPathInside(root, path.join(root, f)), f).toBeNull();
  });
});
