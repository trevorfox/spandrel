/**
 * Candidate pairs for the pair judge (spec section "3. Candidate pairs").
 *
 * Pure, offline and deterministic: no Jev, no I/O. Three entry points:
 *
 * - `tfidfCandidatePairs(graph, opts)` — lexical neighbours. TF-IDF over
 *   name + description + body, cosine similarity on sparse vectors, top-k
 *   neighbours per node above a minimum score.
 * - `embeddingCandidatePairs(candidates, graph)` — adapts the directed
 *   `findMissingLinks` output (`src/audit/missing-links.ts`) into unordered
 *   pairs.
 * - `mergeCandidatePairs(...lists)` — unions the generators' lists by
 *   unordered pair and records every generator's score.
 *
 * ## Why TF-IDF and not only embeddings
 *
 * Embeddings are good at "same topic" and weak at "same specific thing": two
 * pages about pricing look alike whether or not they name the same product.
 * TF-IDF rewards rare shared terms (a product name, a part number, a price),
 * which is exactly the evidence that two nodes should link or duplicate each
 * other. The two generators are complementary; the pair judge decides.
 *
 * ## Weighting
 *
 * 1. **Fields.** Each token's count is multiplied by its field weight (name
 *    3, description 2, body 1 by default): name and description are the
 *    author's own summary of the node, the body is mostly supporting text.
 * 2. **TF.** Sublinear: `1 + ln(weightedCount)` (weighted counts below 1 are
 *    kept linear), so a term repeated twenty times in a body does not swamp
 *    one in the name.
 * 3. **IDF.** Smoothed: `ln((1 + N) / (1 + df)) + 1`. Terms present in more
 *    than `maxDocFrequency` of the nodes are dropped outright (they carry no
 *    signal and dominate the cost of the inverted-index scoring).
 * 4. **Collection down-weight.** A collection is a node's top-level path
 *    segment (`/clients/acme` → `clients`). Within a collection of at least
 *    `minCollectionSize` nodes, a term's weight in a member node is multiplied
 *    by `1 - collectionPenalty × share`, where `share` is the fraction of the
 *    node's *other* collection members that also contain the term. A term
 *    every sibling shares ("client", "engagement") goes to near zero inside
 *    that collection, so siblings do not all pair with each other just for
 *    sharing their collection's vocabulary. A term unique to the node is
 *    untouched.
 * 5. Vectors are L2-normalised; cosine is a sparse dot product computed with
 *    an inverted index (cost is Σ df², not N² × vocabulary).
 *
 * ## Default minimum score
 *
 * `DEFAULT_TFIDF_MIN_SCORE = 0.12`. Tuned on the fixture graph in
 * `test/audit-judge-candidates.test.ts` and on this repo's `docs/` graph
 * (59 nodes, a small, densely hand-linked graph), using "an author already
 * linked this pair" as a rough proxy for "worth judging". On `docs/` with
 * k = 5: at ≥ 0.12, 74 pairs of which 55 (74%) are already linked; at ≥ 0.10,
 * 123 pairs, 66% linked; at ≥ 0.08, 165 pairs, 61% linked; at ≥ 0.15, only
 * 36 pairs. 0.12 is the knee: below it the pair count grows quickly while
 * the linked share falls. It is deliberately loose because the output is a
 * candidate list for a judge, not a finding, and top-k caps the volume.
 * Re-tune on a larger, mature graph before trusting it at scale: bigger
 * vocabularies spread weight thinner and push cosines down.
 */

import type { SpandrelNode } from "../../compiler/types.js";
import type { MissingLinkCandidate } from "../missing-links.js";
import type { CandidatePair, JudgeGraph } from "./types.js";

/** The parts of the graph the generators read. `JudgeGraph` satisfies it. */
export type CandidateGraph = Pick<JudgeGraph, "nodes" | "edges">;

