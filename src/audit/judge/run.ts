/**
 * Generic runner for `ObjectJudge`s: one Jev request per object, bounded
 * concurrency, failures collected (never silently read as "no").
 */

import type { ValidationWarning } from "../../compiler/types.js";
import type { JudgeFailure, JudgeGraph, JudgeRunOptions, JudgeRunResult, ObjectJudge } from "./types.js";

const DEFAULT_CONCURRENCY = 8;

export async function runJudge<O>(
  judge: ObjectJudge<O>,
  objects: Iterable<O>,
  graph: JudgeGraph,
  opts: JudgeRunOptions,
): Promise<JudgeRunResult> {
  const work: Array<{ obj: O; id: string }> = [];
  for (const obj of objects) work.push({ obj, id: judge.objectId(obj) });

  const warnings: ValidationWarning[] = [];
  const failures: JudgeFailure[] = [];
  let requests = 0;
  let inputTokens = 0;
  let heldByAccess = 0;

  await mapWithConcurrency(work, opts.concurrency ?? DEFAULT_CONCURRENCY, async ({ obj, id }) => {
    const req = judge.buildRequest(obj, graph);
    if (req === null || Object.keys(req.questions).length === 0) return;
    opts.onRequest?.(judge.kind, id, req);
    requests++;
    try {
      const res = await opts.provider.decide(req);
      inputTokens += res.inputTokens ?? 0;
      warnings.push(...judge.interpret(obj, res, graph));
      heldByAccess += judge.heldByAccess?.(obj, res, graph) ?? 0;
    } catch (err) {
      failures.push({ judge: judge.kind, objectId: id, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Deterministic output order regardless of completion order.
  warnings.sort((x, y) => x.path.localeCompare(y.path) || x.message.localeCompare(y.message));
  failures.sort((x, y) => x.objectId.localeCompare(y.objectId));
  return { warnings, failures, requests, inputTokens, heldByAccess };
}

export async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/** Noul reading shared by every judge: yes / no / unsettled. */
export type NoulReading = "yes" | "no" | "unsettled";

export const DEFAULT_NOUL_YES = 0.7;
export const DEFAULT_NOUL_NO = 0.3;

export function readNoul(p: number, yes = DEFAULT_NOUL_YES, no = DEFAULT_NOUL_NO): NoulReading {
  if (p >= yes) return "yes";
  if (p <= no) return "no";
  return "unsettled";
}
