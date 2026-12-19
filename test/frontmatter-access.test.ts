/**
 * A page's frontmatter can name other pages: in `links`, as its `author`, or
 * in any field of the author's own. A reader who cannot see such a page does
 * not get its path from there either.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { shapeFrontmatter } from "../src/access/frontmatter.js";
import { AccessPolicy } from "../src/access/policy.js";
import type { AccessConfig, AccessLevel, Actor } from "../src/access/types.js";
import { publish } from "../src/cli-publish.js";
import { compile } from "../src/compiler/compiler.js";
import { createRestRouter } from "../src/rest/router.js";
import { createMcpServer } from "../src/server/mcp.js";
import { page, withGraph } from "./finding-fixtures.js";

const actor = { tier: "anonymous" } as const;
const only = (paths: string[], deny?: Record<string, string[]>): AccessConfig => ({
  roles: { public: { default: true } },
  policies: { public: { paths, access_level: "content", operations: ["read"], ...(deny && { deny: { where: deny } }) } },
});
const yamlOf = (paths: string[]) =>
  `roles:\n  public: { default: true }\npolicies:\n  public: { paths: ${JSON.stringify(paths)}, access_level: content, operations: [read] }\n`;
const VISITOR = ["/", "/open", "/open/**"];

/** Every fact about a hidden page carries one of these words. */
const SECRET = /quill|zephyr|obsidian|vermilion/i;
const HARBOR = `name: Harbor
description: The harbor shop
author: /quill/zephyr
tags: [quay, staff]
links:
  - { to: /quill/ledger, type: vermilion, description: Where the zephyr numbers are }
  - { to: "/quill/ledger#totals", type: uses, description: Obsidian totals }
  - { to: /quill/never-written, type: uses, description: Obsidian plans }
  - { to: /open/mill, type: uses, description: Flour comes from here }
  - { to: "https://example.com/flour", type: cites, description: The price list }
related: [/quill/ledger, /open/mill, quill/ledger.md]
owner: { page: /quill/zephyr, note: The obsidian desk }
history:
  - { page: /quill/ledger/, note: The vermilion years }
  - { page: /open/mill, note: The good years }
backup: /quill
broken: /vermilion
logo: /assets/logo.png
prices: { small: 3, "/quill/ledger": 4 }
hours: 9/17
opened: 2020-01-02`;
const FILES: Record<string, string> = {
  "_access/config.yaml": yamlOf(VISITOR),
  "index.md": page("name: Bakery\ndescription: A bakery with two shops", "open"),
  "open/index.md": page("name: Open\ndescription: What visitors may read\nlinks:\n  - { to: /quill, type: uses, description: The obsidian room }", "harbor mill"),
  "open/harbor.md": page(HARBOR),
  "open/mill.md": page("name: Mill\ndescription: Where the flour comes from\nauthor: Ana Poe"),
  "staff.md": page("name: Staff\ndescription: Hidden, and also the name of a tag"),
  "vermilion.md": "---\nname: [unclosed\n---\nBroken, so not in the graph\n",
  "quill/index.md": page("name: Quill\ndescription: For staff only", "ledger zephyr"),
  "quill/ledger.md": page("name: Ledger\ndescription: What every customer owes"),
  "quill/zephyr.md": page("name: Zephyr\ndescription: Who runs the place"),
};
const SHOWN = {
  name: "Harbor",
  description: "The harbor shop",
  tags: ["quay", "staff"],
  links: [
    { to: "/open/mill", type: "uses", description: "Flour comes from here" },
    { to: "https://example.com/flour", type: "cites", description: "The price list" },
  ],
  related: ["/open/mill"],
  history: [{ page: "/open/mill", note: "The good years" }],
  logo: "/assets/logo.png",
  prices: { small: 3 },
  hours: "9/17",
  opened: new Date("2020-01-02"),
};

describe("shapeFrontmatter", () => {
  const shaped = (policy: AccessPolicy, nodePath: string, who: Actor = actor) =>
    withGraph(FILES, async (dir) => {
      const store = await compile(dir);
      const node = (await store.getNode(nodePath))!;
      const before = structuredClone(node.frontmatter);
      const result = await shapeFrontmatter({ store, policy, actor: who }, node);
      expect(node.frontmatter).toEqual(before); // the store's own copy is untouched
      return { result, stored: node.frontmatter };
    });

  it("leaves out every value that is the address of a hidden page, with what is said about it", async () => {
    expect((await shaped(new AccessPolicy(only(VISITOR)), "/open/harbor")).result).toEqual(SHOWN);
  });

  it("leaves out a field that only held hidden pages, rather than show it empty", async () => {
    expect((await shaped(new AccessPolicy(only(VISITOR)), "/open")).result).toEqual({ name: "Open", description: "What visitors may read" });
  });

  it("changes nothing for whoever may see everything, or when nothing hidden is named", async () => {
    for (const policy of [new AccessPolicy(null), new AccessPolicy(only(["/**"]))]) {
      const { result, stored } = await shaped(policy, "/open/harbor");
      expect(result).toBe(stored);
    }
    const mill = await shaped(new AccessPolicy(only(VISITOR)), "/open/mill");
    expect(mill.result).toBe(mill.stored);
  });

  it("follows deny rules and a host's own resolveLevel", async () => {
    const denied = await shaped(new AccessPolicy(only(["/**"], { name: ["Zephyr"] })), "/open/harbor");
    expect(denied.result).not.toHaveProperty("author");
    expect(denied.result).toHaveProperty("backup", "/quill");

    class NoQuill extends AccessPolicy {
      override resolveLevel(who: Actor, p: string, metadata: Record<string, unknown> = {}): AccessLevel {
        return /^\/(quill|vermilion|staff)/.test(p) ? "none" : super.resolveLevel(who, p, metadata);
      }
    }
    expect((await shaped(new NoQuill(null), "/open/harbor")).result).toEqual(SHOWN);
  });
});