export interface TfidfCandidateOptions {
  /** Neighbours kept per node. Default 5. */
  k?: number;
  /** Minimum cosine similarity for a neighbour. Default `DEFAULT_TFIDF_MIN_SCORE`. */
  minScore?: number;
  /** Field weights applied to raw token counts. Defaults: name 3, description 2, body 1. */
  fieldWeights?: { name?: number; description?: number; body?: number };
  /**
   * Strength of the within-collection down-weight, in `[0, 1]`. 0 disables
   * it; 1 zeroes a term every other member of the collection shares.
   * Default 0.9.
   */
  collectionPenalty?: number;
  /** Collections smaller than this are not down-weighted. Default 3. */
  minCollectionSize?: number;
  /**
   * Terms in more than this fraction of nodes are dropped. Applied only when
   * the graph has at least 10 nodes. Default 0.5.
   */
  maxDocFrequency?: number;
  /** Body characters read per node (from the start). Default 20000. */
  maxBodyChars?: number;
}

export const DEFAULT_TFIDF_K = 5;
export const DEFAULT_TFIDF_MIN_SCORE = 0.12;
const DEFAULT_FIELD_WEIGHTS = { name: 3, description: 2, body: 1 };
const DEFAULT_COLLECTION_PENALTY = 0.9;
const DEFAULT_MIN_COLLECTION_SIZE = 3;
const DEFAULT_MAX_DOC_FREQUENCY = 0.5;
const MAX_DF_MIN_NODES = 10;
const DEFAULT_MAX_BODY_CHARS = 20000;

// ---------------------------------------------------------------------------
// Tokenizing
// ---------------------------------------------------------------------------

/**
 * Small English stopword list plus markdown/graph boilerplate. Kept short on
 * purpose: IDF handles the long tail of common words.
 */
const STOPWORDS = new Set(
  (
    "a about above after again against all also am an and any are as at be because been before being below " +
    "between both but by can could did do does doing down during each either else etc few for from further " +
    "had has have having he her here hers herself him himself his how however i if in into is it its itself " +
    "just let like may me might more most must my myself no nor not now of off on once one only or other our " +
    "ours ourselves out over own per same shall she should so some such than that the their theirs them " +
    "themselves then there these they this those through thus to too under until up upon us use used uses " +
    "using very via was we were what when where whether which while who whom whose why will with within " +
    "without would yes yet you your yours yourself yourselves " +
    // markdown / web noise
    "http https www com org html md png jpg svg gif nbsp amp quot e.g i.e"
  ).split(/\s+/),
);

/**
 * Terms: runs of letters/digits, optionally joined by internal `-`, `.`, `_`
 * or `/` followed by more letters/digits. Keeps `acme-widget`, `4.99`,
 * `v2.1`, `24/7` and `x_200` whole, so product names, versions and prices
 * survive as single terms.
 */
const TERM_RE = /[\p{L}\p{N}]+(?:[-._/][\p{L}\p{N}]+)*/gu;

