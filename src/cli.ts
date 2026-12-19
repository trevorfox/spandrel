#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { compile, addGitMetadata, getHistory } from "./compiler/compiler.js";
import { runAuditPass } from "./compiler/audit-pass.js";
import { buildManifest } from "./compiler/manifest.js";
import { createMcpServer } from "./server/mcp.js";
import { parseMcpArgs, resolveMcpDecisionProvider } from "./cli-mcp.js";
import { watchTree } from "./compiler/watcher.js";
import { ACCESS_CONFIG_FILE, requireAccessConfig, unusedRules } from "./access/config.js";
import { AccessPolicy } from "./access/policy.js";
import type { AccessConfig, Actor } from "./access/types.js";
import type { SpandrelNode } from "./compiler/types.js";
import { createRestRouter } from "./rest/router.js";
import { createNodeAdapter } from "./rest/node-adapter.js";
import {
  scaffoldInit,
  scaffoldPlugin,
  parseInitArgs,
  validateName,
  compileCheck,
  type InitMode,
  type InitOptions,
  type InitResult,
} from "./cli-init.js";
import { publish, parsePublishArgs, resolveBundleDir } from "./cli-publish.js";
import { runMv, parseMvArgs } from "./cli-mv.js";
import { runRm, parseRmArgs } from "./cli-rm.js";
import { cliAudit } from "./cli-audit.js";
import { renderByLevel } from "./cli-findings.js";
import { cliEmbed } from "./cli-embed.js";
import { validatePlugin, type Issue } from "./cli-validate-plugin.js";
import { emitGraph } from "./compiler/emit-graph.js";
import { renderNodeAsMarkdown } from "./web/render-node.js";
import { extensionToNodePath, isSpaFallbackPath, nodeNotFoundResponse } from "./cli-routing.js";
import { parseDevArgs, listenDevServer } from "./cli-dev.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

const args = process.argv.slice(2);
const command = args[0];

