/**
 * Argument parsing and Jev opt-in for `spandrel mcp`.
 *
 * `collect_context` sends graph content to a third-party API, so it is enabled
 * only by an explicit `--jev`. A `TYPESAFE_API_KEY` that happens to be in the
 * environment never turns it on.
 */

import {
  createJevProvider,
  type DecisionProvider,
} from "./traversal/decision-provider.js";

export interface McpCliOptions {
  rootDir: string;
  jev: boolean;
  jevModel?: string;
}

export function parseMcpArgs(argv: string[], cwd: string = process.cwd()): McpCliOptions {
  let rootDir: string | undefined;
  let jev = false;
  let jevModel: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--jev") {
      jev = true;
    } else if (a === "--jev-model") {
      jevModel = argv[++i];
    } else if (a.startsWith("--jev-model=")) {
      jevModel = a.slice("--jev-model=".length);
    } else if (!a.startsWith("--") && rootDir === undefined) {
      rootDir = a;
    }
  }

  return { rootDir: rootDir ?? cwd, jev, jevModel };
}

/**
 * Build the decision provider when the operator opted in. A missing key warns
 * and returns undefined instead of throwing: a plugin shipped with `--jev` must
 * still serve its graph to recipients who have no key.
 */
export function resolveMcpDecisionProvider(
  opts: Pick<McpCliOptions, "jev" | "jevModel">,
  env: Record<string, string | undefined> = process.env,
  log: (message: string) => void = (m) => console.error(m),
): DecisionProvider | undefined {
  if (!opts.jev) {
    if (opts.jevModel) {
      log("[spandrel] --jev-model has no effect without --jev; collect_context is disabled");
    }
    return undefined;
  }
  if (!env.TYPESAFE_API_KEY) {
    log("[spandrel] --jev needs TYPESAFE_API_KEY in the environment; serving without collect_context");
    return undefined;
  }
  const provider = createJevProvider({ apiKey: env.TYPESAFE_API_KEY, model: opts.jevModel });
  log(
    `[spandrel] collect_context enabled (jev: ${provider.model}) — goals, node metadata, and some node bodies are sent to the TypeSafe API`,
  );
  return provider;
}
