import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { compile } from "../src/compiler/compiler.js";
import { publish, stripPrivateNodes } from "../src/cli-publish.js";
import { RemoteGraphStore } from "../src/storage/remote-graph-store.js";
import { AccessPolicy } from "../src/access/policy.js";
import { createMcpServer } from "../src/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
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

/**
 * A node the public sees only at `exists` must appear in the bundle as
 * `{ path, name }` — no type, depth, parent, or other fields filled in
 * from the raw node.
 */
describe("publish — exists-level nodes", () => {
  const root = createTempDir();
  const out = createTempDir("spandrel-publish-out-");
  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  });

  it("emits only path and name in graph.json and the per-node files", async () => {
    writeIndex(root, { name: "Root", description: "Root" });
    writeIndex(path.join(root, "clients"), { name: "Clients", description: "Clients" });
    writeIndex(
      path.join(root, "clients", "acme"),
      { name: "Acme", description: "Secret client notes", author: "/people/jane" },
      "Body text."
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
        "    access_level: exists",
        "    operations: [read]",
        "",
      ].join("\n")
    );

    await publish(root, { out, static: true });

    const graph = JSON.parse(fs.readFileSync(path.join(out, "graph.json"), "utf-8"));
    const acme = graph.nodes.find((n: { path: string }) => n.path === "/clients/acme");
    expect(acme).toEqual({ path: "/clients/acme", name: "Acme" });
    for (const n of graph.nodes) expect(Object.keys(n).sort()).toEqual(["name", "path"]);

    const sibling = JSON.parse(fs.readFileSync(path.join(out, "clients", "acme", "index.json"), "utf-8"));
    expect(sibling).toEqual({ path: "/clients/acme", name: "Acme" });

    const md = fs.readFileSync(path.join(out, "clients", "acme", "index.md"), "utf-8");
    expect(md).not.toContain("Secret client notes");
    expect(md).not.toContain("Body text");

    const html = fs.readFileSync(path.join(out, "clients", "acme", "index.html"), "utf-8");
    expect(html).not.toContain("Secret client notes");
    expect(html).not.toContain("Body text");
  });

  it("a RemoteGraphStore over that bundle serves the path+name nodes through MCP", async () => {
    // Reuses the bundle written by the previous test.
    const fileFetch = async (url: string) => {
      const rel = decodeURIComponent(new URL(url).pathname).replace(/^\/+/, "");
      const file = path.join(out, rel);
      if (!fs.existsSync(file)) return new Response("not found", { status: 404 });
      return new Response(fs.readFileSync(file, "utf-8"), { status: 200 });
    };
    const store = new RemoteGraphStore({ bundleUrl: "https://bundle.example/", fetch: fileFetch });
    const acme = await store.getNode("/clients/acme");
    expect(acme?.children).toEqual([]);
    expect(acme?.description).toBe("");

    const server = await createMcpServer({ store, policy: new AccessPolicy(null) });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "bundle-test", version: "1.0.0" });
    await Promise.all([client.connect(ct), server.connect(st)]);
    for (const p of ["/", "/clients", "/clients/acme"]) {
      const res = await client.callTool({ name: "context", arguments: { path: p } });
      expect(res.isError).toBeFalsy();
      const ctx = JSON.parse((res.content as Array<{ text: string }>)[0].text);
      expect(ctx.path).toBe(p);
    }
    const res = await client.callTool({ name: "get_node", arguments: { path: "/", depth: 3 } });
    expect(res.isError).toBeFalsy();
  });
});