/** Remove markup that is not content: frontmatter-like blocks, comments, URLs, code fences' markers. */
export function stripNoise(text: string): string {
  let t = text;
  // A leading YAML block (bodies are normally already stripped; be defensive).
  t = t.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
  t = t.replace(/<!--[\s\S]*?-->/g, " ");
  // Markdown links/images: keep the visible text, drop the target.
  t = t.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
  // Reference-style link definitions: `[id]: http://...`
  t = t.replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, " ");
  // Bare URLs and HTML tags.
  t = t.replace(/\b(?:https?|ftp):\/\/\S+/gi, " ");
  t = t.replace(/<\/?[a-zA-Z][^>]*>/g, " ");
  // Fence markers (the code inside is kept: identifiers can be meaningful).
  t = t.replace(/^\s*(```|~~~).*$/gm, " ");
  return t;
}

/** Tokenize one text field: lowercase, noise stripped, stopwords and bare single letters dropped. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  const lower = stripNoise(text).toLowerCase();
  for (const m of lower.matchAll(TERM_RE)) {
    const tok = m[0];
    if (tok.length === 1 && !/\p{N}/u.test(tok)) continue;
    if (STOPWORDS.has(tok)) continue;
    out.push(tok);
  }
  return out;
}

/** Top-level path segment: `/clients/acme` → `clients`, `/` → `""`. */
export function collectionOf(path: string): string {
  const seg = path.split("/").filter(Boolean)[0];
  return seg ?? "";
}

// ---------------------------------------------------------------------------
// TF-IDF generator
// ---------------------------------------------------------------------------

/** Sparse vector: parallel arrays of term ids and weights. */
interface SparseVec {
  terms: Int32Array;
  weights: Float64Array;
}

function isCandidateNode(n: SpandrelNode): boolean {
  return n.kind !== "document";
}

/** `"a\u0000b"` with `a < b`. */
function pairKey(x: string, y: string): string {
  return x < y ? `${x}\u0000${y}` : `${y}\u0000${x}`;
}

/** Unordered set of node pairs joined by a `link`-type edge. */
function linkEdgePairs(graph: CandidateGraph): Set<string> {
  const s = new Set<string>();
  for (const e of graph.edges) {
    if (e.type === "link" && e.from !== e.to) s.add(pairKey(e.from, e.to));
  }
  return s;
}

/** True when one path is an ancestor of the other (paths are addresses). */
export function onSameBranch(a: string, b: string): boolean {
  const under = (x: string, y: string) => y === "/" || x.startsWith(y + "/");
  return a !== b && (under(a, b) || under(b, a));
}

/**
 * Pairs already joined: by a `link` edge, or because one is an ancestor of
 * the other. A reader reaches a page's ancestors by walking up, so a link
 * suggestion between them is noise (on a 288-node graph, 95 of 357 judged
 * missing links were such pairs, mostly parent and child).
 */
function linkedPairs(graph: CandidateGraph): { has(key: string): boolean } {
  const edges = linkEdgePairs(graph);
  return { has: (key) => edges.has(key) || onSameBranch(...(key.split("\u0000") as [string, string])) };
}

/**
 * Lexical candidate pairs. See the module comment for the weighting.
 *
 * Returns unordered pairs (`a < b`), each with one `tfidf` source carrying the
 * cosine score, and `linked` set when a `link`-type edge joins the two in
 * either direction (linked pairs are kept: the pair judge still checks them
 * for duplication and conflict). A pair is kept when either node has the
 * other among its top-k. Output is sorted by `a`, then `b`.
 */
export function tfidfCandidatePairs(graph: CandidateGraph, opts: TfidfCandidateOptions = {}): CandidatePair[] {
  const k = opts.k ?? DEFAULT_TFIDF_K;
  const minScore = opts.minScore ?? DEFAULT_TFIDF_MIN_SCORE;
  const fw = { ...DEFAULT_FIELD_WEIGHTS, ...(opts.fieldWeights ?? {}) };
  const penalty = clamp01(opts.collectionPenalty ?? DEFAULT_COLLECTION_PENALTY);
  const minCollectionSize = opts.minCollectionSize ?? DEFAULT_MIN_COLLECTION_SIZE;
  const maxDf = opts.maxDocFrequency ?? DEFAULT_MAX_DOC_FREQUENCY;
  const maxBodyChars = opts.maxBodyChars ?? DEFAULT_MAX_BODY_CHARS;
  if (k <= 0) return [];

  // Stable order: sorted paths make every tie-break deterministic.
  const nodes = [...graph.nodes.values()].filter(isCandidateNode).sort((x, y) => cmp(x.path, y.path));
  const N = nodes.length;
  if (N < 2) return [];

  // 1. Weighted term counts per node, term ids interned.
  const termIds = new Map<string, number>();
  const counts: Array<Map<number, number>> = nodes.map((n) => {
    const c = new Map<number, number>();
    const add = (text: string, w: number) => {
      if (!text || w <= 0) return;
      for (const tok of tokenize(text)) {
        let id = termIds.get(tok);
        if (id === undefined) {
          id = termIds.size;
          termIds.set(tok, id);
        }
        c.set(id, (c.get(id) ?? 0) + w);
      }
    };
    add(n.name ?? "", fw.name);
    add(n.description ?? "", fw.description);
    add((n.content ?? "").slice(0, maxBodyChars), fw.body);
    return c;
  });
  const V = termIds.size;

  // 2. Document frequency, global and per collection.
  const df = new Int32Array(V);
  const collections = nodes.map((n) => collectionOf(n.path));
  const collectionSize = new Map<string, number>();
  const collectionDf = new Map<string, Map<number, number>>();
  for (let i = 0; i < N; i++) {
    const col = collections[i];
    collectionSize.set(col, (collectionSize.get(col) ?? 0) + 1);
    let cdf = collectionDf.get(col);
    if (!cdf) collectionDf.set(col, (cdf = new Map()));
    for (const t of counts[i].keys()) {
      df[t]++;
      cdf.set(t, (cdf.get(t) ?? 0) + 1);
    }
  }
  const dfCap = N >= MAX_DF_MIN_NODES ? maxDf * N : Infinity;
  const idf = new Float64Array(V);
  for (let t = 0; t < V; t++) idf[t] = Math.log((1 + N) / (1 + df[t])) + 1;

  // 3. Weighted, collection-adjusted, L2-normalised sparse vectors.
  const vecs: SparseVec[] = counts.map((c, i) => {
    const col = collections[i];
    const size = collectionSize.get(col) ?? 1;
    const cdf = collectionDf.get(col)!;
    const applyPenalty = penalty > 0 && size >= minCollectionSize;
    const entries: Array<[number, number]> = [];
    for (const [t, raw] of c) {
      if (df[t] > dfCap) continue;
      const tf = raw > 1 ? 1 + Math.log(raw) : raw;
      let w = tf * idf[t];
      if (applyPenalty) {
        const share = ((cdf.get(t) ?? 1) - 1) / (size - 1);
        w *= 1 - penalty * share;
      }
      if (w > 0) entries.push([t, w]);
    }
    entries.sort((x, y) => x[0] - y[0]);
    let norm = 0;
    for (const [, w] of entries) norm += w * w;
    norm = Math.sqrt(norm);
    const terms = new Int32Array(entries.length);
    const weights = new Float64Array(entries.length);
    entries.forEach(([t, w], j) => {
      terms[j] = t;
      weights[j] = norm > 0 ? w / norm : 0;
    });
    return { terms, weights };
  });

  // 4. Inverted index (CSR layout): term t's postings are
  //    postDoc/postW[start[t] .. start[t+1]).
  const start = new Int32Array(V + 1);
  for (const v of vecs) for (let j = 0; j < v.terms.length; j++) start[v.terms[j] + 1]++;
  for (let t = 0; t < V; t++) start[t + 1] += start[t];
  const fill = start.slice(0, V);
  const postDoc = new Int32Array(start[V]);
  const postW = new Float64Array(start[V]);
  for (let i = 0; i < N; i++) {
    const v = vecs[i];
    for (let j = 0; j < v.terms.length; j++) {
      const at = fill[v.terms[j]]++;
      postDoc[at] = i;
      postW[at] = v.weights[j];
    }
  }

  // 5. Per node: accumulate dot products, keep top-k above minScore.
  const linked = linkedPairs(graph);
  const pairs = new Map<string, CandidatePair>();
  const scores = new Float64Array(N);
  const touched = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const v = vecs[i];
    let nTouched = 0;
    for (let j = 0; j < v.terms.length; j++) {
      const t = v.terms[j];
      const wi = v.weights[j];
      const end = start[t + 1];
      for (let p = start[t]; p < end; p++) {
        const d = postDoc[p];
        if (scores[d] === 0) touched[nTouched++] = d;
        scores[d] += wi * postW[p];
      }
    }
    scores[i] = 0; // self
    const neighbours: Array<{ d: number; s: number }> = [];
    for (let q = 0; q < nTouched; q++) {
      const d = touched[q];
      if (d === i) continue;
      // Round away float noise so ties (and the output) are platform-stable.
      const s = Math.min(1, round6(scores[d]));
      if (s >= minScore) neighbours.push({ d, s });
      scores[d] = 0;
    }
    neighbours.sort((x, y) => y.s - x.s || x.d - y.d);
    for (const { d, s } of neighbours.slice(0, k)) {
      const pa = nodes[i].path;
      const pb = nodes[d].path;
      const key = pairKey(pa, pb);
      if (pairs.has(key)) continue; // cosine is symmetric: same score both ways
      const [a, b] = pa < pb ? [pa, pb] : [pb, pa];
      pairs.set(key, { a, b, sources: [{ generator: "tfidf", score: s }], linked: linked.has(key) });
    }
  }

  return [...pairs.values()].sort(comparePairs);
}

// ---------------------------------------------------------------------------
// Embedding adapter
// ---------------------------------------------------------------------------

/**
 * Adapt directed `findMissingLinks` candidates into unordered pairs.
 *
 * Both directions of one pair collapse into one `CandidatePair` whose
 * `embedding` score is the higher of the two similarities (they are normally
 * equal). Self-pairs, pairs naming a node absent from the graph, and pairs
 * touching a `document` node are dropped, matching the TF-IDF generator's
 * universe. `linked` is recomputed from the graph in both directions:
 * `findMissingLinks` only suppresses the direction it checked.
 */
export function embeddingCandidatePairs(candidates: MissingLinkCandidate[], graph: CandidateGraph): CandidatePair[] {
  const linked = linkedPairs(graph);
  const pairs = new Map<string, CandidatePair>();
  for (const c of candidates) {
    if (c.source === c.target) continue;
    const ns = graph.nodes.get(c.source);
    const nt = graph.nodes.get(c.target);
    if (!ns || !nt || !isCandidateNode(ns) || !isCandidateNode(nt)) continue;
    const key = pairKey(c.source, c.target);
    const score = round6(c.similarity);
    const existing = pairs.get(key);
    if (existing) {
      existing.sources[0].score = Math.max(existing.sources[0].score, score);
      continue;
    }
    const [a, b] = c.source < c.target ? [c.source, c.target] : [c.target, c.source];
    pairs.set(key, { a, b, sources: [{ generator: "embedding", score }], linked: linked.has(key) });
  }
  return [...pairs.values()].sort(comparePairs);
}

// ---------------------------------------------------------------------------
// Merge
// ---------------------------------------------------------------------------

/**
 * Union candidate lists by unordered pair. Each generator appears at most once
 * in a merged pair's `sources` (highest score kept), sources are ordered by
 * generator name, `linked` is true if any input said so, and pairs given as
 * `b < a` are normalised to `a < b`. Output is sorted by `a`, then `b`, so the
 * result is independent of argument order. Inputs are not mutated.
 */
export function mergeCandidatePairs(...lists: CandidatePair[][]): CandidatePair[] {
  const merged = new Map<string, { a: string; b: string; scores: Map<CandidatePair["sources"][number]["generator"], number>; linked: boolean }>();
  for (const list of lists) {
    for (const p of list) {
      if (p.a === p.b) continue;
      const key = pairKey(p.a, p.b);
      let m = merged.get(key);
      if (!m) {
        const [a, b] = p.a < p.b ? [p.a, p.b] : [p.b, p.a];
        merged.set(key, (m = { a, b, scores: new Map(), linked: false }));
      }
      m.linked ||= p.linked;
      for (const s of p.sources) {
        const prev = m.scores.get(s.generator);
        if (prev === undefined || s.score > prev) m.scores.set(s.generator, s.score);
      }
    }
  }
  return [...merged.values()]
    .map((m) => ({
      a: m.a,
      b: m.b,
      sources: [...m.scores.entries()]
        .sort((x, y) => cmp(x[0], y[0]))
        .map(([generator, score]) => ({ generator, score })),
      linked: m.linked,
    }))
    .sort(comparePairs);
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function cmp(x: string, y: string): number {
  return x < y ? -1 : x > y ? 1 : 0;
}

function comparePairs(x: CandidatePair, y: CandidatePair): number {
  return cmp(x.a, y.a) || cmp(x.b, y.b);
}

function round6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}
