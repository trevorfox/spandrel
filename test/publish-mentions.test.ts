import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { compile } from "../src/compiler/compiler.js";
import { stripPrivateNodes } from "../src/cli-publish.js";
import { createTempDir, writeIndex } from "./test-helpers.js";

/**
 * `spandrel publish` filters the graph through the access policy for the
 * anonymous actor. Body-derived `mentions` edges follow the body: they are
 * published only when the public actor can read the source at `content`.
 */
describe("publish — body-derived mentions", () => {
  const root = createTempDir();
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it("drops mentions from description-only sources and keeps declared links", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "guide"), { name: "Guide", description: "Readable guide" }, "See [Acme](/clients/acme).");
    writeIndex(path.join(root, "clients"), { name: "Clients", description: "Clients" });
    writeIndex(
      path.join(root, "clients", "acme"),
      {
        name: "Acme",
        description: "Client",
        links: [{ to: "/guide", type: "documented-in", description: "Onboarding guide" }],
      },
      "Acme reads [Guide](/guide)."
    );
    fs.mkdirSync(path.join(root, "_access"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "_access", "config.yaml"),
      [
        "roles:",
        "  public:",
        "    default: true",
        "policies:",
        "  public:",
        "    paths: [\"/**\"]",
        "    access_level: description",
        "    operations: [read]",
        "",
      ].join("\n")
    );

    const store = await compile(root);
    const published = await stripPrivateNodes(store, root);
    const links = await published.getEdges({ type: "link" });
    expect(links.some((e) => e.linkType === "mentions")).toBe(false);
    expect(links.some((e) => e.from === "/clients/acme" && e.linkType === "documented-in")).toBe(true);
  });
});