describe("hidden pages named in frontmatter stay out of", () => {
  const bundle = async (files: Record<string, string>, use: (read: (f: string) => string, written: string[]) => void) =>
    withGraph(files, async (dir) => {
      const out = path.join(dir, "_out");
      await publish(dir, { out, static: true });
      const written = fs.readdirSync(out, { recursive: true, encoding: "utf8" }).filter((f) => fs.statSync(path.join(out, f)).isFile() && !f.startsWith("assets"));
      use((f) => fs.readFileSync(path.join(out, f), "utf8"), written);
    });

  it("every file publish writes", async () => {
    await bundle(FILES, (read, written) => {
      for (const f of ["graph.json", "open/harbor.json", "open/harbor.md", "open/harbor/index.json", "open/harbor/index.md", "open/harbor/index.html"]) {
        expect(written).toContain(f);
      }
      for (const f of written) {
        expect(f).not.toMatch(SECRET);
        expect(read(f), f).not.toMatch(SECRET);
      }
      const harbor = JSON.parse(read("open/harbor.json"));
      expect(harbor.author).toBeNull();
      expect(harbor.frontmatter.links).toEqual(SHOWN.links);
      expect(JSON.parse(read("open/mill.json")).author).toBe("Ana Poe");
    });
  }, 30_000);

  it("nothing, in a bundle that shows every page: frontmatter is the same as without a config", async () => {
    const contents = new Map<string, string>();
    const { "_access/config.yaml": _config, ...open } = FILES;
    await bundle(open, (read, written) => written.forEach((f) => contents.set(f, read(f))));
    await bundle({ ...open, "_access/config.yaml": yamlOf(["/**"]) }, (read, written) => {
      expect(written.sort()).toEqual([...contents.keys()].sort());
      const before = (f: string) => contents.get(f)!;
      const named = ({ path, author, frontmatter }: { path: string; author: string; frontmatter: object }) => ({ path, author, frontmatter });
      for (const f of written) {
        if (f === "graph.json") expect(JSON.parse(read(f)).nodes.map(named)).toEqual(JSON.parse(before(f)).nodes.map(named));
        else if (f.endsWith(".json")) expect(named(JSON.parse(read(f))), f).toEqual(named(JSON.parse(before(f))));
        else expect(read(f), f).toBe(before(f));
      }
      expect(read("open/harbor.md")).toMatch(SECRET);
    });
  }, 30_000);

  it("but a link the author wrote in the text of a visible page stays", async () => {
    const files = { ...FILES, "open/mill.md": page("name: Mill\ndescription: Where the flour comes from", "Ask [the office](/quill/ledger).") };
    await bundle(files, (read) => {
      expect(read("open/mill.md")).toContain("[the office](/quill/ledger)");
      expect(JSON.parse(read("graph.json")).edges.filter((e: { to: string }) => SECRET.test(e.to))).toEqual([]);
    });
  }, 30_000);

  it("MCP and REST, which send no frontmatter but do send the author", async () => {
    await withGraph(FILES, async (dir) => {
      const store = await compile(dir);
      const ask = async (policy: AccessPolicy, nodePath: string) => {
        const server = await createMcpServer({ store, policy });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "test", version: "1.0.0" });
        await Promise.all([server.connect(st), client.connect(ct)]);
        const out: { author: string | null }[] = [];
        for (const name of ["get_node", "context"]) {
          const result = await client.callTool({ name, arguments: { path: nodePath } });
          out.push(JSON.parse((result.content as { text: string }[])[0].text));
        }
        await client.close();
        const router = createRestRouter({ store, policy });
        out.push((await (await router(new Request(`http://localhost/node${nodePath}`)))!.json()) as { author: string | null });
        // A page inside another's answer is shaped the same way.
        const parent = (await (await router(new Request("http://localhost/node/open?depth=1")))!.json()) as { children: { path: string; author: string | null }[] };
        out.push(parent.children.find((c) => c.path === nodePath)!);
        // MCP leaves out fields that are null.
        return out.map((n) => ({ ...n, author: n.author ?? null }));
      };
      const visitor = await ask(new AccessPolicy(only(VISITOR)), "/open/harbor");
      expect(visitor.map((n) => n.author)).toEqual([null, null, null, null]);
      expect(JSON.stringify(visitor)).not.toMatch(SECRET);
      expect((await ask(new AccessPolicy(null), "/open/harbor")).map((n) => n.author)).toEqual(Array(4).fill("/quill/zephyr"));
      expect((await ask(new AccessPolicy(only(VISITOR)), "/open/mill")).map((n) => n.author)).toEqual(Array(4).fill("Ana Poe"));
    });
  });
});
