import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { scaffoldPlugin, compileCheck } from "../src/cli-init.js";
import { validatePlugin } from "../src/cli-validate-plugin.js";

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "spandrel-e2e-"));
}

describe("init e2e — plugin mode", () => {
  let root: string;
  beforeEach(() => {
    root = createTempDir();
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("scaffolded plugin compiles cleanly", async () => {
    const proj = path.join(root, "my-plugin");
    scaffoldPlugin(proj, {
      name: "my-plugin",
      description: "Test plugin",
      author: "Trevor <t@x.com>",
      repo: "https://github.com/x/y",
    });

    await expect(compileCheck(path.join(proj, "knowledge"))).resolves.toBeUndefined();
  });

  it("plugin.json is valid JSON with the expected shape", () => {
    const proj = path.join(root, "p2");
    scaffoldPlugin(proj, { name: "p2", description: "x" });
    const pj = JSON.parse(
      fs.readFileSync(path.join(proj, ".claude-plugin/plugin.json"), "utf-8")
    );
    expect(pj.name).toBe("p2");
    expect(pj.version).toBe("0.1.0");
    expect(pj.description).toBe("x");
  });

  it("marketplace.json is valid JSON", () => {
    const proj = path.join(root, "p3");
    scaffoldPlugin(proj, { name: "p3", description: "x" });
    const mp = JSON.parse(
      fs.readFileSync(path.join(proj, ".claude-plugin/marketplace.json"), "utf-8")
    );
    expect(mp.plugins[0].source).toBe("./");
  });

  it(".mcp.json is valid JSON pointing at knowledge/", () => {
    const proj = path.join(root, "p4");
    scaffoldPlugin(proj, { name: "p4", description: "x" });
    const mcp = JSON.parse(fs.readFileSync(path.join(proj, ".mcp.json"), "utf-8"));
    expect(mcp.mcpServers.p4.args).toContain("${CLAUDE_PLUGIN_ROOT}/knowledge");
  });

  it("scaffolded plugin (including deployment skills) passes validate-plugin with no errors", async () => {
    const proj = path.join(root, "p6");
    scaffoldPlugin(proj, {
      name: "p6",
      description: "Test plugin",
      author: "Trevor <t@x.com>",
      repo: "https://github.com/x/y",
    });

    const issues = await validatePlugin(proj);
    const errors = issues.filter((i) => i.severity === "error");
    expect(errors).toEqual([]);
  });

  it("hooks scaffold is executable", () => {
    const proj = path.join(root, "p5");
    scaffoldPlugin(proj, { name: "p5", description: "x", withHook: true });
    const stat = fs.statSync(path.join(proj, "hooks/bootstrap-skills.sh"));
    // Owner-executable bit (0o100 = 64 in decimal)
    expect(stat.mode & 0o100).toBe(0o100);
  });
});
