import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * `spandrel dev` listens on loopback only unless the author opts in with
 * `--host`. The dev server's raw routes (`/graph.json`, `/<path>.md`,
 * `/<path>.json`) are the author's ungated view of the graph — they bypass
 * the access policy — so exposing them beyond the local machine must be a
 * deliberate choice.
 */
export const DEFAULT_DEV_HOST = "127.0.0.1";

export interface DevArgs {
  rootDir: string;
  host: string;
}

/**
 * Parse `spandrel dev [root-dir] [--host <addr>]`. `argv` includes the
 * command itself (`["dev", ...]`). The root dir defaults to the cwd.
 */
export function parseDevArgs(argv: string[]): DevArgs {
  let rootDir: string | null = null;
  let host = DEFAULT_DEV_HOST;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--host") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--host requires an address (e.g. --host 0.0.0.0)");
      }
      host = value;
      i++;
      continue;
    }
    if (a.startsWith("--host=")) {
      const value = a.slice("--host=".length);
      if (!value) throw new Error("--host requires an address (e.g. --host=0.0.0.0)");
      host = value;
      continue;
    }
    if (a.startsWith("--")) {
      if (!a.includes("=")) i++; // unknown flag: skip its value
      continue;
    }
    if (rootDir === null) rootDir = a;
  }
  return { rootDir: rootDir ?? process.cwd(), host };
}

/** Strip the URL-style brackets from an IPv6 literal (`[::1]` → `::1`). */
export function normalizeHost(host: string): string {
  return host.trim().replace(/^\[(.*)\]$/, "$1");
}

/** True for addresses that only accept connections from the local machine. */
export function isLoopbackHost(host: string): boolean {
  const h = normalizeHost(host).toLowerCase();
  if (h === "localhost" || h === "::1") return true;
  return /^127(\.\d{1,3}){3}$/.test(h);
}

export interface ListenDevOptions {
  port: number;
  host: string;
  /** Sink for the exposure warning. Defaults to console.warn. */
  warn?: (message: string) => void;
}

/**
 * Bind the dev server to `host:port`, warning when the address is not
 * loopback. Resolves with the bound address (brackets stripped) once
 * listening; rejects with a readable message when the bind fails (address
 * in use, address not on this machine, permission denied).
 */
export function listenDevServer(
  server: Server,
  opts: ListenDevOptions
): Promise<{ host: string; port: number }> {
  const warn = opts.warn ?? ((m: string) => console.warn(m));
  const host = normalizeHost(opts.host);
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      const reason =
        err.code === "EADDRINUSE"
          ? `port ${opts.port} is already in use (set PORT to choose another)`
          : err.code === "EADDRNOTAVAIL"
            ? "that address is not available on this machine"
            : err.code === "EACCES"
              ? "permission denied"
              : err.message;
      reject(new Error(`Could not start the dev server on ${host}:${opts.port}: ${reason}`));
    };
    server.once("error", onError);
    server.listen(opts.port, host, () => {
      server.off("error", onError);
      if (!isLoopbackHost(host)) {
        warn(
          `[spandrel] WARNING: dev server is listening on ${host}, not loopback. ` +
            `The raw routes /graph.json, /<path>.md, and /<path>.json are ungated — ` +
            `they serve every node, body, and description regardless of _access/config.yaml. ` +
            `Only the REST routes apply the access policy. Use the default (127.0.0.1) ` +
            `unless every client on this network may read the whole graph.`
        );
      }
      const addr = server.address() as AddressInfo;
      resolve({ host, port: addr.port });
    });
  });
}
