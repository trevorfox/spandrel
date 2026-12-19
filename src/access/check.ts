/**
 * What is wrong with an access config, in words for the person who wrote it.
 *
 * An error is a mistake that could show a reader more than was meant, or that
 * leaves no rules at all. A warning is one that shows less, or a rule that does
 * nothing. A config that works as written gets neither, also where it is
 * looser than the types say.
 */
import type { SpandrelNode } from "../compiler/types.js";
import { deniesValue, isAccessLevel, pathMatchesPattern } from "./policy.js";
import type { AccessConfig } from "./types.js";

export interface AccessConfigFindings {
  errors: string[];
  warnings: string[];
}

type Mapping = Record<string, unknown>;
const isMapping = (v: unknown): v is Mapping => typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string";

const TOP = ["roles", "policies"];
const ROLE = ["members", "default"];
const POLICY = ["paths", "deny", "access_level", "operations"];
const LEVELS = ["none", "exists", "description", "content", "traverse"];
const OPERATIONS = ["read", "write", "admin"];

/** Keys people use for notes. `x-` keys are YAML's custom for shared parts. */
const NOTE = /^(x[-_].*|_.*|names?|title|desc|description|comments?|notes?|reason|version)$/i;
/** Words for keeping readers out. Such a key does nothing, so its author is mistaken about who sees what. */
const KEEPS_OUT = /^(den[iy]|except|exclu|block|hid|forbid|disallow|restrict|private)/i;
/** Keys that show more when they are missed. The others show less. */
const SHOWS_MORE_IF_MISSED = new Set(["roles", "policies", "members", "default", "deny", "where", "paths"]);

/** Edits to turn one word into the other; swapping two letters is one edit. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The known word this one was probably meant to be. */
function meant(word: string, known: string[]): string | undefined {
  const plain = (s: string) => s.toLowerCase().replace(/[-_ ]/g, "");
  const given = plain(word);
  if (given === "policy" && known.includes("policies")) return "policies";
  return known
    .map((k) => ({ k, d: distance(given, plain(k)) }))
    .filter(({ k, d }) => d <= (k.length <= 5 ? 1 : 2))
    .sort((a, b) => a.d - b.d)[0]?.k;
}
const didYouMean = (word: string, known: string[]) => {
  const guess = meant(word, known);
  return guess ? ` (did you mean \`${guess}\`?)` : "";
};

export function checkAccessConfig(config: unknown): AccessConfigFindings {
  const errors: string[] = [];
  const warnings: string[] = [];
  const done = { errors, warnings };
  if (config === null || config === undefined) {
    errors.push("it is empty");
    return done;
  }
  if (!isMapping(config)) {
    errors.push("it must hold `roles` and `policies`, each with entries by name");
    return done;
  }

  /** Keys Spandrel does not read. `at` ends in a space or is empty. */
  const unknownKeys = (at: string, given: Mapping, known: string[]) => {
    for (const key of Object.keys(given)) {
      if (known.includes(key)) continue;
      const guess = meant(key, known);
      if (guess && !(guess in given)) {
        (SHOWS_MORE_IF_MISSED.has(guess) ? errors : warnings).push(`${at}there is an unknown key \`${key}\` (did you mean \`${guess}\`?)`);
      } else if (KEEPS_OUT.test(key)) {
        errors.push(`${at}\`${key}\` is not a key Spandrel knows here, so it hides nothing; to hide pages by a field, use \`deny: { where: { field: [value] } }\` in a policy`);
      } else if (!NOTE.test(key)) {
        warnings.push(`${at}\`${key}\` is not used`);
      }
    }
  };

  for (const key of TOP) {
    if (config[key] === undefined || config[key] === null) errors.push(`\`${key}\` is missing`);
  }
  unknownKeys("", config, TOP);
  const { roles, policies } = config;
  const namesOnly = Array.isArray(roles) && roles.every(isText);
  if (namesOnly) {
    warnings.push("`roles` is a list of names, so no role has members or is the default; write it as a mapping, such as `public: { default: true }`");
  } else if (roles != null && !isMapping(roles)) {
    errors.push("`roles` must be a mapping with an entry for each role");
  }
  if (policies != null && !isMapping(policies)) errors.push("`policies` must be a mapping with an entry for each role");

  if (isMapping(roles)) checkRoles(roles, done, unknownKeys);
  if (isMapping(policies)) {
    for (const [name, policy] of Object.entries(policies)) checkPolicy(name, policy, done, unknownKeys);
  }
  if (isMapping(roles) && isMapping(policies)) {
    const hasDefault = Object.values(roles).some((r) => isMapping(r) && r.default);
    for (const name of Object.keys(roles)) {
      if (!(name in policies)) warnings.push(`role "${name}" has no policy, so it shows nothing${didYouMean(name, Object.keys(policies))}`);
    }
    for (const name of Object.keys(policies)) {
      if (name in roles || (name === "public" && !hasDefault)) continue;
      warnings.push(`policy "${name}" has no role of that name, so nobody gets it unless your own program assigns it${didYouMean(name, Object.keys(roles))}`);
    }
  }
  return done;
}

