/**
 * The fields on a warning name pages its message does not, so they follow the
 * same rule as links: a reader learns of the other page only if a link to it
 * would be shown.
 */
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AccessPolicy } from "../src/access/policy.js";
import type { AccessConfig } from "../src/access/types.js";
import { shapeWarnings } from "../src/access/warnings.js";
import { stripPrivateNodes } from "../src/cli-publish.js";
import { runAuditPass } from "../src/compiler/audit-pass.js";
import { compile } from "../src/compiler/compiler.js";
import { createRestRouter } from "../src/rest/router.js";
import { createMcpServer } from "../src/server/mcp.js";
import { page, withGraph } from "./finding-fixtures.js";

const CONFIG = `roles:
  public: { default: true }
policies:
  public: { paths: ['/', '/open/**'], access_level: content, operations: [read, write] }
`;
const ACCESS: AccessConfig = {
  roles: { public: { default: true } },
  policies: { public: { paths: ["/", "/open/**"], access_level: "content", operations: ["read", "write"] } },
};
const link = (to: string) => `  - to: ${to}\n    type: uses\n    description: uses`;
const HARBOR = `name: Harbor\ndescription: The harbor shop\nlinks:\n${link("/hidden/ledger")}\n${link("/open/mill")}`;
const FILES = {
  "_access/config.yaml": CONFIG,
  "index.md": page("name: Bakery\ndescription: A bakery with two shops"),
  "open/index.md": page("name: Open\ndescription: What visitors may read", "harbor mill"),
  "open/harbor.md": page(HARBOR),
  "open/mill.md": page("name: Mill\ndescription: Where the flour comes from"),
  "hidden/index.md": page("name: Hidden\ndescription: For staff only", "ledger"),
  "hidden/ledger.md": page("name: Ledger\ndescription: What every customer owes"),
};
const actor = { tier: "anonymous" } as const;

async function graph<T>(use: (store: Awaited<ReturnType<typeof compile>>, dir: string) => Promise<T>) {
  return withGraph(FILES, async (dir) => {
    const store = await compile(dir);
    await runAuditPass(store, "2026-06-01T00:00:00Z", dir);
    return use(store, dir);
  });
}
/** The repeated descriptions on /open/harbor: their messages do not say which link. */
const repeated = (warnings: { path: string; subkind?: string; relatedPath?: string; linkType?: string }[]) =>
  warnings.filter((w) => w.path === "/open/harbor" && w.subkind === "tautologous").map((w) => [w.relatedPath, w.linkType]);
const SHOWN = [[undefined, undefined], ["/open/mill", "uses"]];

describe("the other page of a warning", () => {
  it("is there for whoever may see everything", async () => {
    await graph(async (store) => {
      const all = await store.getWarnings();
      expect(repeated(all)).toEqual([["/hidden/ledger", "uses"], ["/open/mill", "uses"]]);
      expect(await shapeWarnings({ store, policy: new AccessPolicy(null), actor }, all)).toEqual(all);
    });
  });

  it("is left out of a published bundle when it is hidden", async () => {
    await graph(async (store, dir) => {
      expect(repeated(await (await stripPrivateNodes(store, dir)).getWarnings())).toEqual(SHOWN);
      // The author's own store keeps it.
      expect(repeated(await store.getWarnings())[0][0]).toBe("/hidden/ledger");
    });
  });

  it("is left out of the MCP validate tool when it is hidden", async () => {
    await graph(async (store) => {
      const server = await createMcpServer({ store, policy: new AccessPolicy(ACCESS) });
      const [ct, st] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test", version: "1.0.0" });
      await Promise.all([server.connect(st), client.connect(ct)]);
      for (const args of [{}, { path: "/open" }]) {
        const result = await client.callTool({ name: "validate", arguments: args });
        expect(repeated(JSON.parse((result.content as { text: string }[])[0].text))).toEqual(SHOWN);
      }
      await client.close();
    });
  });

  it("is left out of a REST write response when it is hidden", async () => {
    await graph(async (store, dir) => {
      const warnings = [{ path: "/open/harbor", type: "broken_link" as const, relatedPath: "/hidden/ledger", linkType: "uses", message: "x" }];
      store.getWarnings = async () => warnings;
      const router = createRestRouter({ store, policy: new AccessPolicy(ACCESS), rootDir: dir });
      const res = await router(new Request("http://localhost/node/open/harbor", {
        method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ description: "The shop by the harbor" }),
      }));
      const body = (await res!.json()) as { success: boolean; warnings: unknown[] };
      expect(body.success).toBe(true);
      expect(body.warnings).toEqual([{ path: "/open/harbor", type: "broken_link", message: "x" }]);
    });
  });

  it("is left out when only the page's body mentions it and the reader cannot read the body", async () => {
    const policy = new AccessPolicy({
      ...ACCESS, policies: { public: { ...ACCESS.policies.public, access_level: "description" } },
    });
    await graph(async (store) => {
      const w = { path: "/open/harbor", type: "weak_edge_description" as const, relatedPath: "/open/mill", message: "x" };
      const [mention, declared] = await shapeWarnings({ store, policy, actor }, [{ ...w, linkType: "mentions" }, { ...w, linkType: "uses" }]);
      expect(mention).toEqual({ path: w.path, type: w.type, message: "x" });
      expect(declared.relatedPath).toBe("/open/mill");
    });
  });
});