if (command === "--version" || command === "-v" || command === "version") {
  console.log(readPackageVersion());
  process.exit(0);
} else if (command === "dev") {
  let devArgs: ReturnType<typeof parseDevArgs>;
  try {
    devArgs = parseDevArgs(args);
  } catch (err) {
    console.error(`[spandrel] ${(err as Error).message}`);
    process.exit(1);
  }
  dev(devArgs.rootDir, devArgs.host).catch((err: unknown) => {
    console.error(`[spandrel] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
} else if (command === "mcp") {
  mcp(args.slice(1));
} else if (command === "compile") {
  compileOnly(args.slice(1));
} else if (command === "init") {
  init(args.slice(1));
} else if (command === "init-mcp") {
  initMcp(parsePositional(args));
} else if (command === "publish") {
  publishCmd(args.slice(1)).catch((err: unknown) => {
    console.error(`[spandrel] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
} else if (command === "mv") {
  mvCmd(args.slice(1));
} else if (command === "rm") {
  rmCmd(args.slice(1));
} else if (command === "audit") {
  cliAudit(args.slice(1));
} else if (command === "embed") {
  cliEmbed(args.slice(1));
} else if (command === "validate-plugin") {
  validatePluginCmd(args.slice(1));
} else {
  console.log(`spandrel ${readPackageVersion()}

Usage: spandrel <command> [root-dir]

Commands:
  init      Create a new knowledge repo
  init-mcp  Output MCP config JSON for your editor
  compile   Compile and validate the graph
  dev       Start REST + viewer + file watcher (HTTP at 127.0.0.1:4000); MCP runs separately via stdio
  mcp       Start the MCP server (stdio) — connect agents via 'spandrel init-mcp' config
  publish   Emit a static bundle (graph.json + SPA) to --out
  mv        Rename a node and cascade frontmatter rewrites
  rm        Delete a node; use --cascade to strip dead links from referrers
  audit     Query and filter audit findings produced during compile
  embed     Populate the per-graph embedding store (Phase E1)
  validate-plugin  Validate a Claude Code plugin scaffold (manifests + skills + hooks)

Flags:
  --version, -v       Print the installed version and exit
  --host <addr>       (dev) Listen address (default 127.0.0.1). Non-loopback exposes the ungated raw routes
  --manifest [path]   (compile) Write a JSON build manifest. Path defaults to spandrel-manifest.json
  --kinds <list>      (audit) Filter to specific audit types (comma-separated)
  --format human|json (audit) Output format (default human)
  --node <path>       (audit) Limit to a single node's findings
  --severity <level>  (audit) all | advisory | warning (default all)
  --priority          (audit) Print findings as a ranked queue
  --semantic          (audit) Run the missing-link detector (requires \`spandrel embed\` first)
  --judge             (audit) Run the Jev graph judges (needs TYPESAFE_API_KEY; one request per edge/node/pair)
  --judge-plan        (audit) Print how many Jev requests --judge would send, then stop
  --judge-scope <l>   (audit) Judges to run: edges,nodes,pairs (default all)
  --judge-concurrency <n> (audit) Max in-flight Jev requests (default 8)
  --judge-max-links <n> (audit) Most missing-link suggestions per page, most relevant first (default 3)
  --provider <name>   (embed) local | openai | ollama (default local — no setup required)
  --model <name>      (embed) Override the embedding model name
  --yes               (embed) Skip the cost-confirmation prompt
  --jev               (mcp) Enable collect_context. Sends graph content to the TypeSafe API; needs TYPESAFE_API_KEY
  --jev-model <name>  (mcp) Override the Jev model name (default jev-latest); requires --jev
`);
  process.exit(1);
}

function readPackageVersion(): string {
  // package.json sits one level up from this file in both source layout
  // (src/cli.ts → ../package.json) and dist layout (dist/cli.js →
  // ../package.json), so a single resolution covers both.
  const pkgPath = fileURLToPath(new URL("../package.json", import.meta.url));
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  return String(pkg.version ?? "unknown");
}

async function publishCmd(argv: string[]) {
  const { rootDir, opts } = parsePublishArgs(argv);
  await publish(path.resolve(rootDir), opts);
}

/**
 * The access config for a command that serves the graph. With one that cannot
 * be used, the command does not start: serving without rules would show every
 * page, and serving nothing would look like an empty graph.
 */
function accessFor(rootDir: string): (pages: SpandrelNode[]) => AccessConfig | null {
  let access: ReturnType<typeof requireAccessConfig>;
  try {
    access = requireAccessConfig(rootDir);
  } catch (err) {
    console.error(`[spandrel] ${(err as Error).message}`);
    process.exit(1);
  }
  return (pages) => {
    const { config, warnings } = access;
    if (config) {
      for (const w of [...warnings, ...unusedRules(config, pages)]) console.error(`[spandrel] ${ACCESS_CONFIG_FILE}: ${w}`);
    }
    return config;
  };
}

async function dev(rootDir: string, host: string) {
  const access = accessFor(rootDir);
  console.log(`[spandrel] Compiling ${rootDir}...`);
  const store = await compile(rootDir);
  await addGitMetadata(store, rootDir);
  // Audit pass runs *after* git metadata so freshness detectors see
  // `updated` timestamps. Non-blocking — findings ride the same warnings
  // pipeline as compile/validate warnings. `rootDir` is passed so the
  // collection-schema validator can discriminate directory-form from
  // leaf-form members for `required_subcollections`.
  await runAuditPass(store, undefined, rootDir);
  const warnings = await store.getWarnings();
  console.log(
    `[spandrel] Compiled: ${store.nodeCount} nodes, ${store.edgeCount} edges, ${warnings.length} warnings`
  );

  if (warnings.length > 0) {
    console.log("[spandrel] Warnings:");
    for (const w of warnings) {
      console.log(`  ${w.type}: ${w.message}`);
    }
  }

  const accessConfig = access(await store.getAllNodes());
  if (accessConfig) {
    console.log(
      `[spandrel] Access config loaded (${Object.keys(accessConfig.roles).length} roles, ${Object.keys(accessConfig.policies).length} policies)`
    );
  }
  const policy = new AccessPolicy(accessConfig);

  const restRouter = createNodeAdapter(createRestRouter({ store, policy, rootDir, getHistory }));

  // SSE channel — one Set for all open long-lived viewer connections. We
  // track these so the graceful-shutdown path can destroy them before
  // server.close(); otherwise Node waits on the open sockets forever and
  // Ctrl-C appears to hang.
  const sseClients = new Set<ServerResponse>();
  const heartbeats = new WeakMap<ServerResponse, NodeJS.Timeout>();

  const broadcastReload = () => {
    for (const res of sseClients) {
      res.write("data: reload\n\n");
    }
  };

  const bundleDir = resolveBundleDir();

  const server = createServer(async (req, res) => {
    const rawUrl = req.url || "/";
    const urlPath = rawUrl.split("?")[0] ?? "/";

    // Route order: explicit data endpoints → SSE → REST → per-node static
    // routes → SPA fallback. REST takes precedence over the per-node `.md`
    // / `.json` routes so policy gating applies before the static fallback.
    if (urlPath === "/graph.json") {
      try {
        const graph = await emitGraph(store);
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        });
        res.end(JSON.stringify(graph));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end(`emit error: ${(err as Error).message}`);
      }
      return;
    }

    if (urlPath === "/events") {
      handleSse(req, res, sseClients, heartbeats);
      return;
    }

    if (await restRouter(req, res)) return;

    // Per-node format routes: `/path.md` and `/path.json` serve a single
    // node as its raw markdown source or its full JSON object. The root
    // node is reachable at `/.md` and `/.json` to avoid colliding with the
    // compiler's `index.md` convention. These routes are also emitted as
    // static siblings by `spandrel publish`, so agents can `curl` either.
    if (urlPath.endsWith(".md") && !urlPath.startsWith("/assets/")) {
      const nodePath = extensionToNodePath(urlPath, ".md");
      if (nodePath !== null) {
        const node = await store.getNode(nodePath);
        if (node) {
          res.writeHead(200, {
            "Content-Type": "text/markdown; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(renderNodeAsMarkdown(node));
          return;
        }
        // Parsed as a node address but no such node — 404 in the requested
        // format rather than falling through to the SPA shell, which served
        // index.html/200 and masked broken links (#54).
        const nf = nodeNotFoundResponse(".md", nodePath);
        res.writeHead(404, { "Content-Type": nf.contentType, "Cache-Control": "no-store" });
        res.end(nf.body);
        return;
      }
    }

    if (urlPath.endsWith(".json") && urlPath !== "/graph.json" && !urlPath.startsWith("/assets/")) {
      const nodePath = extensionToNodePath(urlPath, ".json");
      if (nodePath !== null) {
        const node = await store.getNode(nodePath);
        if (node) {
          // Strip raw frontmatter from the JSON output — its keys (name,
          // description, links) are already promoted to top-level. Showing
          // both duplicates the same data. Round-trip consumers that need
          // raw frontmatter fetch the `.md` sibling route instead.
          const { frontmatter: _frontmatter, ...wireNode } = node;
          res.writeHead(200, {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          });
          res.end(JSON.stringify(wireNode, null, 2));
          return;
        }
        // No such node — 404 in JSON form rather than the SPA shell (#54).
        const nf = nodeNotFoundResponse(".json", nodePath);
        res.writeHead(404, { "Content-Type": nf.contentType, "Cache-Control": "no-store" });
        res.end(nf.body);
        return;
      }
    }

    // Static file from the SPA bundle. Missing files fall back to index.html
    // so hash-routing deep links work — though in practice hash routing
    // means the browser never actually requests those paths.
    await serveStatic(urlPath, bundleDir, res);
  });

  // Loopback by default: the raw routes above are the author's ungated
  // view. `--host` opts in to other interfaces (with a warning).
  const port = parseInt(process.env.PORT || "4000", 10);
  let bound: { host: string };
  try {
    bound = await listenDevServer(server, { port, host });
  } catch (err) {
    console.error(`[spandrel] ${(err as Error).message}`);
    process.exit(1);
  }
  const urlHost = bound.host.includes(":") ? `[${bound.host}]` : bound.host;
  console.log(`[spandrel] Viewer  http://${urlHost}:${port}/`);
  console.log(`[spandrel] REST    http://${urlHost}:${port}/{node,content,search,graph,linkTypes}`);
  console.log(`[spandrel] MCP     stdio — run \`spandrel init-mcp\` for the client config`);

  // Watcher → SSE. chokidar emits rapidly on editor saves (atomic write +
  // rename = 2+ events for one user action), so debounce to one broadcast
  // per burst. 100ms is long enough to coalesce, short enough to feel live.
  let reloadTimer: NodeJS.Timeout | null = null;
  const scheduleReload = () => {
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      broadcastReload();
    }, 100);
  };

  const watcher = watchTree(rootDir, store, () => {
    console.log(
      `[spandrel] Recompiled: ${store.nodeCount} nodes, ${store.edgeCount} edges`
    );
    scheduleReload();
  });

  process.on("SIGINT", () => {
    console.log("\n[spandrel] Shutting down...");
    if (reloadTimer) clearTimeout(reloadTimer);
    for (const res of sseClients) {
      const hb = heartbeats.get(res);
      if (hb) clearInterval(hb);
      res.destroy();
    }
    sseClients.clear();
    watcher.close();
    server.close();
    process.exit(0);
  });
}

function handleSse(
  req: IncomingMessage,
  res: ServerResponse,
  clients: Set<ServerResponse>,
  heartbeats: WeakMap<ServerResponse, NodeJS.Timeout>
): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    // Disable proxy buffering in case the dev server ever sits behind one.
    "X-Accel-Buffering": "no",
  });
  // Flush so EventSource reports `readyState === 1` immediately — otherwise
  // the client can hang in CONNECTING until the first real event arrives.
  res.write(": connected\n\n");

  const heartbeat = setInterval(() => {
    res.write(": heartbeat\n\n");
  }, 15_000);
  heartbeats.set(res, heartbeat);

  clients.add(res);

  const cleanup = () => {
    clearInterval(heartbeat);
    clients.delete(res);
    heartbeats.delete(res);
  };

  req.on("close", cleanup);
  req.on("end", cleanup);
  res.on("close", cleanup);
}


