import { describe, it, expect } from "vitest";
import { validateName, parseInitArgs } from "../src/cli-init.js";

describe("validateName", () => {
  it("accepts a kebab-case name", () => {
    expect(() => validateName("my-thing")).not.toThrow();
  });

  it("accepts single-word lowercase", () => {
    expect(() => validateName("thing")).not.toThrow();
  });

  it("accepts digits", () => {
    expect(() => validateName("thing-2")).not.toThrow();
  });

  it("rejects uppercase", () => {
    expect(() => validateName("MyThing")).toThrow(/kebab-case/i);
  });

  it("rejects spaces", () => {
    expect(() => validateName("my thing")).toThrow(/kebab-case/i);
  });

  it("rejects leading hyphen", () => {
    expect(() => validateName("-thing")).toThrow(/kebab-case/i);
  });

  it("rejects trailing hyphen", () => {
    expect(() => validateName("thing-")).toThrow(/kebab-case/i);
  });

  it("rejects names over 64 chars", () => {
    expect(() => validateName("x".repeat(65))).toThrow(/length/i);
  });

  it("rejects empty string", () => {
    expect(() => validateName("")).toThrow();
  });
});

describe("parseInitArgs", () => {
  it("parses a positional argument as targetDir", () => {
    const r = parseInitArgs(["my-thing"]);
    expect(r.targetDir).toBe("my-thing");
  });

  it("ignores --flags when looking for positional", () => {
    const r = parseInitArgs(["--mode=graph", "my-thing"]);
    expect(r.targetDir).toBe("my-thing");
    expect(r.opts.mode).toBe("graph");
  });

  it("parses --mode=plugin (= form)", () => {
    expect(parseInitArgs(["--mode=plugin"]).opts.mode).toBe("plugin");
  });

  it("parses --mode graph (space form)", () => {
    expect(parseInitArgs(["--mode", "graph"]).opts.mode).toBe("graph");
  });

  it("parses --here and --force as booleans", () => {
    const r = parseInitArgs(["--here", "--force"]);
    expect(r.opts.here).toBe(true);
    expect(r.opts.force).toBe(true);
  });

  it("parses --with-publish and --no-publish", () => {
    expect(parseInitArgs(["--with-publish"]).opts.withPublish).toBe(true);
    expect(parseInitArgs(["--no-publish"]).opts.noPublish).toBe(true);
  });

  it("parses --author and --repo", () => {
    const r = parseInitArgs(["--author=Trevor", "--repo=https://x.com/y"]);
    expect(r.opts.author).toBe("Trevor");
    expect(r.opts.repo).toBe("https://x.com/y");
  });

  it("parses --name and --description (back-compat)", () => {
    const r = parseInitArgs(["--name", "x", "--description", "y"]);
    expect(r.opts.name).toBe("x");
    expect(r.opts.description).toBe("y");
  });

  it("returns undefined targetDir when only flags are passed", () => {
    expect(parseInitArgs(["--mode=plugin"]).targetDir).toBeUndefined();
  });
});
