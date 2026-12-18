/**
 * Task-fidelity harness runner.
 *
 * Per spec § "How a task runs internally":
 *  1. Load + validate the task set.
 *  2. For each task, spawn `claude -p --mcp-config <temp> --output-format stream-json`.
 *  3. Read NDJSON events; capture tool_use events and the final result.
 *  4. Score (hard gates + LLM-as-judge soft signals + efficiency).
 *  5. Aggregate; write JSON report.
 *
 * CLI:
 *   node test/fidelity/run.ts --task-set <path> [--graph <root>] [--report <out>] [--cli <dist/cli.js>]
 *
 * Graph root resolution: if `--graph` is given, it overrides; otherwise the
 * task set's `graph_root` (resolved relative to the task-set file's dir).
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import yaml from "js-yaml";
import { fileURLToPath } from "node:url";

import { loadTaskSet, type Task, type TaskSet } from "./task-set-schema.js";
import {
  writeMcpConfig,
  writeAgyWorkspace,
  AGY_MCP_SERVER_NAME,
  type TraverserMode,
} from "./mcp-config.js";
import {
  scoreTask,
  type Judge,
  type TaskScore,
  type ToolCallEvent,
} from "./score.js";
import { ClaudeJudge, AgyJudge } from "./judge.js";

export type RunnerKind = "claude" | "agy";
const AGY_DEFAULT_MODEL = "claude-sonnet-5-5-medium";
const AGY_DEFAULT_JUDGE_MODEL = "gemini-4-carbon-low";

export const HARNESS_VERSION = "0.1.0";

// ---------------------------------------------------------------------------
// System prompt — standard vs. Jev traverser mode.
// ---------------------------------------------------------------------------

function buildSystemPrompt(traverser: TraverserMode, runner: RunnerKind = "claude"): string {
  const tools =
    traverser === "jev"
      ? "collect_context, search, context, get_node, get_content, navigate, get_references, get_graph, get_history"
      : "search, context, get_node, get_content, navigate, get_references, get_graph, get_history";
  // SPANDREL_FIDELITY_JEV_FIRST=1 makes the first call collect_context, so an
  // A/B of the pack's shape is not diluted by runs that never open a pack.
  const jevFirst = process.env.SPANDREL_FIDELITY_JEV_FIRST === "1";
  const jevHint =
    traverser !== "jev"
      ? ""
      : jevFirst
        ? "\nYour first call must be collect_context(start, goal). Then use the pack: check the other candidates and coverage, and call other tools only for what the pack does not answer.\n"
        : "\nPrefer collect_context(start, goal) once you know where to start so you can gather a grounded context pack in one call; check the other candidates and coverage, and fall back to get_content, navigate, or search only if needed.\n";
  const serverScope =
    runner === "agy"
      ? `You MUST ONLY use the "${AGY_MCP_SERVER_NAME}" MCP server (never use any other MCP server, shell commands, or local files). `
      : "You have no other tools and no other context. ";

  return `You are answering a question using only the Spandrel knowledge-graph MCP server attached to this session.
${serverScope}Use the MCP tools (${tools}) to find the answer.${jevHint}

When you have the answer, respond with a JSON object only:
{ "answer": "<your answer>", "reasoning": "<one paragraph: how you found it>" }

Do not include explanatory prose outside the JSON.`;
}

// ---------------------------------------------------------------------------
// CLI surface
// ---------------------------------------------------------------------------

export interface RunOptions {
  taskSetPath: string;
  /** Overrides the task set's graph_root when present. */
  graphOverride?: string;
  /** Report output path. Defaults to test/fidelity-report.json. */
  reportPath?: string;
  /** Path to the `claude` binary. */
  claudeBin?: string;
  /** Path to the `agy` binary when runner === "agy". */
  agyBin?: string;
  /** CLI runner backend: "claude" (default) or "agy". */
  runner?: RunnerKind;
  /** Override the task set's model (e.g. "claude-sonnet-5-5-medium" or "gemini-4-neon-medium"). */
  modelOverride?: string;
  /** Override the judge model. */
  judgeModelOverride?: string;
  /** Path to dist/cli.js. */
  cliPath?: string;
  /** Cache dir for judge results. Defaults to test/fidelity/cache. */
  cacheDir?: string;
  /** When set, log subprocess stderr to parent stderr. */
  verbose?: boolean;
  /** Subprocess timeout per task (ms). Defaults to 5 minutes. */
  taskTimeoutMs?: number;
  /** Traversal mode: standard (default) or jev (enables collect_context). */
  traverser?: TraverserMode;
  /** Optional Jev model override when traverser === "jev". */
  jevModel?: string;
  /** Extra arguments passed to `spandrel mcp`, from repeated `--server-arg`. */
  serverArgs?: string[];
}

