import { describe, it, expect } from "vitest";
import {
  extensionToNodePath,
  isSpaFallbackPath,
  nodeNotFoundResponse,
} from "../src/cli-routing.js";

describe("extensionToNodePath", () => {
  describe("root node", () => {
    it("routes /.md to root", () => {
      expect(extensionToNodePath("/.md", ".md")).toBe("/");
    });

    it("routes /.json to root", () => {
      expect(extensionToNodePath("/.json", ".json")).toBe("/");
    });

    it("routes /index.md to root", () => {
      expect(extensionToNodePath("/index.md", ".md")).toBe("/");
    });

    it("routes /index.json to root", () => {
      expect(extensionToNodePath("/index.json", ".json")).toBe("/");
    });
  });

  describe("sibling form (spandrel publish emits these)", () => {
    it("strips .md from a leaf path", () => {
      expect(extensionToNodePath("/clients/acme.md", ".md")).toBe("/clients/acme");
    });

    it("strips .json from a leaf path", () => {
      expect(extensionToNodePath("/clients/acme.json", ".json")).toBe("/clients/acme");
    });
  });

  describe("directory form (SPA node-loader fetches these)", () => {
    // Regression: without /index stripping, deep-link content fetches in
    // dev mode fell through to the SPA fallback and served index.html with
    // a text/markdown MIME. Result: the viewer rendered HTML as a node
    // body, showing only the metadata header.
    it("strips /index.md suffix", () => {
      expect(extensionToNodePath("/onboarding/templates/index.md", ".md")).toBe(
        "/onboarding/templates",
      );
    });

    it("strips /index.json suffix", () => {
      expect(extensionToNodePath("/onboarding/templates/index.json", ".json")).toBe(
        "/onboarding/templates",
      );
    });

    it("handles nested directory form", () => {
      expect(extensionToNodePath("/a/b/c/index.md", ".md")).toBe("/a/b/c");
    });
  });

  describe("rejects non-node requests", () => {
    it("returns null when the extension does not match", () => {
      expect(extensionToNodePath("/foo.md", ".json")).toBeNull();
      expect(extensionToNodePath("/foo.json", ".md")).toBeNull();
    });

    it("returns null for paths not starting with /", () => {
      expect(extensionToNodePath("foo.md", ".md")).toBeNull();
    });
  });
});

describe("isSpaFallbackPath", () => {
  // Regression #54: only extensionless deep-link refreshes should serve the
  // SPA shell. Missing extensioned paths (assets, unresolved .md/.json node
  // routes) must 404 instead of silently serving index.html/200, which
  // masked broken links during browsing.
  it("treats extensionless deep-links as SPA fallbacks", () => {
    expect(isSpaFallbackPath("/")).toBe(true);
    expect(isSpaFallbackPath("/does-not-exist")).toBe(true);
    expect(isSpaFallbackPath("/clients/acme")).toBe(true);
    expect(isSpaFallbackPath("/clients/acme/")).toBe(true);
  });

  it("does not fall back for missing extensioned paths", () => {
    expect(isSpaFallbackPath("/nope.md")).toBe(false);
    expect(isSpaFallbackPath("/nope.json")).toBe(false);
    expect(isSpaFallbackPath("/assets/missing.js")).toBe(false);
    expect(isSpaFallbackPath("/style.css")).toBe(false);
  });
});

describe("nodeNotFoundResponse", () => {
  it("returns a markdown 404 body for .md routes", () => {
    const r = nodeNotFoundResponse(".md", "/clients/ghost");
    expect(r.contentType).toBe("text/markdown; charset=utf-8");
    expect(r.body).toContain("/clients/ghost");
    expect(r.body.toLowerCase()).toContain("not found");
  });

  it("returns a JSON 404 body for .json routes", () => {
    const r = nodeNotFoundResponse(".json", "/clients/ghost");
    expect(r.contentType).toBe("application/json; charset=utf-8");
    expect(JSON.parse(r.body)).toEqual({ error: "not_found", path: "/clients/ghost" });
  });
});
