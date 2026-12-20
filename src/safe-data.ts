/**
 * YAML, JSON and patterns from files someone else may have written. They can
 * be small and still take forever: aliases of aliases grow without end, a value
 * can hold itself, and a pattern can try every way to match.
 */
import { createRequire } from "node:module";
import vm from "node:vm";

const yaml = createRequire(import.meta.url)("js-yaml") as { load(text: string): unknown };

/** Far more than a page or config needs, and little enough for code that walks a value by calling itself. */
const MAX_DEPTH = 100;
/** What aliases may add to the size of the text. */
const MAX_REPEATED = 1_000_000;
const TIME_LIMIT_MS = 5_000;

/** A file that is refused. `reason` is in plain words and quotes nothing from the file. */
export class UnsafeDataError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

let timed: { run: vm.Script; context: { work?: () => unknown } } | undefined;

/** Runs `work` and stops it when it takes too long, also inside one pattern match. Not for nesting. */
export function withTimeLimit<T>(work: () => T, ms = TIME_LIMIT_MS): T {
  timed ??= { run: new vm.Script("work()"), context: vm.createContext({}) };
  timed.context.work = work;
  try {
    return timed.run.runInContext(timed.context, { timeout: ms }) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") throw new UnsafeDataError("it took too long to read");
    throw err;
  } finally {
    timed.context.work = undefined;
  }
}

/** Throws if a value is too deep, or much larger than the text it was read from. */
function checkSize(value: unknown, textLength: number): void {
  let left = 2 * textLength + MAX_REPEATED;
  const visit = (v: unknown, depth: number): void => {
    left -= typeof v === "string" ? v.length + 1 : 1;
    if (left < 0) throw new UnsafeDataError("its aliases make it too large");
    if (typeof v !== "object" || v === null || v instanceof Date || ArrayBuffer.isView(v)) return;
    if (depth >= MAX_DEPTH) throw new UnsafeDataError("it is nested too deeply, or refers to itself");
    if (Array.isArray(v)) {
      for (const item of v) visit(item, depth + 1);
      return;
    }
    for (const [key, item] of Object.entries(v)) {
      left -= key.length;
      visit(item, depth + 1);
    }
  };
  visit(value, 0);
}

/** Parses `text`, and refuses what would hang or overflow the code that reads the result. */
export function parseSafely(text: string, parse: (text: string) => unknown): unknown {
  return withTimeLimit(() => {
    const value = parse(text);
    checkSize(value, text.length);
    return value;
  });
}

/**
 * Reads a YAML config file. js-yaml's `load` makes plain values only; tags such
 * as `!!js/function` are an error.
 */
export function loadYaml(text: string): unknown {
  return parseSafely(text, (t) => yaml.load(t));
}