type UnknownKeys = (at: string, given: Mapping, known: string[]) => void;

function checkRoles(roles: Mapping, { errors, warnings }: AccessConfigFindings, unknownKeys: UnknownKeys): void {
  const defaults: string[] = [];
  const roleOf = new Map<string, string>();
  for (const [name, role] of Object.entries(roles)) {
    const at = `role "${name}": `;
    // Nothing after the name: a role with no members, for a host to assign.
    if (role === null || role === undefined) continue;
    if (!isMapping(role)) {
      errors.push(`${at}it must hold \`members\` or \`default\``);
      continue;
    }
    unknownKeys(at, role, ROLE);

    if (isText(role.default) && /^(no|n|off|false|never)$/i.test(role.default.trim())) {
      errors.push(`${at}\`default: ${role.default}\` counts as yes, because it is text; write \`false\` or leave it out`);
    } else {
      if (role.default) defaults.push(name);
      if (role.default && role.default !== true) warnings.push(`${at}\`default\` should be \`true\``);
    }

    const { members } = role;
    if (members === null || members === undefined) continue;
    if (!Array.isArray(members)) {
      errors.push(`${at}\`members\` must be a list, such as \`members: [ana@example.com]\`${isText(members) ? "; as text it also lets in everyone whose name is a part of it" : ""}`);
      continue;
    }
    for (const member of members) {
      if (!isText(member)) {
        warnings.push(`${at}\`members\` holds \`${String(member)}\`, which is not text and matches nobody`);
      } else if (roleOf.has(member) && roleOf.get(member) !== name) {
        warnings.push(`the same member is in the roles "${roleOf.get(member)}" and "${name}"; only the first counts`);
      } else {
        roleOf.set(member, name);
      }
    }
  }
  if (defaults.length > 1) {
    warnings.push(`more than one role is the default (${defaults.map((d) => `"${d}"`).join(", ")}); only the first counts`);
  }
}

function checkPolicy(name: string, policy: unknown, { errors, warnings }: AccessConfigFindings, unknownKeys: UnknownKeys): void {
  const at = `policy "${name}": `;
  if (policy === null || policy === undefined) {
    warnings.push(`policy "${name}" is empty, so it shows nothing`);
    return;
  }
  if (!isMapping(policy)) {
    errors.push(`${at}it must hold \`paths\` and \`access_level\``);
    return;
  }
  unknownKeys(at, policy, POLICY);

  const { paths, access_level: level } = policy;
  if (paths === undefined || paths === null) errors.push(`${at}\`paths\` is missing`);
  else if (!Array.isArray(paths) || !paths.every(isText)) errors.push(`${at}\`paths\` must be a list of paths, such as \`paths: ["/guide/**"]\``);
  else {
    if (paths.length === 0) warnings.push(`${at}\`paths\` is empty, so it shows nothing`);
    for (const p of paths) {
      const problem = pathProblem(p);
      if (problem) warnings.push(`${at}\`${p}\` matches no page: ${problem}`);
    }
  }

  const levels = LEVELS.map((l) => `\`${l}\``).join(", ");
  if (level === undefined || level === null) warnings.push(`${at}\`access_level\` is missing, so it shows nothing; use one of ${levels}`);
  else if (!isAccessLevel(level)) {
    warnings.push(`${at}\`${String(level)}\` is not an access level, so it shows nothing${didYouMean(String(level), LEVELS) || `; use one of ${levels}`}`);
  }

  checkOperations(at, policy, { errors, warnings });
  // `deny: false` switches it off. Left empty, it looks like a rule and is none.
  if ("deny" in policy && policy.deny !== false && policy.deny !== undefined) checkDeny(at, policy.deny, { errors, warnings }, unknownKeys);
}

