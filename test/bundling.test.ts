/**
 * Hosts bundle Spandrel for their servers. `createRequire(import.meta.url)`
 * keeps the path of the machine that built the bundle, so the module it loads is
 * not found anywhere else. Packages are loaded with a plain `import`.
 */
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

it("no source file loads a package through createRequire", () => {
  const src = path.join(import.meta.dirname, "../src");
  const files = fs.readdirSync(src, { recursive: true, encoding: "utf-8" }).filter((f) => /\.(m|c)?tsx?$/.test(f));
  expect(files.length).toBeGreaterThan(50);
  expect(files.filter((f) => fs.readFileSync(path.join(src, f), "utf-8").includes("createRequire"))).toEqual([]);
});
