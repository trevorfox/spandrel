/**
 * Writes the temp MCP-config file passed to `claude -p --mcp-config <path>`.
 *
 * Per spec § "How a task runs internally" / "MCP server lifecycle" — Claude
 * Code spawns its own MCP subprocess from the config we give it (so v1's
 * lifecycle decision is per-task spawn; one Spandrel MCP server per
 * `claude -p` invocation). The config points at `node <dist-cli> mcp <root>`
 * rather than the `spandrel-local` shell function — this keeps the harness
 * portable to CI where shell functions aren't on PATH.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const AGY_MCP_PLUGIN_NAME = "spandrel-bench";
export const AGY_MCP_SERVER_NAME = `${AGY_MCP_PLUGIN_NAME}_spandrel`;

export type TraverserMode = "standard" | "jev";

export interface McpConfigOptions {
  /** Absolute path to the Spandrel graph root. */
  graphRoot: string;
  /**
   * Override the path to `dist/cli.js`. Defaults to the dist/cli.js sibling
   * of this file's compiled location, or to the source tree's dist/ when
   * running under tsx.
   */
  cliPath?: string;
  /**
   * Which traversal mode the spawned MCP server exposes.
   * - `"standard"` (default): no Jev flags, so `collect_context` is absent even
   *   when `TYPESAFE_API_KEY` is in the environment.
   * - `"jev"`: passes `--jev`, the key, and optional `--jev-model`.
   */
  traverser?: TraverserMode;
  /** Optional Jev model override when `traverser === "jev"`. */
  jevModel?: string;
  /** Extra arguments for `spandrel mcp` (e.g. `--jev-model jev-next`). */
  serverArgs?: string[];
}

/**
 * Build the `mcpServers` JSON payload shared by Claude Code (`mcp-config.json`)
 * and Antigravity CLI (`.agents/plugins/spandrel-bench/mcp_config.json`).
 */
function buildMcpConfigPayload(opts: McpConfigOptions): {
  mcpServers: { spandrel: { command: string; args: string[]; env?: Record<string, string> } };
} {
  const cliPath = opts.cliPath ?? defaultCliPath();
  const traverser: TraverserMode = opts.traverser ?? "standard";
  const args = [cliPath, "mcp", opts.graphRoot, ...(opts.serverArgs ?? [])];
  const serverConfig: { command: string; args: string[]; env?: Record<string, string> } = {
    command: "node",
    args,
  };

  if (traverser === "jev") {
    const apiKey = process.env.TYPESAFE_API_KEY;
    if (!apiKey) {
      throw new Error(
        "Fidelity harness: --traverser jev requires TYPESAFE_API_KEY to be set in the environment.",
      );
    }
    args.push("--jev");
    if (opts.jevModel) {
      args.push("--jev-model", opts.jevModel);
    }
    serverConfig.env = { TYPESAFE_API_KEY: apiKey };
  }

  return {
    mcpServers: {
      spandrel: serverConfig,
    },
  };
}

/**
 * Write a Claude-Code-compatible MCP config to a temp file. Returns the
 * absolute path; caller is responsible for cleanup (or pass the result to
 * `withMcpConfig` which does it).
 */
export async function writeMcpConfig(opts: McpConfigOptions): Promise<string> {
  const config = buildMcpConfigPayload(opts);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spandrel-fidelity-"));
  const cfgPath = path.join(tmpDir, "mcp-config.json");
  await fs.writeFile(cfgPath, JSON.stringify(config, null, 2), "utf8");
  return cfgPath;
}

/**
 * Create a temporary isolated workspace for `agy -p` containing a workspace
 * plugin (`.agents/plugins/spandrel-bench/`) that mounts the target Spandrel
 * MCP server as `spandrel-bench_spandrel`. Initializes a minimal `.git` repo
 * so Antigravity stops workspace discovery at this directory.
 */
export async function writeAgyWorkspace(opts: McpConfigOptions): Promise<string> {
  const config = buildMcpConfigPayload(opts);
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "spandrel-fidelity-agy-"));
  const pluginDir = path.join(tmpDir, ".agents", "plugins", AGY_MCP_PLUGIN_NAME);
  await fs.mkdir(pluginDir, { recursive: true });
  await fs.writeFile(
    path.join(pluginDir, "plugin.json"),
    JSON.stringify(
      {
        name: AGY_MCP_PLUGIN_NAME,
        description: "Temporary Spandrel fidelity benchmark MCP plugin",
        version: "0.1.0",
      },
      null,
      2,
    ),
    "utf8",
  );
  await fs.writeFile(
    path.join(pluginDir, "mcp_config.json"),
    JSON.stringify(config, null, 2),
    "utf8",
  );
  await execFileAsync("git", ["init", "-q"], { cwd: tmpDir });
  return tmpDir;
}

/**
 * Run `fn` with a temp MCP config; clean up on exit (success or failure).
 */
export async function withMcpConfig<T>(
  opts: McpConfigOptions,
  fn: (configPath: string) => Promise<T>,
): Promise<T> {
  const cfgPath = await writeMcpConfig(opts);
  try {
    return await fn(cfgPath);
  } finally {
    // Best-effort cleanup — the tmpdir holds only the config + (empty)
    // directory. Failures here don't surface to the caller.
    await fs.rm(path.dirname(cfgPath), { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Resolve the default location of `dist/cli.js`. Works under both:
 * - tsx (this file is at .../test/fidelity/mcp-config.ts; cli is at .../dist/cli.js)
 * - compiled (this file is at .../dist-test/.../mcp-config.js; not used today)
 *
 * For v1 we assume tsx — the harness runs via `tsx` per the package script.
 */
function defaultCliPath(): string {
  const thisFile = fileURLToPath(import.meta.url);
  // .../test/fidelity/mcp-config.ts → .../dist/cli.js
  // Walk up to the repo root (parent of test/) and resolve dist/cli.js.
  const repoRoot = path.resolve(path.dirname(thisFile), "..", "..");
  return path.join(repoRoot, "dist", "cli.js");
}