const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
};

const PLACEHOLDER_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Spandrel — viewer bundle not built</title>
</head>
<body>
  <main style="font-family: system-ui, sans-serif; max-width: 42rem; margin: 4rem auto; padding: 0 1.5rem;">
    <h1>SPA bundle not built</h1>
    <p>The Spandrel web viewer has not been built for this install. Run <code>npm run build</code> in the spandrel source tree to produce <code>dist/web/</code>.</p>
    <p>Meanwhile, the live graph is available at <a href="/graph.json"><code>/graph.json</code></a>, the REST surface at <a href="/node/"><code>/node/</code></a>, and MCP via <code>spandrel mcp</code>.</p>
  </main>
</body>
</html>
`;

async function serveStatic(urlPath: string, bundleDir: string, res: ServerResponse): Promise<void> {
  const bundleIndex = path.join(bundleDir, "index.html");
  const hasBundle = fs.existsSync(bundleIndex);

  if (!hasBundle) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(PLACEHOLDER_HTML);
    return;
  }

  // Resolve against the bundle dir, guarding against `..` escapes.
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const resolved = path.resolve(bundleDir, rel);
  if (!resolved.startsWith(path.resolve(bundleDir))) {
    res.writeHead(403, { "Content-Type": "text/plain" });
    res.end("forbidden");
    return;
  }

  let filePath = resolved;
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    if (!isSpaFallbackPath(urlPath)) {
      // Missing asset or an unresolved extensioned route — a genuine 404.
      // Falling back to index.html here masked broken links during browsing
      // by serving the HTML shell with a 200 (#54).
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    // SPA fallback — extensionless deep-link refreshes resolve client-side in
    // the hash-routed viewer, so serve the shell.
    filePath = bundleIndex;
  }

  const ext = path.extname(filePath).toLowerCase();
  const mime = STATIC_MIME[ext] ?? "application/octet-stream";
  try {
    const data = fs.readFileSync(filePath);
    res.writeHead(200, {
      "Content-Type": mime,
      "Cache-Control": "no-store",
    });
    res.end(data);
  } catch (err) {
    res.writeHead(500, { "Content-Type": "text/plain" });
    res.end(`static error: ${(err as Error).message}`);
  }
}


async function mcp(argv: string[]) {
  const { rootDir, jev, jevModel } = parseMcpArgs(argv);
  const access = accessFor(rootDir);
  console.error(`[spandrel] Compiling ${rootDir}...`);
  const store = await compile(rootDir);
  console.error(
    `[spandrel] Compiled: ${store.nodeCount} nodes, ${store.edgeCount} edges`
  );

  await addGitMetadata(store, rootDir);
  // Audit pass runs after git metadata so freshness detectors see
  // `updated` timestamps. Non-blocking. `rootDir` is passed so the
  // collection-schema validator can discriminate directory-form from
  // leaf-form members.
  await runAuditPass(store, undefined, rootDir);
  const accessConfig = access(await store.getAllNodes());
  if (accessConfig) {
    console.error(`[spandrel] Access config loaded (${Object.keys(accessConfig.roles).length} roles)`);
  }
  const policy = new AccessPolicy(accessConfig);

  const identity = process.env.SPANDREL_IDENTITY;
  const actor: Actor = identity
    ? { tier: "authenticated", id: identity }
    : { tier: "anonymous" };

  const decisionProvider = resolveMcpDecisionProvider({ jev, jevModel });

  const mcpServer = await createMcpServer({
    store,
    policy,
    actor,
    rootDir,
    getHistory,
    decisionProvider,
  });
  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);
  console.error("[spandrel] MCP server running on stdio");

  watchTree(rootDir, store, () => {
    console.error(
      `[spandrel] Recompiled: ${store.nodeCount} nodes, ${store.edgeCount} edges`
    );
  });
}

function parsePositional(argv: string[]): string {
  // First positional after the command, skipping --flag value pairs.
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      if (!a.includes("=")) i++; // skip value
      continue;
    }
    return a;
  }
  return process.cwd();
}

async function init(argv: string[]) {
  const { targetDir: posArg, opts } = parseInitArgs(argv);

  const mode: InitMode = opts.mode ?? "plugin";
  const here = opts.here === true;

  // Resolve target directory: --here → cwd, positional → subdir, fallback → cwd.
  let absDir: string;
  if (here) {
    absDir = process.cwd();
  } else if (posArg) {
    absDir = path.resolve(process.cwd(), posArg);
  } else {
    absDir = process.cwd();
  }

  // Refuse non-empty unless --force.
  const exists = fs.existsSync(absDir);
  const isNonEmpty = exists && fs.readdirSync(absDir).length > 0;
  if (isNonEmpty && !opts.force) {
    console.error(
      `Refusing to init into a non-empty directory: ${absDir}\n` +
        `Pass --force to add only missing files (never overwrites), or choose a different target.`,
    );
    process.exit(2);
  }

  // Resolve name + description. Positional (when not --here) doubles as the name.
  let name = opts.name ?? (here ? undefined : posArg);
  let description = opts.description;

  if (!name || !description) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (!name) name = (await rl.question("Name (kebab-case): ")).trim();
      if (!description) description = (await rl.question("Description: ")).trim();
    } finally {
      rl.close();
    }
  }

  if (!name) name = path.basename(absDir) || "my-graph";
  if (!description) description = "A Spandrel knowledge graph.";

  try {
    validateName(name);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(2);
  }

  // Plugin-mode publish prompt (default: no).
  let withPublish = opts.withPublish === true;
  if (mode === "plugin" && opts.withPublish == null && opts.noPublish == null && !opts.force) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const ans = (
        await rl.question(
          "Add GitHub Pages publishing? This will deploy your knowledge graph as a *public website* on every push to `main`. Only enable if your graph contains no private or client-confidential content. [y/N]: ",
        )
      )
        .trim()
        .toLowerCase();
      withPublish = ans === "y" || ans === "yes";
    } finally {
      rl.close();
    }
  }

  // Scaffold.
  let result: InitResult;
  let graphRoot: string;
  if (mode === "plugin") {
    result = scaffoldPlugin(absDir, {
      name,
      description,
      mode,
      withPublish,
      author: opts.author,
      repo: opts.repo,
    });
    graphRoot = path.join(absDir, "knowledge");
  } else {
    const publishWorkflow = opts.noPublish !== true;
    result = scaffoldInit(absDir, {
      name,
      description,
      publishWorkflow,
      seedCollections: ["reference"],
    });
    graphRoot = absDir;
  }

  // Compile-check.
  try {
    await compileCheck(graphRoot);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(3);
  }

  // Post-init message.
  const relDir = path.relative(process.cwd(), absDir) || ".";
  console.log(`\n[spandrel] Created ${mode} at ${absDir}`);
  console.log(`  ${result.filesWritten.length} files written`);
  console.log(`\nNext steps:`);
  console.log(`  cd ${relDir}`);
  if (mode === "plugin") {
    console.log(`  spandrel compile ./knowledge`);
    console.log(`  spandrel dev ./knowledge`);
  } else {
    console.log(`  spandrel compile .`);
    console.log(`  spandrel dev .`);
  }
  if (mode === "plugin") {
    console.log(`\nWhen ready to ship:`);
    console.log(`  Push to GitHub, then recipients install with:`);
    console.log(`    /plugin marketplace add <owner>/${name}`);
    console.log(`    /plugin install ${name}@${name}`);
    console.log(`\nUpdate discipline:`);
    console.log(`  Bump .claude-plugin/plugin.json "version" so recipients see updates.`);
    console.log(`  Suggested semver: 0.1.0 → 0.1.1 (content), 0.2.0 (new skill), 1.0.0 (stable).`);
    console.log(`  Third-party marketplaces have auto-update OFF — recipients may need:`);
    console.log(`    /plugin marketplace update ${name}`);
    console.log(`\nOptional: install the public framework-reference MCP:`);
    console.log(`  claude mcp add --transport http spandrel-docs https://mcp.spandrel.org/mcp`);
  }
}