export interface TaskRunResult {
  task_id: string;
  hard_gate_pass: boolean;
  soft_signal_score: number;
  efficiency: number;
  task_score: number;
  calls_made: number;
  tokens_used: number;
  response_excerpt: string;
  calls_log: ToolCallEvent[];
  judge_notes: Array<{ signal: string; score: number; reason: string }>;
  notes?: string;
}

export interface RunReport {
  harness_version: string;
  ran_at: string;
  graph_label: string;
  graph_root: string;
  graph_summary: {
    node_count: number;
    edge_count: number;
    audit_warning_count: number;
  };
  model: string;
  judge_model: string;
  runner: RunnerKind;
  traverser: TraverserMode;
  task_set_path: string;
  aggregate: {
    tasks_run: number;
    hard_gate_passes: number;
    mean_task_score: number;
    mean_calls_per_task: number;
    mean_tokens_per_task: number;
  };
  tasks: TaskRunResult[];
}

export async function runHarness(opts: RunOptions): Promise<RunReport> {
  const { taskSet, resolvedGraphRoot, taskSetPath } = loadTaskSet(opts.taskSetPath);
  const graphRoot = opts.graphOverride
    ? path.resolve(opts.graphOverride)
    : resolvedGraphRoot;

  const cacheDir = opts.cacheDir ?? defaultCacheDir();
  await fs.mkdir(cacheDir, { recursive: true });

  const runner: RunnerKind = opts.runner ?? "claude";
  const judge: Judge =
    runner === "agy"
      ? new AgyJudge({ agyBin: opts.agyBin, verbose: opts.verbose })
      : new ClaudeJudge({ claudeBin: opts.claudeBin, verbose: opts.verbose });

  const model =
    opts.modelOverride ??
    (runner === "agy" ? AGY_DEFAULT_MODEL : taskSet.model);
  const judgeModel =
    opts.judgeModelOverride ??
    (runner === "agy" ? AGY_DEFAULT_JUDGE_MODEL : (taskSet.judge_model ?? taskSet.model));
  const traverser: TraverserMode = opts.traverser ?? "standard";

  const mcpConfigPath =
    runner === "claude"
      ? await writeMcpConfig({
          graphRoot,
          cliPath: opts.cliPath,
          traverser,
          jevModel: opts.jevModel,
          serverArgs: opts.serverArgs,
        })
      : "";
  const agyWorkspaceDir =
    runner === "agy"
      ? await writeAgyWorkspace({
          graphRoot,
          cliPath: opts.cliPath,
          traverser,
          jevModel: opts.jevModel,
          serverArgs: opts.serverArgs,
        })
      : "";

  const tasksOut: TaskRunResult[] = [];
  try {
    for (const task of taskSet.tasks) {
      const result = await runOneTask(task, {
        runner,
        mcpConfigPath,
        agyWorkspaceDir,
        model,
        judgeModel,
        traverser,
        claudeBin: opts.claudeBin ?? "claude",
        agyBin: opts.agyBin ?? "agy",
        cacheDir,
        verbose: opts.verbose ?? false,
        timeoutMs: opts.taskTimeoutMs ?? 5 * 60_000,
        judge,
      });
      tasksOut.push(toRunResult(result));
    }
  } finally {
    if (mcpConfigPath) {
      await fs.rm(path.dirname(mcpConfigPath), { recursive: true, force: true }).catch(() => {});
    }
    if (agyWorkspaceDir) {
      await fs.rm(agyWorkspaceDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  const summary = await collectGraphSummary(graphRoot, opts.cliPath);

  const aggregate = {
    tasks_run: tasksOut.length,
    hard_gate_passes: tasksOut.filter((t) => t.hard_gate_pass).length,
    mean_task_score: mean(tasksOut.map((t) => t.task_score)),
    mean_calls_per_task: mean(tasksOut.map((t) => t.calls_made)),
    mean_tokens_per_task: mean(tasksOut.map((t) => t.tokens_used)),
  };

  const report: RunReport = {
    harness_version: HARNESS_VERSION,
    ran_at: new Date().toISOString(),
    graph_label: taskSet.graph_label,
    graph_root: graphRoot,
    graph_summary: summary,
    model,
    judge_model: judgeModel,
    runner,
    traverser,
    task_set_path: taskSetPath,
    aggregate,
    tasks: tasksOut,
  };

  const reportPath = opts.reportPath ?? defaultReportPath();
  await fs.mkdir(path.dirname(reportPath), { recursive: true });
  await fs.writeFile(reportPath, serializeReport(report), "utf8");
  if (opts.verbose !== false) {
    // Default-on summary so an interactive run isn't silent.
    process.stderr.write(
      `[fidelity] wrote report → ${reportPath}\n` +
      `[fidelity]   tasks: ${aggregate.tasks_run}, hard-gate pass: ${aggregate.hard_gate_passes}, mean score: ${aggregate.mean_task_score.toFixed(2)}\n`
    );
  }

  return report;
}

// ---------------------------------------------------------------------------
// Per-task subprocess runner
// ---------------------------------------------------------------------------

interface RunOneTaskCtx {
  runner: RunnerKind;
  mcpConfigPath: string;
  agyWorkspaceDir: string;
  model: string;
  judgeModel: string;
  traverser: TraverserMode;
  claudeBin: string;
  agyBin: string;
  cacheDir: string;
  verbose: boolean;
  timeoutMs: number;
  judge: Judge;
}

async function runOneTask(task: Task, ctx: RunOneTaskCtx): Promise<TaskScore> {
  let response = "";
  let callLog: ToolCallEvent[] = [];
  let tokens = 0;
  let error: string | undefined;

  try {
    const captured =
      ctx.runner === "agy"
        ? await spawnTaskAgy(task, ctx)
        : await spawnTaskClaude(task, ctx);
    response = captured.response;
    callLog = captured.callLog;
    tokens = captured.tokens;
  } catch (err) {
    error = (err as Error).message;
  }

  // Even on error we score — a hard-gate-failure result with notes is more
  // useful than a thrown exception that aborts the whole run.
  const score = await scoreTask(task, response, callLog, tokens, {
    judge: ctx.judge,
    judgeModel: ctx.judgeModel,
    cacheDir: ctx.cacheDir,
  });
  if (error) {
    score.notes = error;
    // Force the score to 0 — subprocess errors aren't graph quality.
    score.hard_gate_pass = false;
    score.task_score = 0;
  }
  return score;
}

interface CapturedSession {
  response: string;
  callLog: ToolCallEvent[];
  tokens: number;
}

function spawnTaskClaude(task: Task, ctx: RunOneTaskCtx): Promise<CapturedSession> {
  return new Promise((resolve, reject) => {
    const args = [
      "-p", task.question,
      "--mcp-config", ctx.mcpConfigPath,
      "--strict-mcp-config",
      "--tools", "", // MCP tools only: no shell or file access to the graph source
      "--system-prompt", buildSystemPrompt(ctx.traverser, "claude"),
      "--model", ctx.model,
      "--output-format", "stream-json",
      "--input-format", "text",
      "--include-partial-messages",
      "--verbose", // claude -p requires --verbose for stream-json
      "--max-turns", String(Math.max(2, 2 * task.max_calls)),
      "--permission-mode", "bypassPermissions",
    ];

    const child = spawn(ctx.claudeBin, args, { stdio: ["ignore", "pipe", "pipe"] });

    const callLog: ToolCallEvent[] = [];
    let response = "";
    let tokens = 0;

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`task ${task.id} timed out after ${ctx.timeoutMs}ms`));
    }, ctx.timeoutMs);

    const rl = readline.createInterface({ input: child.stdout!, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        // Non-JSON line — claude may emit a leading prelude in some modes.
        return;
      }
      processStreamEvent(event, callLog, (text) => { response += text; }, (t) => { tokens += t; });
    });

    if (ctx.verbose) {
      child.stderr?.on("data", (chunk) => process.stderr.write(chunk));
    } else {
      // Drain stderr to avoid back-pressure even when not echoing.
      child.stderr?.on("data", () => { /* discard */ });
    }

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 && response.length === 0) {
        reject(new Error(`claude exited with code ${code} and no captured response`));
        return;
      }
      resolve({ response: response.trim(), callLog, tokens });
    });
  });
}

