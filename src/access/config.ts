import fs from "node:fs";
import path from "node:path";
import { checkAccessConfig } from "./check.js";
import { isAccessLevel } from "./policy.js";
import { LEADS_OUTSIDE, realPathInside } from "../graph-folder.js";
import { loadYaml, UnsafeDataError } from "../safe-data.js";
import type { AccessConfig } from "./types.js";

export { unusedRules } from "./check.js";

/** Where the config is, from the root of the graph. */
export const ACCESS_CONFIG_FILE = "_access/config.yaml";

/**
 * Load `_access/config.yaml` from a knowledge-repo root. Throws when the file
 * is not valid YAML, or is a link that leads out of that folder or nowhere.
 *
 * Null means one of two things: there is no such file, or there is one that
 * has no usable `roles` and `policies`. `AccessPolicy` takes null as "no rules:
 * everyone may read everything". So do not pass the result on to it without
 * checking: a spelling mistake in the file would open the whole graph. Use
 * `readAccessConfig`, which tells the two apart and says what is wrong.
 */
export function loadAccessConfig(rootDir: string): AccessConfig | null {
  const configPath = path.join(rootDir, "_access", "config.yaml");
  const realFile = realPathInside(rootDir, configPath);
  if (realFile === null) throw new Error(`${ACCESS_CONFIG_FILE} cannot be used: ${LEADS_OUTSIDE}`);
  if (!fs.existsSync(realFile)) return null;

  const raw = fs.readFileSync(realFile, "utf-8");
  const config = loadYaml(raw) as AccessConfig;

  if (!config?.roles || !config?.policies) return null;
  return config;
}

export interface AccessConfigRead {
  /** The config, or null when there is none or it cannot be used. */
  config: AccessConfig | null;
  /**
   * Why an existing config cannot be used, in plain words. Absent when it is
   * usable or missing. When set, do not serve the graph: `config` is null, and
   * a policy without a config shows everything.
   */
  problem?: string;
  /** Rules that do less than their author may think. The config can be used. Absent when there are none. */
  warnings?: string[];
}

/**
 * Read `_access/config.yaml` and say what is wrong with it. Never throws.
 *
 * A mistake that could show readers more than was meant is a `problem`; one
 * that shows less is in `warnings`. Neither set and a null config: no file, so
 * no rules.
 */
export function readAccessConfig(rootDir: string): AccessConfigRead {
  const file = path.join(rootDir, "_access", "config.yaml");
  const realFile = realPathInside(rootDir, file);
  if (realFile === null) {
    // Never as "no file": without rules, everyone may read everything.
    return { config: null, problem: (!fs.existsSync(file) && missingOrMisplaced(rootDir)) || LEADS_OUTSIDE };
  }
  let raw: string;
  try {
    raw = fs.readFileSync(realFile, "utf-8");
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    const problem = e.code === "ENOENT" ? missingOrMisplaced(rootDir) : `it cannot be read (${e.code ?? e.message})`;
    return problem ? { config: null, problem } : { config: null };
  }
  let parsed: unknown;
  try {
    parsed = loadYaml(raw);
  } catch (err) {
    if (err instanceof UnsafeDataError) return { config: null, problem: err.reason };
    // Not the full message: it quotes lines of the file.
    const { reason, mark } = err as { reason?: string; mark?: { line: number } };
    return { config: null, problem: `it is not valid YAML (${reason ?? "parse error"}${mark ? `, line ${mark.line + 1}` : ""})` };
  }
  const { errors, warnings } = checkAccessConfig(parsed);
  if (errors.length > 0) return { config: null, problem: errors.join("; ") };
  return { config: parsed as AccessConfig, ...(warnings.length > 0 && { warnings }) };
}

/** The file is not there. Null when nothing suggests that it was meant to be. */
function missingOrMisplaced(rootDir: string): string | null {
  const isLink = (p: string) => fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
  const dir = path.join(rootDir, "_access");
  if (isLink(path.join(dir, "config.yaml")) || (isLink(dir) && !fs.existsSync(dir))) return "it is a link to a file that does not exist";
  const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const other = names.find((n) => /^config\.(ya?ml|json)(\.txt)?$/i.test(n));
  return other ? `there is a file \`_access/${other}\` instead, which Spandrel does not read; rename it to \`config.yaml\`` : null;
}

/**
 * The config for a command that serves or publishes the graph. Throws when
 * there is one that cannot be used, since going on would show everything.
 */
export function requireAccessConfig(rootDir: string): { config: AccessConfig | null; warnings: string[] } {
  const { config, problem, warnings = [] } = readAccessConfig(rootDir);
  if (problem) {
    throw new Error(
      `${ACCESS_CONFIG_FILE} cannot be used: ${problem}. ` +
        "Spandrel stops here, because readers might otherwise see pages they should not. Fix the file, or delete it if everyone may read every page.",
    );
  }
  return { config, warnings };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

/**
 * Why a value does not have the exact shape of an `AccessConfig`, or null when
 * it has. Stricter than `readAccessConfig`: for advice that depends on what the
 * author meant (which links to suggest), where an unknown level is reason
 * enough to hold back.
 */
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
