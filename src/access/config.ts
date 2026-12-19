import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { isAccessLevel } from "./policy.js";
import type { AccessConfig } from "./types.js";

const require = createRequire(import.meta.url);
const yaml = require("js-yaml");

/**
 * Load `_access/config.yaml` from a knowledge-repo root. Returns null when no
 * config file exists or the file is malformed; the policy treats null as
 * "open reads, closed writes" (smart defaults).
 */
export function loadAccessConfig(rootDir: string): AccessConfig | null {
  const configPath = path.join(rootDir, "_access", "config.yaml");
  if (!fs.existsSync(configPath)) return null;

  const raw = fs.readFileSync(configPath, "utf-8");
  const config = yaml.load(raw) as AccessConfig;

  if (!config?.roles || !config?.policies) return null;
  return config;
}

export interface AccessConfigRead {
  /** The config, or null when there is none or it cannot be used. */
  config: AccessConfig | null;
  /** Why an existing config cannot be used. Absent when it is valid or missing. */
  problem?: string;
}

/**
 * Like `loadAccessConfig`, for callers that must not mistake a broken config
 * for a missing one. Never throws.
 */
export function readAccessConfig(rootDir: string): AccessConfigRead {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(rootDir, "_access", "config.yaml"), "utf-8");
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    return e.code === "ENOENT" ? { config: null } : { config: null, problem: `it cannot be read (${e.code ?? e.message})` };
  }
  let parsed: unknown;
  try {
    parsed = yaml.load(raw);
  } catch (err) {
    // `reason` alone: the full message quotes lines of the file.
    return { config: null, problem: `it is not valid YAML (${(err as { reason?: string }).reason ?? "parse error"})` };
  }
  const problem = accessConfigProblem(parsed);
  return problem ? { config: null, problem } : { config: parsed as AccessConfig };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/** Why a value cannot be evaluated as an `AccessConfig`, or null when it can. */
export function accessConfigProblem(config: unknown): string | null {
  if (!isRecord(config)) return "it is not a mapping of `roles` and `policies`";
  if (!isRecord(config.roles)) return "`roles` is missing or is not a mapping";
  if (!isRecord(config.policies)) return "`policies` is missing or is not a mapping";
  for (const [name, role] of Object.entries(config.roles)) {
    if (!isRecord(role)) return `role "${name}" is not a mapping`;
    if (role.members !== undefined && !isStringList(role.members)) return `role "${name}": \`members\` is not a list of strings`;
  }
  for (const [name, policy] of Object.entries(config.policies)) {
    if (!isRecord(policy)) return `policy "${name}" is not a mapping`;
    if (!isStringList(policy.paths)) return `policy "${name}": \`paths\` is not a list of strings`;
    if (!isAccessLevel(policy.access_level)) return `policy "${name}": \`access_level\` is missing or unknown`;
    if (policy.deny !== undefined) {
      const where = isRecord(policy.deny) ? policy.deny.where : undefined;
      if (!isRecord(where) || !Object.values(where).every(Array.isArray)) {
        return `policy "${name}": \`deny.where\` is not a mapping of fields to lists`;
      }
    }
  }
  return null;
}