function spawnTaskAgy(task: Task, ctx: RunOneTaskCtx): Promise<CapturedSession> {
  return new Promise((resolve, reject) => {
    const prompt = `${buildSystemPrompt(ctx.traverser, "agy")}\n\nQuestion: ${task.question}`;
    const args = [
      "-p", prompt,
      "--model", ctx.model,
      "--output-format", "stream-json",
      "--dangerously-skip-permissions",
      "--disable-slash-commands",
    ];

    const child = spawn(ctx.agyBin, args, {
      cwd: ctx.agyWorkspaceDir,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const callLog: ToolCallEvent[] = [];
    let response = "";
    let tokens = 0;

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`task ${task.id} timed out after ${ctx.timeoutMs}ms`));
    }, ctx.timeoutMs);

    const rl = readline.createInterface({ input: child.stdout!, crlfDelay: Infinity });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      processStreamEvent(event, callLog, (text) => { response += text; }, (t) => { tokens += t; });
    });

    if (ctx.verbose) {
      child.stderr?.on("data", (chunk) => process.stderr.write(chunk));
    } else {
      child.stderr?.on("data", () => { /* discard */ });
    }

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 && response.length === 0) {
        reject(new Error(`agy exited with code ${code} and no captured response`));
        return;
      }
      resolve({ response: response.trim(), callLog, tokens });
    });
  });
}