function checkOperations(at: string, { operations, access_level: level }: Mapping, { errors, warnings }: AccessConfigFindings): void {
  if (operations === undefined || operations === null) return; // Reading only.
  const given = Array.isArray(operations) ? operations : isText(operations) ? operations.split(/[\s,]+/).filter(Boolean) : null;
  if (!given) {
    warnings.push(`${at}\`operations\` must be a list, such as \`[read]\`; nobody can write`);
    return;
  }
  const unknown = given.filter((o) => !OPERATIONS.includes(o as string));
  if (isText(operations) && unknown.length > 0 && /write|admin/.test(operations)) {
    // Text is searched for the word, so `no-write` allows writing.
    errors.push(`${at}\`operations: ${operations}\` allows changes, because it contains "${/write|admin/.exec(operations)![0]}"; write it as a list, such as \`[read]\``);
    return;
  }
  for (const o of unknown) warnings.push(`${at}\`${String(o)}\` is not an operation${didYouMean(String(o), OPERATIONS) || "; use `read`, `write` or `admin`"}`);
  const writes = given.includes("write") || given.includes("admin");
  if (writes && isAccessLevel(level) && !["content", "traverse"].includes(level)) {
    warnings.push(`${at}it allows \`write\` but not reading what is there; set \`access_level\` to \`content\` or higher`);
  }
  if (!given.includes("read") && !given.includes("admin") && level !== "none") {
    warnings.push(`${at}\`operations\` without \`read\` do not stop anyone from reading; only \`access_level\`, \`paths\` and \`deny\` do`);
  }
}

function checkDeny(at: string, deny: unknown, { errors, warnings }: AccessConfigFindings, unknownKeys: UnknownKeys): void {
  const example = "`deny: { where: { status: [private] } }`";
  if (deny === null) {
    errors.push(`${at}\`deny\` is empty, so it hides nothing; remove it or write ${example}`);
    return;
  }
  if (!isMapping(deny)) {
    errors.push(`${at}\`deny\` must hold \`where\`, such as ${example}`);
    return;
  }
  if (!("where" in deny)) {
    const typo = Object.keys(deny).some((k) => meant(k, ["where"]));
    if (typo) unknownKeys(`${at}\`deny\`: `, deny, ["where"]);
    else errors.push(`${at}\`deny\` must hold \`where\`, such as ${example}`);
    return;
  }
  for (const key of Object.keys(deny)) {
    if (key !== "where" && !NOTE.test(key)) errors.push(`${at}in \`deny\`, \`${key}\` is not used, so it hides nothing; only \`where\` is`);
  }
  if (!isMapping(deny.where)) {
    errors.push(`${at}\`deny.where\` must name fields and the values to hide, such as ${example}`);
    return;
  }
  if (Object.keys(deny.where).length === 0) warnings.push(`${at}\`deny.where\` is empty, so it hides nothing`);
  for (const [field, values] of Object.entries(deny.where)) {
    const inDeny = `${at}in \`deny\`, \`${field}\``;
    if (values === null || values === undefined) errors.push(`${inDeny} has no values`);
    else if (isMapping(values) || (Array.isArray(values) && values.some((v) => typeof v === "object" && v !== null && !(v instanceof Date)))) {
      errors.push(`${inDeny} must have a list of values, such as \`[private]\``);
    } else if (!Array.isArray(values)) warnings.push(`${inDeny} should have a list of values: \`[${String(values)}]\``);
    else if (values.length === 0) warnings.push(`${inDeny} has an empty list, so it hides nothing`);
  }
}

/** Why a path pattern can match no page at all, whatever the graph holds. */
function pathProblem(pattern: string): string | null {
  if (!pattern.startsWith("/")) return "a path must start with `/`";
  if (pattern.replace(/\/\*\*$/, "").includes("*")) return "the only pattern is `/**` at the end, for a page and everything below it";
  if (pattern !== "/" && pattern.endsWith("/")) return "a path must not end with `/`; use `/**` at the end for everything below it";
  return null;
}

/** Rules that do nothing in this graph: paths with no page, deny rules that hide none. */
export function unusedRules(config: AccessConfig, pages: Pick<SpandrelNode, "path" | "frontmatter">[]): string[] {
  const out: string[] = [];
  for (const [name, policy] of Object.entries(config.policies)) {
    if (!policy) continue;
    const at = `policy "${name}": `;
    for (const pattern of policy.paths) {
      if (pattern !== "/**" && !pathProblem(pattern) && !pages.some((p) => pathMatchesPattern(p.path, pattern))) {
        out.push(`${at}there is no page that matches \`${pattern}\``);
      }
    }
    const covered = pages.filter((p) => policy.paths.some((pattern) => pathMatchesPattern(p.path, pattern)));
    for (const [field, values] of Object.entries((policy.deny || { where: {} }).where)) {
      if ((Array.isArray(values) && values.length === 0) || covered.some((p) => deniesValue(values, p.frontmatter?.[field]))) continue;
      const shown = (Array.isArray(values) ? values : [values]).map(String).join(", ");
      out.push(`${at}there is no page with \`${field}\` set to ${shown}, so this \`deny\` hides nothing; check the spelling, also capitals`);
    }
  }
  return out;
}
