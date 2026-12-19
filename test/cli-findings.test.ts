/** Findings by level in the human-readable output of `audit` and `compile`. */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { runAudit } from "../src/cli-audit.js";
import { page, withGraph } from "./finding-fixtures.js";

const CLEAR = "The shop on the corner, with everything a baker needs to know before opening it";
const FILES = {
  "index.md": page(`name: Bakery\ndescription: ${CLEAR}`, `${"flour ".repeat(60)} shops`),
  "shops/index.md": page(`name: Shops\ndescription: ${CLEAR}`, `${"flour ".repeat(60)} harbor mill kiosk`),
  // Nothing links to the kiosk; its body is a stub.
  "shops/kiosk.md": page(`name: Kiosk\ndescription: ${CLEAR}`, "TODO"),
  "shops/harbor.md": page(`name: Harbor\ndescription: ${CLEAR}\nlinks:\n  - to: /shops/mill\n    type: uses\n    description: Buys its flour there every morning\n  - to: /gone\n    type: uses\n    description: The old price list for flour`),
  // Linked from the harbor, so its stub comes before the kiosk's.
  "shops/mill.md": page(`name: Mill\ndescription: ${CLEAR}`, "TODO"),
};

async function audit(dir: string, format: "human" | "json") {
  const lines: string[] = [];
  const result = await runAudit({ rootDir: dir, format, stdout: (l) => lines.push(l), stderr: () => {} });
  return { result, out: lines.join("\n") };
}

describe("audit", () => {
  it("groups findings by level, most important first, most linked page first", async () => {
    const { result, out } = await withGraph(FILES, (dir) => audit(dir, "human"));
    expect(result.code).toBe(0);
    const lines = out.split("\n");
    const missed = lines.findIndex((l) => l === "Missed answers (2): An agent may not find the right page.");
    const polish = lines.findIndex((l) => l === "Polish (4): This works, but could be clearer.");
    expect(missed).toBe(0);
    expect(polish).toBeGreaterThan(missed);
    expect(out).not.toContain("Wrong answers");
    expect(lines.slice(polish + 1).map((l) => l.split(":")[0])).toEqual(["/shops/mill", "/shops/mill", "/shops/kiosk", "/shops/kiosk"]);
  });

  it("prints every finding once, on the same line as before", async () => {
    const { result, out } = await withGraph(FILES, (dir) => audit(dir, "human"));
    const printed = out.split("\n").filter((l) => l.startsWith("/"));
    expect(printed.sort()).toEqual(result.warnings.map((w) => `${w.path}: ${w.message}`).sort());
  });

  it("leaves the order of the JSON output and of the returned warnings alone", async () => {
    await withGraph(FILES, async (dir) => {
      const { result, out } = await audit(dir, "json");
      expect(JSON.parse(out)).toEqual(result.warnings);
      // Compile order: shops/harbor before shops/kiosk before shops/mill.
      expect(result.warnings.filter((w) => w.type === "thin_body").map((w) => w.path)).toEqual(["/shops/kiosk", "/shops/mill"]);
    });
  });
});

describe("compile", () => {
  it("lists warnings by level and keeps each line as it was", async () => {
    const out = await withGraph(FILES, async (dir) =>
      execFileSync(process.execPath, ["--import", "tsx", "src/cli.ts", "compile", dir], { encoding: "utf8" }));
    const warnings = out.slice(out.indexOf("\nWarnings:"), out.indexOf("\nNodes:"));
    expect(warnings).toMatch(/Wrong answers \(1\): An agent could say something false\.\n {2}\[broken_link\] \/shops\/harbor: Node \/shops\/harbor links to \/gone which does not exist\n/);
    expect(warnings.indexOf("Wrong answers")).toBeLessThan(warnings.indexOf("Missed answers"));
    expect(warnings.indexOf("Missed answers")).toBeLessThan(warnings.indexOf("Polish"));
    expect(out).toMatch(/Compiled: 5 nodes, \d+ edges, 7 warnings/);
    expect(warnings.match(/^ {2}\[\w+\] \//gm)).toHaveLength(7);
  });
});