// Pairs each call log with its tool_use ids so results can be matched without
// adding ids to the report.
const callsById = new WeakMap<ToolCallEvent[], Map<string, ToolCallEvent>>();

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((b) => (b as { text?: string })?.text ?? "").join("");
}

/** Paths of the nodes a tool result returned (JSON, or collect_context's YAML), or undefined if it isn't a node list. */
function resultNodePaths(text: string): string[] | undefined {
  try {
    const parsed = (text.trimStart().startsWith("{") || text.trimStart().startsWith("[") ? JSON.parse(text) : yaml.load(text)) as unknown;
    const list = Array.isArray(parsed) ? parsed : (parsed as { nodes?: unknown })?.nodes;
    if (!Array.isArray(list)) return undefined;
    return list.map((n) => (n as { path?: unknown })?.path).filter((p): p is string => typeof p === "string");
  } catch {
    return undefined;
  }
}

/**
 * Walk one stream-json event from `claude -p --output-format stream-json` or
 * `agy -p --output-format stream-json`.
 *
 * The exact event shape isn't stable across claude versions, so we accept
 * several variants:
 *  - `{ type: "assistant" | "user", message: { content: [...] }, ... }` — SDK message blocks
 *  - `{ type: "result", result: "<text>", usage: {...} }` — final wrapper
 *  - Top-level fields `tool_use`, `text_delta`, `result` (older shapes)
 *
 * We pull:
 *  - `tool_use` content blocks → callLog
 *  - `tool_result` content blocks → `result_node_paths` on the matching call
 *  - `text` content blocks (from assistant messages) → onText
 *  - `result.result` field → onText (the final answer)
 *  - usage tokens from `usage` / `result.usage` → onTokens
 */
