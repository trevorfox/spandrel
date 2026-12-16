import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { compile } from "../src/compiler/compiler.js";
import { AccessPolicy } from "../src/access/policy.js";
import type { Actor } from "../src/access/types.js";
import type { GraphStore } from "../src/storage/graph-store.js";
import { buildInstructions, createMcpServer } from "../src/server/mcp.js";
import { shapeNodeAsJson } from "../src/rest/shape.js";
import { handleGraph } from "../src/rest/handlers/graph.js";
import { createTempDir, writeIndex } from "./test-helpers.js";

/**
 * Link-entry shaping on the MCP read tools: neighbour descriptions are not
 * repeated in context/navigate link entries, body-derived `mentions` edges
 * follow the body's access and presence, typed+mention duplicates collapse,
 * incoming lists are capped, and exists-level endpoints never leak a
 * description.
 */

const policy = new AccessPolicy({
  roles: {
    admin: { members: ["admin@example.com"] },
    desc: {},
    clientsContent: {},
    descOther: {},
    secretExists: {},
    contentDeny: {},
    public: { default: true },
  },
  policies: {
    admin: { paths: ["/**"], access_level: "traverse", operations: ["read"] },
    // Description everywhere except /secret; private-flagged nodes hidden.
    desc: {
      paths: ["/", "/clients/**", "/projects/**", "/people/**", "/hub", "/fans/**"],
      deny: { where: { visibility: ["private"] } },
      access_level: "description",
      operations: ["read"],
    },
    // Content on /clients only; description on the rest; exists on /secret.
    clientsContent: { paths: ["/clients/**"], access_level: "content", operations: ["read"] },
    descOther: {
      paths: ["/", "/projects/**", "/people/**"],
      access_level: "description",
      operations: ["read"],
    },
    secretExists: { paths: ["/secret/**"], access_level: "exists", operations: ["read"] },
    // Content everywhere, but private-flagged nodes hidden.
    contentDeny: {
      paths: ["/**"],
      deny: { where: { visibility: ["private"] } },
      access_level: "content",
      operations: ["read"],
    },
    public: { paths: [], access_level: "none", operations: [] },
  },
});

const ADMIN: Actor = { tier: "authenticated", id: "admin@example.com" };
const DESC_ONLY: Actor = { tier: "authenticated", roles: ["desc", "secretExists"] };
const CONTENT_DENY: Actor = { tier: "authenticated", roles: ["contentDeny"] };
const CLIENTS_CONTENT: Actor = {
  tier: "authenticated",
  roles: ["clientsContent", "descOther", "secretExists"],
};

type Entry = Record<string, unknown> & { path: string; linkType?: string };

async function connect(store: GraphStore, actor: Actor): Promise<Client> {
  const server = await createMcpServer({ store, policy, actor });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "links-test", version: "1.0.0" });
  await Promise.all([client.connect(ct), server.connect(st)]);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ type: string; text: string }>)[0].text;
  return JSON.parse(text);
}

