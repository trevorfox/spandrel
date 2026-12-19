/**
 * A page with broken YAML stays out of the graph, however often one process
 * reads it. gray-matter keeps what it parsed, failures included: without
 * options, the second read returned no metadata and the raw file as the body.
 * Rules on metadata, such as hiding `status: private`, then did not apply.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AccessPolicy } from "../src/access/policy.js";
import { validatePlugin } from "../src/cli-validate-plugin.js";
import { compile, recompileNode } from "../src/compiler/compiler.js";
import { page, withGraph } from "./finding-fixtures.js";

const BROKEN = (about: string) => `---\nname: [unclosed\nstatus: private\n---\n${about}\n`;

describe("a page with broken YAML", () => {
  it.each([
    ["a page", "plans.md", "/plans"],
    ["a collection", "plans/index.md", "/plans"],
    ["a companion file", "DESIGN.md", "/DESIGN"],
  ])("is left out of the graph on every compile: %s", async (about, file, nodePath) => {
    await withGraph({ "index.md": page("name: Bakery\ndescription: A bakery"), [file]: BROKEN(about) }, async (dir) => {
      const results = [];
      for (let i = 0; i < 3; i++) {
        const store = await compile(dir);
        const node = await store.getNode(nodePath);
        results.push({ content: node?.content ?? "", unreadable: (await store.getWarnings()).some((w) => w.type === "invalid_frontmatter" && w.path === nodePath) });
      }
      expect(results).toEqual(Array(3).fill({ content: "", unreadable: true }));
    });
  });

  it("is left out when another file has the same content", async () => {
    await withGraph({ "index.md": page("name: Bakery\ndescription: A bakery"), "one.md": BROKEN("twin"), "two.md": BROKEN("twin") }, async (dir) => {
      expect((await (await compile(dir)).getAllNodes()).map((n) => n.path)).toEqual(["/"]);
    });
  });

  it("is left out when only that page is compiled again", async () => {
    const deny = { where: { status: ["private"] } };
    const policy = new AccessPolicy({ roles: { public: { default: true } }, policies: { public: { paths: ["/**"], access_level: "content", operations: ["read"], deny } } });
    await withGraph({ "index.md": page("name: Bakery\ndescription: A bakery"), "plans.md": page("name: Plans\ndescription: Next year\nstatus: private") }, async (dir) => {
      const store = await compile(dir);
      const hidden = (await store.getNode("/plans"))!;
      expect(policy.resolveLevel({ tier: "anonymous" }, "/plans", hidden.frontmatter)).toBe("none");
      fs.writeFileSync(path.join(dir, "plans.md"), BROKEN("edited while the server runs"));
      for (let i = 0; i < 2; i++) {
        await recompileNode(store, dir, path.join(dir, "plans.md"));
        expect(await store.getNode("/plans")).toBeUndefined();
      }
    });
  });

  it("is reported every time by validate-plugin", async () => {
    const files = {
      ".claude-plugin/plugin.json": JSON.stringify({ name: "bakery", version: "1.0.0", description: "A bakery" }),
      "skills/bake/SKILL.md": BROKEN("a skill"),
    };
    await withGraph(files, async (dir) => {
      for (let i = 0; i < 2; i++) {
        expect((await validatePlugin(dir)).map((issue) => issue.rule)).toContain("SKILL.md/invalid-frontmatter");
      }
    });
  });
});