export function processStreamEvent(
  event: unknown,
  callLog: ToolCallEvent[],
  onText: (text: string) => void,
  onTokens: (tokens: number) => void,
): void {
  if (!event || typeof event !== "object") return;
  const e = event as Record<string, unknown>;
  const type = e.type as string | undefined;

  // SDK message shape: { type: "assistant", message: { content: [...] } }
  const message = e.message as Record<string, unknown> | undefined;
  if (message && Array.isArray(message.content)) {
    for (const block of message.content as Array<Record<string, unknown>>) {
      const bType = block.type as string | undefined;
      if (bType === "tool_use") {
        const call: ToolCallEvent = {
          tool: (block.name as string) ?? "(unknown)",
          args: (block.input as Record<string, unknown>) ?? {},
        };
        callLog.push(call);
        if (typeof block.id === "string") {
          const byId = callsById.get(callLog) ?? new Map<string, ToolCallEvent>();
          callsById.set(callLog, byId.set(block.id, call));
        }
      } else if (bType === "tool_result") {
        const call = callsById.get(callLog)?.get(block.tool_use_id as string);
        const text = resultText(block.content);
        const paths = resultNodePaths(text);
        if (call && paths) call.result_node_paths = paths;
        if (call && text.startsWith("<persisted-output>")) call.result_truncated = true;
      } else if (bType === "text" && type === "assistant") {
        // Only count assistant text, not user echo.
        const text = block.text as string | undefined;
        if (text) onText(text);
      }
    }
    const usage = message.usage as Record<string, unknown> | undefined;
    if (usage) onTokens(extractTotalTokens(usage));
  }

  // Result wrapper at top level — final answer + usage.
  if (type === "result") {
    const result = e.result;
    if (typeof result === "string") {
      // The final result is also captured via the assistant-message text
      // blocks above; only add it if we haven't already accumulated content.
      // To avoid double-counting we *replace* response when result arrives —
      // the caller resets response if needed. Simpler: emit it as a text
      // append. The judge prompt is robust to duplication.
      onText(result);
    }
    const usage = e.usage as Record<string, unknown> | undefined;
    if (usage) onTokens(extractTotalTokens(usage));
  }

  // Older flat shapes (defensive — earlier `claude` revs).
  if (type === "tool_use") {
    callLog.push({
      tool: (e.name as string) ?? "(unknown)",
      args: (e.input as Record<string, unknown>) ?? {},
    });
  }
  if (type === "text_delta" && typeof e.text === "string") {
    onText(e.text);
  }

  // Antigravity CLI (`agy -p --output-format stream-json`) event shapes:
  //  - `{ event: "step_update", step_update: { state: "DONE", step_type: "tool", tool_name: "call_mcp_tool", tool_info: { parameters: { ServerName, ToolName, Arguments } } } }`
  //  - `{ event: "result", result: { response: "...", usage: { input_tokens, output_tokens, cache_read_tokens } } }`
  const agyEvent = e.event as string | undefined;
  if (agyEvent === "step_update") {
    const su = e.step_update as Record<string, unknown> | undefined;
    if (su && su.state === "DONE" && su.step_type === "tool" && su.tool_name === "call_mcp_tool") {
      const info = su.tool_info as Record<string, unknown> | undefined;
      const params = info?.parameters as Record<string, unknown> | undefined;
      const serverName = params?.ServerName as string | undefined;
      const toolName = params?.ToolName as string | undefined;
      const toolArgs = (params?.Arguments as Record<string, unknown>) ?? {};
      if (!serverName || serverName === AGY_MCP_SERVER_NAME) {
        callLog.push({
          tool: toolName ?? "call_mcp_tool",
          args: toolArgs,
        });
      }
    }
  } else if (agyEvent === "result") {
    const res = e.result as Record<string, unknown> | undefined;
    if (res) {
      if (typeof res.response === "string") {
        onText(res.response);
      }
      const usage = res.usage as Record<string, unknown> | undefined;
      if (usage) onTokens(extractTotalTokens(usage));
    }
  }
}

function extractTotalTokens(usage: Record<string, unknown>): number {
  const inT = Number(usage.input_tokens ?? 0) || 0;
  const outT = Number(usage.output_tokens ?? 0) || 0;
  const cacheRead = Number(usage.cache_read_input_tokens ?? usage.cache_read_tokens ?? 0) || 0;
  const cacheCreate = Number(usage.cache_creation_input_tokens ?? 0) || 0;
  return inT + outT + cacheRead + cacheCreate;
}

// ---------------------------------------------------------------------------
// Graph summary — compile the graph once to capture node/edge/warning counts.
// ---------------------------------------------------------------------------