describe("MCP — link entry shaping", () => {
  let root: string;
  let store: GraphStore;
  let admin: Client;
  let descOnly: Client;
  let clientsContent: Client;

  beforeAll(async () => {
    root = createTempDir();
    writeIndex(root, { name: "Root", description: "The root" }, "Welcome.");
    writeIndex(path.join(root, "clients"), { name: "Clients", description: "All clients" });
    writeIndex(
      path.join(root, "clients", "acme"),
      {
        name: "Acme Corp",
        description: "Acme long neighbour description",
        author: "/people/jane",
        links: [{ to: "/projects/alpha", type: "project", description: "Main engagement" }],
      },
      "Acme works on [Alpha](/projects/alpha) and [Beta](/projects/beta)."
    );
    // A child of acme the description-only actor cannot see at all.
    writeIndex(path.join(root, "clients", "acme", "notes"), {
      name: "Private notes",
      description: "Internal notes",
      visibility: "private",
      links: [{ to: "/nowhere", type: "relates-to" }],
    });
    writeIndex(path.join(root, "projects"), { name: "Projects", description: "All projects" });
    writeIndex(
      path.join(root, "projects", "alpha"),
      {
        name: "Alpha",
        description: "Alpha long neighbour description",
        links: [{ to: "/clients/acme", type: "client", description: "Owning client" }],
      },
      "Alpha is for [Acme](/clients/acme)."
    );
    writeIndex(path.join(root, "projects", "beta"), {
      name: "Beta",
      description: "Beta long neighbour description",
    });
    writeIndex(path.join(root, "people"), { name: "People", description: "All people" });
    writeIndex(
      path.join(root, "people", "jane"),
      { name: "Jane", description: "Jane long neighbour description" },
      "Jane works with [Acme](/clients/acme)."
    );
    writeIndex(path.join(root, "secret"), { name: "Secret", description: "Secret area" });
    writeIndex(
      path.join(root, "secret", "hidden"),
      {
        name: "Hidden",
        description: "TOP SECRET description",
        author: "/people/jane",
        links: [{ to: "/clients/acme", type: "watches", description: "Watch target" }],
      },
      "Also mentions [Acme](/clients/acme)."
    );

    // Hub with 25 incoming: fans f01..f03 mention it in the body only,
    // f04..f25 declare a typed link.
    writeIndex(path.join(root, "hub"), { name: "Hub", description: "Hub node" });
    writeIndex(path.join(root, "fans"), { name: "Fans", description: "Fans" });
    for (let i = 1; i <= 25; i++) {
      const id = `f${String(i).padStart(2, "0")}`;
      if (i <= 3) {
        writeIndex(path.join(root, "fans", id), { name: id, description: `${id} desc` }, "See [Hub](/hub).");
      } else {
        writeIndex(path.join(root, "fans", id), {
          name: id,
          description: `${id} desc`,
          links: [{ to: "/hub", type: "fan_of", description: "Follows the hub" }],
        });
      }
    }

    store = await compile(root);
    // No git in the temp dir — stamp history fields so leaks are observable.
    for (const p of ["/clients/acme", "/secret/hidden"]) {
      const n = (await store.getNode(p))!;
      n.created = "2025-01-01T00:00:00Z";
      n.updated = "2025-06-01T00:00:00Z";
    }
    admin = await connect(store, ADMIN);
    descOnly = await connect(store, DESC_ONLY);
    clientsContent = await connect(store, CLIENTS_CONTENT);
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  // --- context ----------------------------------------------------------

  it("context link entries carry no neighbour description", async () => {
    const ctx = await call(admin, "context", { path: "/clients/acme" });
    const entries: Entry[] = [...ctx.outgoing, ...ctx.incoming];
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) {
      expect(e.description).toBeUndefined();
      expect(e.name).toBeDefined();
      expect(e.direction).toBeDefined();
    }
    const alpha = ctx.outgoing.find((e: Entry) => e.path === "/projects/alpha");
    expect(alpha).toEqual({
      path: "/projects/alpha",
      name: "Alpha",
      linkType: "project",
      linkDescription: "Main engagement",
      direction: "outgoing",
    });
    // Children keep their descriptions.
    const root = await call(admin, "context", { path: "/" });
    expect(root.children.find((c: Entry) => c.path === "/clients").description).toBe("All clients");
  });

  it("context never lists outgoing mentions (the body is in the response)", async () => {
    const ctx = await call(admin, "context", { path: "/clients/acme" });
    expect(ctx.outgoing.some((e: Entry) => e.linkType === "mentions")).toBe(false);
    expect(ctx.outgoing.map((e: Entry) => e.path)).toEqual(["/projects/alpha"]);
  });

  it("context keeps incoming mentions and dedupes typed+mention pairs", async () => {
    const ctx = await call(admin, "context", { path: "/clients/acme" });
    const fromAlpha = ctx.incoming.filter((e: Entry) => e.path === "/projects/alpha");
    expect(fromAlpha).toHaveLength(1);
    expect(fromAlpha[0].linkType).toBe("client");
    const fromSecret = ctx.incoming.filter((e: Entry) => e.path === "/secret/hidden");
    expect(fromSecret).toHaveLength(1);
    expect(fromSecret[0].linkType).toBe("watches");
    const fromJane = ctx.incoming.filter((e: Entry) => e.path === "/people/jane");
    expect(fromJane).toHaveLength(1);
    expect(fromJane[0].linkType).toBe("mentions");
  });

  it("context hides incoming mentions whose source the actor cannot read at content", async () => {
    const ctx = await call(clientsContent, "context", { path: "/clients/acme" });
    // jane is description-only for this actor → her body mention is hidden.
    expect(ctx.incoming.some((e: Entry) => e.path === "/people/jane")).toBe(false);
    // typed links still show.
    expect(ctx.incoming.some((e: Entry) => e.path === "/projects/alpha" && e.linkType === "client")).toBe(true);
    expect(ctx.incoming.some((e: Entry) => e.path === "/secret/hidden" && e.linkType === "watches")).toBe(true);
    expect(ctx.incoming.some((e: Entry) => e.linkType === "mentions")).toBe(false);
  });

  it("context caps incoming at 20, typed before mentions, stable by path, with a total", async () => {
    const ctx = await call(admin, "context", { path: "/hub" });
    expect(ctx.incoming).toHaveLength(20);
    expect(ctx.incomingTotal).toBe(25);
    const paths = ctx.incoming.map((e: Entry) => e.path);
    const expected = Array.from({ length: 20 }, (_, i) => `/fans/f${String(i + 4).padStart(2, "0")}`);
    expect(paths).toEqual(expected);
    expect(ctx.incoming.every((e: Entry) => e.linkType === "fan_of")).toBe(true);
  });

  it("context reports incomingTotal even when not truncated, without omission fields", async () => {
    const ctx = await call(admin, "context", { path: "/clients/acme" });
    expect(ctx.incomingTotal).toBe(ctx.incoming.length);
    expect("incomingOmitted" in ctx).toBe(false);
    expect("incomingMore" in ctx).toBe(false);
  });

  it("context marks a cut incoming list with incomingOmitted and incomingMore", async () => {
    const ctx = await call(admin, "context", { path: "/hub" });
    expect(ctx.incomingOmitted).toBe(5);
    expect(ctx.incomingMore).toBe("get_references('/hub', 'incoming')");
  });

  it("incoming omission counts are taken after access filtering", async () => {
    // descOnly cannot read the fans' bodies, so the 3 incoming mentions are
    // hidden: 22 visible typed links, 20 shown, 2 omitted.
    const ctx = await call(descOnly, "context", { path: "/hub" });
    expect(ctx.incomingTotal).toBe(22);
    expect(ctx.incoming).toHaveLength(20);
    expect(ctx.incomingOmitted).toBe(2);
    const node = await call(descOnly, "get_node", { path: "/hub" });
    expect(node.referencedByTotal).toBe(22);
    expect(node.referencedByOmitted).toBe(2);
  });

  // --- get_node ---------------------------------------------------------

  it("get_node lists outgoing mentions when content is not included and actor ≥ content", async () => {
    const node = await call(admin, "get_node", { path: "/clients/acme" });
    const beta = node.links.filter((l: { to: string }) => l.to === "/projects/beta");
    expect(beta).toHaveLength(1);
    expect(beta[0].type).toBe("mentions");
    // Alpha has both typed and mention — only the typed link is listed.
    const alpha = node.links.filter((l: { to: string }) => l.to === "/projects/alpha");
    expect(alpha).toHaveLength(1);
    expect(alpha[0].type).toBe("project");
  });

  it("get_node omits outgoing mentions when the body is included", async () => {
    const node = await call(admin, "get_node", { path: "/clients/acme", includeContent: true });
    expect(node.content).toContain("Beta");
    expect(node.links.some((l: { type: string }) => l.type === "mentions")).toBe(false);
    expect(node.links.map((l: { to: string }) => l.to)).toEqual(["/projects/alpha"]);
  });

  it("get_node omits outgoing mentions below content access", async () => {
    const node = await call(descOnly, "get_node", { path: "/clients/acme" });
    expect(node.links.some((l: { type: string }) => l.type === "mentions")).toBe(false);
    expect(node.links.map((l: { to: string }) => l.to)).toEqual(["/projects/alpha"]);
  });

  it("get_node lists outgoing mentions for a content-level actor", async () => {
    const node = await call(clientsContent, "get_node", { path: "/clients/acme" });
    expect(node.links.some((l: { to: string; type: string }) => l.to === "/projects/beta" && l.type === "mentions")).toBe(true);
  });

  it("get_node hides incoming mentions below content on the source", async () => {
    const node = await call(clientsContent, "get_node", { path: "/clients/acme" });
    const from = node.referencedBy.map((l: { to: string }) => l.to);
    expect(from).not.toContain("/people/jane");
    expect(from).toContain("/projects/alpha");
    expect(node.referencedBy.some((l: { type: string }) => l.type === "mentions")).toBe(false);
  });

  it("get_node caps referencedBy at 20 with a total", async () => {
    const node = await call(admin, "get_node", { path: "/hub" });
    expect(node.referencedBy).toHaveLength(20);
    expect(node.referencedByTotal).toBe(25);
    expect(node.referencedBy[0].to).toBe("/fans/f04");
    expect(node.referencedByOmitted).toBe(5);
    expect(node.referencedByMore).toBe("get_references('/hub', 'incoming')");
  });

  it("get_node omits referencedByOmitted/More when nothing was cut", async () => {
    const node = await call(admin, "get_node", { path: "/clients/acme" });
    expect(node.referencedByTotal).toBe(node.referencedBy.length);
    expect("referencedByOmitted" in node).toBe(false);
    expect("referencedByMore" in node).toBe(false);
  });

  // --- get_references ---------------------------------------------------

  it("get_references keeps full neighbour descriptions for readable endpoints", async () => {
    const refs = await call(admin, "get_references", { path: "/clients/acme", direction: "outgoing" });
    const alpha = refs.find((r: Entry) => r.path === "/projects/alpha" && r.linkType === "project");
    expect(alpha.description).toBe("Alpha long neighbour description");
  });

  it("get_references is uncapped", async () => {
    const refs = await call(admin, "get_references", { path: "/hub", direction: "incoming" });
    expect(refs).toHaveLength(25);
  });

  it("get_references strips the description of an exists-level endpoint", async () => {
    const refs = await call(descOnly, "get_references", { path: "/clients/acme", direction: "incoming" });
    const hidden = refs.find((r: Entry) => r.path === "/secret/hidden");
    expect(hidden).toBeDefined();
    expect(hidden.name).toBe("Hidden");
    expect(hidden.description).toBeUndefined();
    expect(JSON.stringify(refs)).not.toContain("TOP SECRET");
  });

  it("get_references hides mentions below content access (both directions)", async () => {
    const out = await call(descOnly, "get_references", { path: "/clients/acme", direction: "outgoing" });
    expect(out.some((r: Entry) => r.linkType === "mentions")).toBe(false);
    const inc = await call(descOnly, "get_references", { path: "/clients/acme", direction: "incoming" });
    expect(inc.some((r: Entry) => r.linkType === "mentions")).toBe(false);

    const adminOut = await call(admin, "get_references", { path: "/clients/acme", direction: "outgoing" });
    expect(adminOut.some((r: Entry) => r.path === "/projects/beta" && r.linkType === "mentions")).toBe(true);
    const adminIn = await call(admin, "get_references", { path: "/clients/acme", direction: "incoming" });
    expect(adminIn.some((r: Entry) => r.path === "/people/jane" && r.linkType === "mentions")).toBe(true);
  });

  // --- navigate ---------------------------------------------------------

  it("navigate drops neighbour descriptions on linked nodes but keeps them on children", async () => {
    const nav = await call(admin, "navigate", { path: "/clients/acme" });
    const linked = nav.neighbors.filter((n: { relation: string }) => n.relation !== "child");
    expect(linked.length).toBeGreaterThan(0);
    for (const n of linked) expect(n.description).toBeUndefined();

    const rootNav = await call(admin, "navigate", { path: "/" });
    const clients = rootNav.neighbors.find((n: Entry) => n.path === "/clients");
    expect(clients.description).toBe("All clients");
  });

  it("navigate hides mentions below content access", async () => {
    const nav = await call(descOnly, "navigate", { path: "/clients/acme" });
    expect(nav.neighbors.some((n: Entry) => n.linkType === "mentions")).toBe(false);
    // Typed incoming from /projects/alpha must survive even though the
    // outgoing mention to the same node was filtered.
    expect(nav.neighbors.some((n: Entry) => n.path === "/projects/alpha")).toBe(true);
  });

  // --- exists / description level node fields ----------------------------

  const HISTORY = ["created", "updated", "author"];
  const STRUCTURE = ["nodeType", "depth", "parent", "description", "content"];

  it("context at exists reveals path and name only (no history or structure)", async () => {
    const ctx = await call(descOnly, "context", { path: "/secret/hidden" });
    expect(ctx.path).toBe("/secret/hidden");
    expect(ctx.name).toBe("Hidden");
    for (const k of [...HISTORY, ...STRUCTURE]) expect(ctx[k]).toBeUndefined();
    expect(Object.keys(ctx).sort()).toEqual(["name", "path"]);
  });

  it("get_node at exists reveals path and name only (no history or structure)", async () => {
    const node = await call(descOnly, "get_node", { path: "/secret/hidden" });
    expect(node.name).toBe("Hidden");
    for (const k of [...HISTORY, ...STRUCTURE]) expect(node[k]).toBeUndefined();
    expect(Object.keys(node).sort()).toEqual(["name", "path"]);
  });

  it("created/updated/author need content access (context and get_node)", async () => {
    const ctx = await call(descOnly, "context", { path: "/clients/acme" });
    expect(ctx.nodeType).toBeDefined();
    for (const k of HISTORY) expect(ctx[k]).toBeUndefined();
    const node = await call(descOnly, "get_node", { path: "/clients/acme" });
    expect(node.nodeType).toBeDefined();
    for (const k of HISTORY) expect(node[k]).toBeUndefined();

    const full = await call(clientsContent, "context", { path: "/clients/acme" });
    expect(full.created).toBe("2025-01-01T00:00:00Z");
    expect(full.author).toBe("/people/jane");
    const fullNode = await call(clientsContent, "get_node", { path: "/clients/acme" });
    expect(fullNode.updated).toBe("2025-06-01T00:00:00Z");
    expect(fullNode.author).toBe("/people/jane");
  });

  it("exists-level children and navigate neighbours carry path and name only", async () => {
    const ctx = await call(descOnly, "context", { path: "/" });
    const secret = ctx.children.find((c: Entry) => c.path === "/secret");
    expect(secret).toEqual({ path: "/secret", name: "Secret" });
    const nav = await call(descOnly, "navigate", { path: "/" });
    const secretNav = nav.neighbors.find((n: Entry) => n.path === "/secret");
    expect(secretNav).toEqual({ path: "/secret", name: "Secret", relation: "child" });
  });

  // --- navigate keyword matching ----------------------------------------

  it("navigate keyword does not match descriptions of neighbours below description access", async () => {
    // /secret is exists-only for descOnly; "area" appears only in its description.
    const nav = await call(descOnly, "navigate", { path: "/", keyword: "area" });
    expect(nav.neighbors.some((n: Entry) => n.path === "/secret")).toBe(false);
    // Name still matches.
    const byName = await call(descOnly, "navigate", { path: "/", keyword: "secret" });
    expect(byName.neighbors.some((n: Entry) => n.path === "/secret")).toBe(true);
    // Full access still matches on description.
    const full = await call(admin, "navigate", { path: "/", keyword: "area" });
    expect(full.neighbors.some((n: Entry) => n.path === "/secret")).toBe(true);
  });

  // --- custom policy edge rules ---------------------------------------------

  it("MCP link lists defer to the policy's shapeEdge (custom stricter rule)", async () => {
    class NoClientEdges extends AccessPolicy {
      override shapeEdge(...args: Parameters<AccessPolicy["shapeEdge"]>) {
        if (args[0].linkType === "client") return null;
        return super.shapeEdge(...args);
      }
    }
    const strict = new NoClientEdges({
      roles: { admin: { default: true } },
      policies: { admin: { paths: ["/**"], access_level: "traverse", operations: ["read"] } },
    });
    const server = await createMcpServer({ store, policy: strict });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: "strict", version: "1.0.0" });
    await Promise.all([c.connect(ct), server.connect(st)]);

    const ctx = await call(c, "context", { path: "/clients/acme" });
    expect(ctx.incoming.some((e: Entry) => e.linkType === "client")).toBe(false);
    const node = await call(c, "get_node", { path: "/clients/acme" });
    expect(node.referencedBy.some((l: { type: string }) => l.type === "client")).toBe(false);
    const refs = await call(c, "get_references", { path: "/clients/acme", direction: "incoming" });
    expect(refs.some((r: Entry) => r.linkType === "client")).toBe(false);
    const nav = await call(c, "navigate", { path: "/clients/acme", edgeType: "client" });
    expect(nav.neighbors).toEqual([]);
  });

  // --- deny rules on validate / get_history ---------------------------------

  it("get_history and validate apply metadata deny rules", async () => {
    const server = await createMcpServer({
      store,
      policy,
      actor: CONTENT_DENY,
      rootDir: root,
      getHistory: async () => [{ hash: "abc", date: "2025-01-01", message: "edit", author: "x" }] as never,
    });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: "deny", version: "1.0.0" });
    await Promise.all([c.connect(ct), server.connect(st)]);

    expect(await call(c, "get_history", { path: "/clients/acme/notes" })).toEqual([]);
    expect((await call(c, "get_history", { path: "/clients/acme" })).length).toBe(1);

    const all = await call(admin, "validate", {});
    expect(all.some((w: { path: string }) => w.path === "/clients/acme/notes")).toBe(true);
    const denied = await call(c, "validate", {});
    expect(denied.some((w: { path: string }) => w.path === "/clients/acme/notes")).toBe(false);
    expect(await call(c, "validate", { path: "/clients/acme/notes" })).toEqual([]);
  });

  // --- instructions -----------------------------------------------------

  it("instructions describe search as matching link metadata too", async () => {
    const instructions = await buildInstructions(store);
    expect(instructions).not.toContain("Search matches node text only, not edges");
  });

  // --- REST: link-entry presentation unchanged; access fixes apply -------

  it("REST node JSON still carries mentions and neighbour descriptions", async () => {
    const json = await shapeNodeAsJson(store, policy, ADMIN, "/clients/acme");
    expect(json).not.toBeNull();
    const outgoing = json!.outgoing!;
    expect(outgoing.map((r) => [r.path, r.linkType])).toEqual([
      ["/projects/alpha", "project"],
      ["/projects/alpha", "mentions"],
      ["/projects/beta", "mentions"],
    ]);
    expect(outgoing[0].description).toBe("Alpha long neighbour description");
    expect(json!.incoming!.length).toBe(5);

    const restricted = await shapeNodeAsJson(store, policy, DESC_ONLY, "/clients/acme");
    const hidden = restricted!.incoming!.filter((r) => r.path === "/secret/hidden");
    // The typed link survives without a description; the body mention from
    // an exists-level source is hidden.
    expect(hidden).toHaveLength(1);
    expect(hidden[0].linkType).toBe("watches");
    expect(hidden[0].description).toBeUndefined();
    expect(hidden[0].name).toBe("Hidden");
  });

  // --- REST mentions follow the body ------------------------------------

  it("REST hides outgoing mentions below content on the node", async () => {
    const json = await shapeNodeAsJson(store, policy, DESC_ONLY, "/clients/acme");
    expect(json!.outgoing!.some((r) => r.linkType === "mentions")).toBe(false);
    expect(json!.outgoing!.map((r) => r.path)).toEqual(["/projects/alpha"]);
    const content = await shapeNodeAsJson(store, policy, CLIENTS_CONTENT, "/clients/acme");
    expect(content!.outgoing!.some((r) => r.path === "/projects/beta" && r.linkType === "mentions")).toBe(true);
  });

  it("REST hides incoming mentions below content on the source", async () => {
    const json = await shapeNodeAsJson(store, policy, CLIENTS_CONTENT, "/clients/acme");
    const incoming = json!.incoming!;
    expect(incoming.some((r) => r.path === "/people/jane")).toBe(false);
    expect(incoming.some((r) => r.linkType === "mentions")).toBe(false);
    expect(incoming.some((r) => r.path === "/projects/alpha" && r.linkType === "client")).toBe(true);
  });

  // --- grandchild path lists ----------------------------------------------

  it("MCP child summaries list only grandchildren the actor can see", async () => {
    const ctx = await call(descOnly, "context", { path: "/clients" });
    const acme = ctx.children.find((c: Entry) => c.path === "/clients/acme");
    expect(acme.children).toEqual([]);
    const adminCtx = await call(admin, "context", { path: "/clients" });
    expect(adminCtx.children.find((c: Entry) => c.path === "/clients/acme").children).toEqual([
      "/clients/acme/notes",
    ]);

    const node = await call(descOnly, "get_node", { path: "/clients" });
    expect(node.children.find((c: Entry) => c.path === "/clients/acme").children).toEqual([]);
    const deep = await call(descOnly, "get_node", { path: "/", depth: 3 });
    expect(JSON.stringify(deep)).not.toContain("/clients/acme/notes");
  });

  it("MCP get_graph hides invisible grandchildren, exists-level detail, and hidden mentions", async () => {
    const g = await call(descOnly, "get_graph", { path: "/" });
    expect(JSON.stringify(g)).not.toContain("/clients/acme/notes");
    const secret = g.nodes.find((n: Entry) => n.path === "/secret");
    expect(secret).toEqual({ path: "/secret", name: "Secret" });
    expect(JSON.stringify(g)).not.toContain("TOP SECRET");
    expect(
      g.edges.some((e: Entry & { from: string }) => e.from === "/clients/acme" && e.linkType === "mentions")
    ).toBe(false);
  });

  it("REST /graph hides invisible grandchildren, exists-level detail, and hidden mentions", async () => {
    const url = new URL("http://localhost/graph?root=/");
    const res = await handleGraph(new Request(url), { pathname: url.pathname, searchParams: url.searchParams }, {
      store,
      policy,
      actor: DESC_ONLY,
    });
    const g = await res.json();
    expect(JSON.stringify(g)).not.toContain("/clients/acme/notes");
    expect(JSON.stringify(g)).not.toContain("TOP SECRET");
    const secret = g.nodes.find((n: Entry) => n.path === "/secret");
    expect(secret.description).toBeUndefined();
    expect(
      g.edges.some((e: Entry & { from: string }) => e.from === "/clients/acme" && e.linkType === "mentions")
    ).toBe(false);
  });
});
