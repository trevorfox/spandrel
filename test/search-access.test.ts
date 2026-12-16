import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { compile } from "../src/compiler/compiler.js";
import { AccessPolicy } from "../src/access/policy.js";
import type { AccessLevel, Actor } from "../src/access/types.js";
import { createMcpServer, runKeywordSearch } from "../src/server/mcp.js";
import { createRestRouter } from "../src/rest/router.js";
import { createNodeAdapter } from "../src/rest/node-adapter.js";
import type { GraphStore } from "../src/storage/graph-store.js";
import { createTempDir, writeIndex } from "./test-helpers.js";

/**
 * Keyword search must not leak more than the actor's access level permits.
 *
 * - Body text (matches and snippets) needs `content` on the matched node.
 * - Edge matches follow the same rule as context/get_references: the result
 *   node needs `description`, the other endpoint needs `exists`.
 * - Name/description matches need `description` (unchanged).
 *
 * Both wire surfaces (MCP and REST) are exercised against the same fixture.
 */

const READER_ID = "reader@example.test";

/**
 * Table-driven policy: anonymous actors get the per-prefix levels below;
 * the identified reader gets `content` everywhere. Longest prefix wins.
 */
const ANON_LEVELS: Array<[string, AccessLevel]> = [
  ["/secret", "none"],
  ["/stub", "exists"],
  ["/docs", "description"],
  ["/", "description"],
];

class TablePolicy extends AccessPolicy {
  constructor() {
    super(null);
  }
  override resolveLevel(actor: Actor, nodePath: string): AccessLevel {
    if (actor.tier !== "anonymous" && actor.id === READER_ID) return "content";
    for (const [prefix, level] of ANON_LEVELS) {
      if (prefix === "/" || nodePath === prefix || nodePath.startsWith(prefix + "/")) {
        return level;
      }
    }
    return "none";
  }
}

const policy = new TablePolicy();

interface Hit {
  path: string;
  snippet?: string | null;
}

function buildFixture(root: string) {
  writeIndex(root, { name: "Root", description: "The root" }, "Welcome.");
  writeIndex(path.join(root, "docs"), { name: "Docs", description: "Public docs" }, "Overview.");
  // Body-only match.
  writeIndex(
    path.join(root, "docs", "body-only"),
    { name: "Body Only", description: "Nothing interesting here" },
    "The word zephyr BODY-SECRET lives only in this body."
  );
  // Name match whose body also matches (snippet must be withheld below content).
  writeIndex(
    path.join(root, "docs", "named"),
    { name: "Zephyr Guide", description: "Plain description" },
    "More zephyr NAMED-BODY-SECRET text."
  );
  // Description match.
  writeIndex(
    path.join(root, "docs", "described"),
    { name: "Described", description: "All about quasar things" },
    "Unrelated body."
  );
  // Edge sources.
  writeIndex(
    path.join(root, "docs", "linker"),
    {
      name: "Linker",
      description: "Links around",
      links: [
        { to: "/secret/target", type: "relates_to", description: "orbit HIDDEN-ENDPOINT" },
        { to: "/docs/described", type: "relates_to", description: "nebula visible link" },
        { to: "/stub/thing", type: "relates_to", description: "pulsar stub link" },
      ],
    },
    "Linker body."
  );
  writeIndex(path.join(root, "secret"), { name: "Secret", description: "Hidden" }, "zephyr in secret.");
  writeIndex(
    path.join(root, "secret", "target"),
    { name: "Secret Target", description: "Hidden target" },
    "Secret target body."
  );
  writeIndex(path.join(root, "stub"), { name: "Stub", description: "Exists only" }, "Stub body.");
  writeIndex(path.join(root, "stub", "thing"), { name: "Stub Thing", description: "Exists only" }, "Stub thing body.");
}

/** A search function bound to one surface; returns hits for an actor. */
type SearchFn = (query: string, reader: boolean) => Promise<Hit[]>;

async function mcpSearchFor(store: GraphStore, actor: Actor) {
  const server = await createMcpServer({ store, policy, actor });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return async (query: string): Promise<Hit[]> => {
    const result = await client.callTool({ name: "search", arguments: { query } });
    return JSON.parse((result.content as Array<{ text: string }>)[0].text);
  };
}