async function validatePluginCmd(argv: string[]): Promise<void> {
  const positional = argv.find((a) => !a.startsWith("--"));
  const absDir = path.resolve(positional ?? process.cwd());

  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) {
    console.error(`No such directory: ${absDir}`);
    process.exit(2);
  }

  const issues = await validatePlugin(absDir);

  if (issues.length === 0) {
    console.log(`[spandrel] Plugin at ${absDir} is well-formed (no issues found).`);
    process.exit(0);
  }

  // Group by file for readable output.
  const byFile = new Map<string, Issue[]>();
  for (const i of issues) {
    const arr = byFile.get(i.file) ?? [];
    arr.push(i);
    byFile.set(i.file, arr);
  }

  const isTTY = process.stdout.isTTY;
  const red = (s: string) => (isTTY ? `\x1b[31m${s}\x1b[0m` : s);
  const yellow = (s: string) => (isTTY ? `\x1b[33m${s}\x1b[0m` : s);

  for (const [file, fileIssues] of byFile) {
    console.error(`\n${file}:`);
    for (const i of fileIssues) {
      const tag = i.severity === "error" ? red("error") : yellow("warn ");
      console.error(`  ${tag} [${i.rule}] ${i.message}`);
      if (i.fix) console.error(`        fix: ${i.fix}`);
    }
  }

  const errors = issues.filter((i) => i.severity === "error").length;
  const warnings = issues.filter((i) => i.severity === "warning").length;
  console.error(`\n${errors} error(s), ${warnings} warning(s).`);
  process.exit(errors > 0 ? 2 : 0);
}

