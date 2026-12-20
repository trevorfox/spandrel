/**
 * One real `ValidationWarning` for every type and subkind, taken from the code
 * that emits it (the compiler, the audit pass, the semantic detector and the
 * judges), so tests of the finding levels cannot drift from the producers.
 *
 * Everything is fictional: a small bakery.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";
import { runAuditPass } from "../src/compiler/audit-pass.js";
import { COMPILE_TIMEOUT_MS, MAX_FILE_SIZE_BYTES, compile } from "../src/compiler/compiler.js";
import type { SpandrelEdge, SpandrelNode, ValidationWarning } from "../src/compiler/types.js";
import { interpretEdgeAnswers, type EdgeReadings } from "../src/audit/judge/edges.js";
import { nodeJudge } from "../src/audit/judge/nodes.js";
import { pairJudge } from "../src/audit/judge/pairs.js";
import { EDGE_QUESTION_IDS as EQ } from "../src/audit/judge/questions/edge.js";
import {
  NODE_FIELD_CONTRADICTED_PREFIX,
  NODE_QUESTION_IDS as NQ,
  NODE_SIBLING_QUESTION_PREFIX,
} from "../src/audit/judge/questions/node.js";
import { PAIR_Q as PQ } from "../src/audit/judge/questions/pair.js";
import type { CandidatePair, JudgeGraph } from "../src/audit/judge/types.js";
import { missingLinkWarning } from "../src/audit/missing-links.js";
import type { GraphStore } from "../src/storage/graph-store.js";
import type { DecisionAnswer, DecisionRequest } from "../src/traversal/decision-provider.js";

const NOW = "2026-06-01T00:00:00Z";
const daysAgo = (n: number) => new Date(Date.parse(NOW) - n * 86_400_000).toISOString();
const words = (n: number) => Array.from({ length: n }, () => "flour").join(" ");
const CLEAR = "The shop on the corner, with everything a baker needs to know before opening it";

/** Write files into a temp directory, run `use`, and clean up. */
export async function withGraph<T>(files: Record<string, string>, use: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spandrel-findings-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    return await use(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function page(front: string, body = words(60)): string {
  return `---\n${front}\n---\n\n${body}\n`;
}

const FILES: Record<string, string> = {
  "index.md": page(`name: Bakery\ndescription: ${CLEAR}`, `${words(60)} shops recipes rules loose notes`),
  "_links/config.yaml": "enforce: true\nmin_uses: 2\ntypes:\n  owned-by: {}\n  uses: {}\n",
  // Compiler
  "loose/one.md": page(`name: One\ndescription: ${CLEAR}`),
  "notes/index.md": page(`name: Notes\ndescription: ${CLEAR}`, words(60)),
  "notes/nameless.md": page(`description: ${CLEAR}`),
  "notes/silent.md": page("name: Silent"),
  "notes/broken.md": page(`name: Broken\ndescription: ${CLEAR}\nlinks:\n  - to: /gone\n    type: uses\n    description: The page that used to hold the price list`),
  "notes/odd.md": page(`name: Odd\ndescription: ${CLEAR}\nlinks:\n  - to: /shops\n    type: rhymes-with\n    description: Both names end in the same sound`),
  "notes/garbled.md": "---\nname: [unclosed\n---\n\nText\n",
  "notes/mixed.md": page(`name: Mixed\ndescription: ${CLEAR}\nauthor: [Ana, Bo]\nlinks:\n  - to: 5`),
  "notes/huge.md": "x".repeat(MAX_FILE_SIZE_BYTES + 1),
  // Heuristics
  "shops/index.md": page(`name: Shops\ndescription: Shops — harbor, mill, and station`, `${words(60)} harbor mill station`),
  "shops/harbor.md": page(`name: Harbor\ndescription: Harbor shop\nlinks:\n  - to: /shops/mill\n    type: uses\n  - to: /shops/station\n    type: uses\n    description: uses\n  - to: /shops/mill\n    type: owned-by\n    description: yes!`),
  "shops/mill.md": page(`name: Mill\ndescription: What happens at the mill`, "TODO (auto-generated stub) [placeholder]"),
  "shops/station.md": page("name: Station\ndescription: Covers various things about the platform kiosk and its different opening hours", words(3100)),
  "shops/far/index.md": page("name: Far\ndescription: A remote stall", `${words(60)} stall`),
  "shops/far/stall.md": page(`name: Stall\ndescription: ${CLEAR}`),
  // Collection rules
  "rules/index.md": page(`name: Rules\ndescription: ${CLEAR}`, `${words(60)} Bad Stem`),
  "rules/DESIGN.md": page(
    "schema:\n  type: object\n  required: [status]\n  properties:\n    size: { enum: [small, large] }\n    seats: { type: integer }\n" +
      'graph:\n  enforce: true\n  outgoing_links:\n    owned-by: { required: true }\n    uses: { target: /recipes/ }\n  required_subcollections: [menus]\n  naming: { child_path_pattern: "^[a-z-]+$" }',
  ),
  "rules/Bad Stem/index.md": page(
    `name: Bad Stem\ndescription: ${CLEAR}\nsize: huge\nseats: many\nlinks:\n  - to: /shops/mill\n    type: uses\n    description: Flour for the morning bake comes from here\n  - to: /shops\n    type: rhymes-with\n    description: Both names end in the same sound`,
  ),
  "recipes/index.md": page(`name: Recipes\ndescription: ${CLEAR}`),
  "recipes/DESIGN.md": page("graph:\n  outgouing_links: {}"),
};

/** The bakery, compiled and audited. Its store holds every page the other warnings here are about. */
export async function withBakery<T>(use: (store: GraphStore) => Promise<T>): Promise<T> {
  return withGraph(FILES, async (dir) => {
    fs.symlinkSync(os.tmpdir(), path.join(dir, "notes/elsewhere"));
    const store = await compile(dir);
    const updated: Record<string, string> = { "/notes/odd": daysAgo(90), "/shops/harbor": daysAgo(800), "/shops/mill": daysAgo(800), "/shops/station": daysAgo(10), "/shops": daysAgo(10), "/shops/far": daysAgo(10) };
    for (const n of await store.getAllNodes()) n.updated = updated[n.path] ?? null;
    // Enough links into /shops/mill to make it a hub.
    const extra: SpandrelEdge[] = ["/", "/notes", "/recipes", "/rules"].map((from) => ({
      from, to: "/shops/mill", type: "link", linkType: "uses", description: "Flour for the morning bake comes from here",
    }));
    await store.replaceEdges([...(await store.getEdges()), ...extra]);
    await runAuditPass(store, NOW, dir);
    return use(store);
  });
}

/** The clock jumps past the limit between any two reads. */
async function timedOut(): Promise<ValidationWarning[]> {
  return withGraph({ "index.md": page(`name: Slow\ndescription: ${CLEAR}`), "slow.md": page(`name: Slow\ndescription: ${CLEAR}`) }, async (dir) => {
    let clock = 0;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => (clock += COMPILE_TIMEOUT_MS + 1));
    try {
      return (await (await compile(dir)).getWarnings()).filter((w) => w.type === "compile_timeout");
    } finally {
      spy.mockRestore();
    }
  });
}

function node(p: Partial<SpandrelNode> & { path: string; name: string }): SpandrelNode {
  return {
    description: CLEAR, nodeType: "leaf", depth: 2, parent: "/shops", children: [], content: "Open daily. Closed in June.",
    frontmatter: {}, created: null, updated: null, author: null, ...p,
  };
}

const HARBOR = node({ path: "/shops/harbor", name: "Harbor", frontmatter: { status: "open", lead: 'Ana "Flour" Poe' } });
const MILL = node({ path: "/shops/mill", name: "Mill" });
const JUDGE_GRAPH: JudgeGraph = {
  nodes: new Map([node({ path: "/shops", name: "Shops", parent: "/", children: [HARBOR.path, MILL.path] }), HARBOR, MILL].map((n) => [n.path, n])),
  edges: [],
  linkTypes: new Map([["owned-by", { stem: "owned-by" }]]),
};

/** Answers for every question in the request: `yes` for the listed ids, `no` for the rest. */
function answer(req: DecisionRequest, yes: string[]) {
  const answers: Record<string, DecisionAnswer> = {};
  for (const [id, q] of Object.entries(req.questions)) {
    const first = q.type === "choice" ? Object.keys(q.criteria)[0] : "";
    answers[id] = q.type === "choice"
      ? { type: "choice", choice: first, probabilities: { [first]: 1 } }
      : { type: "noul", probability: yes.includes(id) ? 0.95 : 0.05 };
  }
  return { answers, latencyMs: 0 };
}

function judged(): ValidationWarning[] {
  const allEdgeFindings = {
    [EQ.targetFitsType]: "no", [EQ.relationContradicted]: "yes", [EQ.saysWhy]: "no", [EQ.specific]: "no", [EQ.contradicts]: "yes",
  } as EdgeReadings;
  const edge: SpandrelEdge = { from: HARBOR.path, to: MILL.path, type: "link", linkType: "owned-by", description: "Runs it" };
  const nodeReq = nodeJudge.buildRequest(HARBOR, JUDGE_GRAPH)!;
  const askNode = (yes: string[]) => nodeJudge.interpret(HARBOR, answer(nodeReq, yes), JUDGE_GRAPH);
  const pair: CandidatePair = { a: HARBOR.path, b: MILL.path, linked: false, sources: [{ generator: "tfidf", score: 0.4 }] };
  const pairReq = pairJudge.buildRequest(pair, JUDGE_GRAPH)!;
  const askPair = (yes: string[]) => pairJudge.interpret(pair, answer(pairReq, yes), JUDGE_GRAPH);
  return [
    ...interpretEdgeAnswers(edge, allEdgeFindings, JUDGE_GRAPH),
    ...askNode([NQ.listsContents]),
    ...askNode([NQ.topicLabel]),
    ...askNode([`${NODE_SIBLING_QUESTION_PREFIX}0`, `${NODE_FIELD_CONTRADICTED_PREFIX}0`, `${NODE_FIELD_CONTRADICTED_PREFIX}1`]),
    ...askPair([PQ.sameSubject, PQ.redundant, PQ.contradict]),
    ...askPair([PQ.aRefersB, PQ.typeABFits]),
  ];
}

/** Every type and subkind Spandrel can emit, at least once each. */
export async function everyWarning(): Promise<ValidationWarning[]> {
  return [
    ...(await withBakery((store) => store.getWarnings())),
    ...(await timedOut()),
    ...judged(),
    missingLinkWarning({ source: "/shops/harbor", target: "/shops/mill", similarity: 0.82, reason: "high_similarity_no_edge" }),
    // Reported for each page up to 0.17.1; products may have it stored.
    { path: "/shops/mill", type: "staleness", subkind: "absolute", data: { days: 800 }, message: "[staleness.absolute] Not updated in 800 days (threshold 180, subkind: absolute)" },
    // Declared, but a compile error since 0.6.0, so nothing emits it today.
    { path: "/shops", type: "companion_file_lowercase", message: "Rename design.md to DESIGN.md" },
  ];
}

/** The warning as it was stored before the fields existed. */
export function messageOnly({ path, type, message, score }: ValidationWarning): ValidationWarning {
  return { path, type, message, ...(score !== undefined && { score }) };
}
