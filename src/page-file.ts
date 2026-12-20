/**
 * A page's file: fields between two `---` lines, then the text.
 *
 * Every reader and writer of pages uses this, and nothing else in Spandrel may
 * call gray-matter. It picks a parser by the word after the first `---`, and for
 * `js` it runs the header as a program. Here only its YAML parser and writer are
 * used, never its own choice. They stay because they are js-yaml 3: version 4
 * reads some values differently and writes other bytes.
 */
import matter from "gray-matter";
import { parseSafely, UnsafeDataError } from "./safe-data.js";

const yaml = (matter as unknown as { engines: { yaml: { parse(text: string): unknown; stringify(data: object): string } } }).engines.yaml;

/** The only kinds of header there are. A Map, so that no name reaches `Object.prototype`. */
const PARSERS = new Map<string, (text: string) => unknown>([
  ["", yaml.parse],
  ["yaml", yaml.parse],
  ["yml", yaml.parse],
  ["json", (text) => JSON.parse(text)],
]);

export interface PageFile {
  data: Record<string, unknown>;
  content: string;
}

const isBlank = (header: string) => header.split("\n").every((line) => /^(#|$)/.test(line.trim()));

/**
 * Reads a page. Throws when it has a header that cannot be used. Such a page
 * must be left out: without its fields, rules on fields could not hide it.
 */
export function parsePage(raw: string): PageFile {
  const text = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  if (!text.startsWith("---") || text[3] === "-") return { data: {}, content: text };

  const lineEnd = text.indexOf("\n", 3);
  const kind = text.slice(3, lineEnd < 0 ? undefined : lineEnd).trim();
  const parse = PARSERS.get(kind.toLowerCase());
  if (!parse) {
    throw new UnsafeDataError(`its first line marks the header as ${JSON.stringify(kind.slice(0, 20))}; only YAML and JSON can be used`);
  }
  const rest = lineEnd < 0 ? "" : text.slice(lineEnd);
  const close = rest.indexOf("\n---");
  const header = close < 0 ? rest : rest.slice(0, close);
  const content = close < 0 ? "" : rest.slice(close + 4).replace(/^\r?\n?/, "");

  const data = isBlank(header) ? {} : (parseSafely(header, parse) ?? {});
  if (Object.getPrototypeOf(data) !== Object.prototype) {
    throw new UnsafeDataError("its header is not a list of names and values. If its first line is meant as a divider, put an empty line above it");
  }
  return { data: data as Record<string, unknown>, content };
}

/** The file for a page. The body is text: a `---` in it starts no header. */
export function stringifyPage(body: string, data: Record<string, unknown>): string {
  const fields = yaml.stringify({ ...data }).trim();
  const text = body.startsWith("\n") ? body : `\n${body}`;
  return (fields === "{}" ? "" : `---\n${fields}\n---\n`) + (text.endsWith("\n") ? text : `${text}\n`);
}
