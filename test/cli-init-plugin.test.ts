import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  buildPluginJson,
  buildMarketplaceJson,
  buildMcpJson,
  buildPluginAgentsMd,
  buildPluginReadme,
  buildSkillsReadme,
  HOOKS_JSON,
  BOOTSTRAP_SCRIPT,
  scaffoldPlugin,
} from "../src/cli-init.js";

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "spandrel-plugin-"));
}

describe("buildPluginJson", () => {
  it("includes name, version 0.1.0, description", () => {
    const json = JSON.parse(
      buildPluginJson({
        name: "my-plugin",
        description: "A plugin",
        author: "Trevor <t@x.com>",
        repo: "https://github.com/x/y",
      })
    );
    expect(json.name).toBe("my-plugin");
    expect(json.version).toBe("0.1.0");
    expect(json.description).toBe("A plugin");
  });

  it("uses TODO placeholders when author/repo absent", () => {
    const json = JSON.parse(
      buildPluginJson({ name: "x", description: "y" })
    );
    expect(json.author.name).toBe("TODO");
    expect(json.repository).toBe("TODO");
  });

  it("parses author 'Name <email>' into name + email", () => {
    const json = JSON.parse(
      buildPluginJson({
        name: "x",
        description: "y",
        author: "Trevor Fox <t@x.com>",
      })
    );
    expect(json.author).toEqual({ name: "Trevor Fox", email: "t@x.com" });
  });

  it("license defaults to UNLICENSED", () => {
    const json = JSON.parse(
      buildPluginJson({ name: "x", description: "y" })
    );
    expect(json.license).toBe("UNLICENSED");
  });
});