const READER: Actor = { tier: "identified", id: READER_ID };
const ANON: Actor = { tier: "anonymous" };

let root: string;
let store: GraphStore;
const surfaces: Record<string, SearchFn> = {};
let closeHttp: () => Promise<void>;

beforeAll(async () => {
  root = createTempDir();
  buildFixture(root);
  store = await compile(root);

  const mcpAnon = await mcpSearchFor(store, ANON);
  const mcpReader = await mcpSearchFor(store, READER);
  surfaces.mcp = (q, reader) => (reader ? mcpReader(q) : mcpAnon(q));

  surfaces.runKeywordSearch = (q, reader) =>
    runKeywordSearch(store, policy, reader ? READER : ANON, { query: q });

  const router = createNodeAdapter(createRestRouter({ store, policy, rootDir: root }));
  const server = createServer(async (req, res) => {
    if (await router(req, res)) return;
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  closeHttp = () => new Promise<void>((resolve) => server.close(() => resolve()));
  surfaces.rest = async (q, reader) => {
    const r = await fetch(`${baseUrl}/search?q=${encodeURIComponent(q)}`, {
      headers: reader ? { "X-Identity-Email": READER_ID } : {},
    });
    expect(r.status).toBe(200);
    return (await r.json()).results;
  };
});

afterAll(async () => {
  await closeHttp();
  fs.rmSync(root, { recursive: true, force: true });
});

function paths(hits: Hit[]): string[] {
  return hits.map((h) => h.path).sort();
}

describe.each(["mcp", "rest", "runKeywordSearch"])("search access gating — %s", (surface) => {
  const search = (q: string, reader = false) => surfaces[surface](q, reader);

  it("description-only actor gets no body-only match", async () => {
    const hits = await search("zephyr");
    expect(paths(hits)).not.toContain("/docs/body-only");
    expect(JSON.stringify(hits)).not.toContain("BODY-SECRET");
  });

  it("description-only actor gets name matches without a body snippet", async () => {
    const hits = await search("zephyr");
    const named = hits.find((h) => h.path === "/docs/named");
    expect(named).toBeDefined();
    expect(named!.snippet ?? null).toBeNull();
    expect(JSON.stringify(hits)).not.toContain("NAMED-BODY-SECRET");
  });

  it("nodes below description never appear, even on name/body match", async () => {
    const hits = await search("zephyr");
    expect(paths(hits)).not.toContain("/secret");
  });

  it("description-only actor still gets description matches", async () => {
    const hits = await search("quasar");
    expect(paths(hits)).toEqual(["/docs/described"]);
  });

  it("content actor gets body matches with snippets", async () => {
    const hits = await search("zephyr", true);
    const body = hits.find((h) => h.path === "/docs/body-only");
    expect(body?.snippet).toContain("zephyr BODY-SECRET");
    const named = hits.find((h) => h.path === "/docs/named");
    expect(named).toBeDefined();
    expect(paths(hits)).toContain("/secret");
  });

  it("edge match is dropped when the other endpoint is invisible (none)", async () => {
    const hits = await search("orbit");
    expect(hits).toEqual([]);
    expect(JSON.stringify(hits)).not.toContain("/secret/target");
    expect(JSON.stringify(hits)).not.toContain("HIDDEN-ENDPOINT");
  });

  it("edge match is returned when both endpoints are visible", async () => {
    const hits = await search("nebula");
    expect(paths(hits)).toEqual(["/docs/described", "/docs/linker"]);
    for (const h of hits) expect(h.snippet).toContain("nebula visible link");
  });

  it("edge match follows the context/get_references rule for an exists-level endpoint", async () => {
    // context() and get_references list a link whose far endpoint is at
    // `exists`, so search may too — but the exists-level node itself is not a
    // search result (results need `description`).
    const hits = await search("pulsar");
    expect(paths(hits)).toEqual(["/docs/linker"]);
  });

  it("content actor sees edge matches to any endpoint it can see", async () => {
    const hits = await search("orbit", true);
    expect(paths(hits)).toEqual(["/docs/linker", "/secret/target"]);
  });
});
