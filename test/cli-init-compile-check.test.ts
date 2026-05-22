import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { scaffoldInit, scaffoldPlugin, compileCheck } from "../src/cli-init.js";

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "spandrel-cc-"));
}

describe("compileCheck", () => {
  let root: string;
  beforeEach(() => {
    root = createTempDir();
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("passes on a freshly-scaffolded graph-mode directory", async () => {
    scaffoldInit(root, { name: "Test", description: "Test graph" });
    await expect(compileCheck(root)).resolves.toBeUndefined();
  });

  it("passes on the knowledge/ subtree of a freshly-scaffolded plugin", async () => {
    scaffoldPlugin(root, { name: "test-plugin", description: "Test" });
    await expect(compileCheck(path.join(root, "knowledge"))).resolves.toBeUndefined();
  });

});