async function collectGraphSummary(
  graphRoot: string,
  cliPath: string | undefined,
): Promise<{ node_count: number; edge_count: number; audit_warning_count: number }> {
  // Lazy-import so the harness doesn't pay compile cost on the dry-run/test
  // paths that mock everything.
  try {
    const { compile, addGitMetadata } = await import("../../src/compiler/compiler.js");
    const { runAuditPass } = await import("../../src/compiler/audit-pass.js");
    const store = await compile(graphRoot);
    await addGitMetadata(store, graphRoot);
    await runAuditPass(store, undefined, graphRoot);
    const warnings = await store.getWarnings();
    const edges = await store.getEdges({ type: "link" });
    return {
      node_count: store.nodeCount,
      edge_count: edges.length,
      audit_warning_count: warnings.filter((w) => w.message.startsWith("[")).length,
    };
  } catch {
    // Graph compile failed — leave zeros and continue. The report still
    // captures task outcomes.
    void cliPath;
    return { node_count: 0, edge_count: 0, audit_warning_count: 0 };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function toRunResult(s: TaskScore): TaskRunResult {
  const result: TaskRunResult = {
    task_id: s.task_id,
    hard_gate_pass: s.hard_gate_pass,
    soft_signal_score: round2(s.soft_signal_score),
    efficiency: round2(s.efficiency),
    task_score: round2(s.task_score),
    calls_made: s.calls_made,
    tokens_used: s.tokens_used,
    response_excerpt: s.response_excerpt,
    calls_log: s.calls_log,
    judge_notes: s.judge_notes,
  };
  if (s.notes) result.notes = s.notes;
  return result;
}

function mean(xs: number[]): number {
  if (xs.length === 0) return 0;
  return round2(xs.reduce((a, b) => a + b, 0) / xs.length);
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

function serializeReport(report: RunReport): string {
  // Deterministic key order via explicit construction.
  return JSON.stringify(report, null, 2) + "\n";
}

function defaultCacheDir(): string {
  const here = fileURLToPath(import.meta.url);
  return path.join(path.dirname(here), "cache");
}

function defaultReportPath(): string {
  const here = fileURLToPath(import.meta.url);
  // .../test/fidelity/run.ts → .../test/fidelity-report.json
  return path.resolve(path.dirname(here), "..", "fidelity-report.json");
}

// ---------------------------------------------------------------------------
// CLI entrypoint
// ---------------------------------------------------------------------------

export function parseArgs(argv: string[]): RunOptions {
  let taskSetPath: string | undefined;
  let graphOverride: string | undefined;
  let reportPath: string | undefined;
  let verbose = false;
  let traverser: TraverserMode = "standard";
  let jevModel: string | undefined;
  const serverArgs: string[] = [];
  let runner: RunnerKind = "claude";
  let modelOverride: string | undefined;
  let judgeModelOverride: string | undefined;
  let cliPath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--task-set") taskSetPath = argv[++i];
    else if (a.startsWith("--task-set=")) taskSetPath = a.slice("--task-set=".length);
    else if (a === "--graph") graphOverride = argv[++i];
    else if (a.startsWith("--graph=")) graphOverride = a.slice("--graph=".length);
    else if (a === "--report") reportPath = argv[++i];
    else if (a.startsWith("--report=")) reportPath = a.slice("--report=".length);
    else if (a === "--traverser") traverser = parseTraverser(argv[++i]);
    else if (a.startsWith("--traverser=")) traverser = parseTraverser(a.slice("--traverser=".length));
    else if (a === "--server-arg") serverArgs.push(argv[++i]);
    else if (a.startsWith("--server-arg=")) serverArgs.push(a.slice("--server-arg=".length));
    else if (a === "--jev-model") jevModel = argv[++i];
    else if (a.startsWith("--jev-model=")) jevModel = a.slice("--jev-model=".length);
    else if (a === "--runner") runner = parseRunner(argv[++i]);
    else if (a.startsWith("--runner=")) runner = parseRunner(a.slice("--runner=".length));
    else if (a === "--model") modelOverride = argv[++i];
    else if (a.startsWith("--model=")) modelOverride = a.slice("--model=".length);
    else if (a === "--judge-model") judgeModelOverride = argv[++i];
    else if (a.startsWith("--judge-model=")) judgeModelOverride = a.slice("--judge-model=".length);
    else if (a === "--cli") cliPath = argv[++i];
    else if (a.startsWith("--cli=")) cliPath = a.slice("--cli=".length);
    else if (a === "--verbose" || a === "-v") verbose = true;
  }

  if (!taskSetPath) {
    throw new Error("Missing required --task-set <path>");
  }

  return {
    taskSetPath,
    graphOverride,
    reportPath,
    verbose,
    traverser,
    jevModel,
    serverArgs,
    runner,
    modelOverride,
    judgeModelOverride,
    cliPath,
  };
}

function parseTraverser(raw: string | undefined): TraverserMode {
  if (raw === "standard" || raw === "jev") return raw;
  throw new Error(`Invalid --traverser value "${raw ?? ""}" (expected "standard" or "jev")`);
}

function parseRunner(raw: string | undefined): RunnerKind {
  if (raw === "claude" || raw === "agy") return raw;
  throw new Error(`Invalid --runner value "${raw ?? ""}" (expected "claude" or "agy")`);
}

// Treat as CLI when executed directly. The check works under both `node`
// (process.argv[1] is the file) and `tsx` (same).
const isMain = (() => {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
  } catch {
    return false;
  }
})();

if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  runHarness(opts).catch((err) => {
    process.stderr.write(`[fidelity] ERROR: ${err.message}\n`);
    process.exit(1);
  });
}

// Re-export the TaskSet type for downstream consumers.
export type { Task, TaskSet };