function initMcp(rootDir: string) {
  const absDir = path.resolve(rootDir);
  const spandrelBin = process.argv[1];

  // Figure out if we're running from tsx (dev) or compiled (dist)
  const isTs = spandrelBin.endsWith(".ts");
  let command: string;
  let args: string[];

  if (isTs) {
    // Dev mode: running via tsx
    command = "npx";
    args = ["tsx", spandrelBin, "mcp", absDir];
  } else {
    // Installed: running compiled JS directly via node or the bin shim
    command = "spandrel";
    args = ["mcp", absDir];
  }

  const config = {
    mcpServers: {
      spandrel: {
        command,
        args,
      },
    },
  };

  console.log(`Add this to your MCP config (claude_desktop_config.json, settings.json, etc.):\n`);
  console.log(JSON.stringify(config, null, 2));
  console.log(`\nOr for Claude Code, run:\n`);
  console.log(`  claude mcp add spandrel -- ${command} ${args.join(" ")}`);
}

async function mvCmd(argv: string[]) {
  let parsed: ReturnType<typeof parseMvArgs>;
  try {
    parsed = parseMvArgs(argv);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(2);
  }
  const { rootDir, from, to, dryRun, yes } = parsed;
  const code = await runMv({ rootDir: path.resolve(rootDir), from, to, dryRun, yes });
  process.exit(code);
}

async function rmCmd(argv: string[]) {
  let parsed: ReturnType<typeof parseRmArgs>;
  try {
    parsed = parseRmArgs(argv);
  } catch (err) {
    console.error((err as Error).message);
    process.exit(2);
  }
  const { rootDir, path: nodePath, cascade, dryRun, yes } = parsed;
  const code = await runRm({ rootDir: path.resolve(rootDir), path: nodePath, cascade, dryRun, yes });
  process.exit(code);
}

async function compileOnly(argv: string[]) {
  const { rootDir, manifestPath } = parseCompileArgs(argv);
  console.log(`Compiling ${rootDir}...`);
  const store = await compile(rootDir);
  // Populate git timestamps and run audit pass before reading warnings —
  // freshness detectors need `updated` timestamps. Both are no-ops on
  // non-git directories.
  await addGitMetadata(store, rootDir);
  await runAuditPass(store, undefined, rootDir);
  const warnings = await store.getWarnings();
  console.log(
    `Compiled: ${store.nodeCount} nodes, ${store.edgeCount} edges, ${warnings.length} warnings`
  );

  if (warnings.length > 0) {
    console.log("\nWarnings:");
    const lines = renderByLevel(warnings, await store.getEdges(), (w) => `  [${w.type}] ${w.path}: ${w.message}`);
    console.log(lines.join("\n"));
  }

  console.log("\nNodes:");
  for (const node of await store.getAllNodes()) {
    const indent = "  ".repeat(node.depth);
    console.log(`${indent}${node.path} (${node.nodeType}) — ${node.name}`);
  }

  if (manifestPath) {
    const manifest = await buildManifest(store, {
      spandrelVersion: readPackageVersion(),
    });
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    console.log(`\nManifest: ${manifestPath}`);
  }
}

function parseCompileArgs(argv: string[]): { rootDir: string; manifestPath: string | null } {
  let rootDir = ".";
  let manifestPath: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--manifest") {
      // Default path used when --manifest is passed without a value, or when
      // the next arg looks like another flag.
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        manifestPath = next;
        i++;
      } else {
        manifestPath = "spandrel-manifest.json";
      }
    } else if (a.startsWith("--manifest=")) {
      manifestPath = a.slice("--manifest=".length);
    } else if (!a.startsWith("--")) {
      rootDir = a;
    }
  }
  return { rootDir, manifestPath };
}
