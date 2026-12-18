/**
 * System One decision provider abstraction — pluggable structured-judgment
 * adapters for guided graph traversal (`collectContext`).
 *
 * Mirrors `src/audit/embedding-provider.ts`:
 * - Minimal provider interface (`DecisionProvider`) with injectable `fetchImpl`
 *   so unit tests run deterministically with zero network calls.
 * - Default Jev adapter (`createJevProvider`) talks directly to TypeSafe AI's
 *   `POST /v1/systemone` endpoint via native `fetch` — no extra runtime SDK
 *   dependency required.
 */

export type DecisionQuestion =
  | {
      type: "noul";
      instructions: string;
      /** Optional concrete descriptions of what a yes and a no mean. */
      criteria?: { true: string; false: string };
    }
  | {
      type: "score";
      instructions: string;
      criteria: string[];
    }
  | {
      type: "choice";
      instructions: string;
      /** Option name → description. Option names are sent to the model. */
      criteria: Record<string, string>;
    };

export type DecisionAnswer =
  | {
      type: "noul";
      /** Calibrated probability in [0, 1] that the statement is true. */
      probability: number;
    }
  | {
      type: "score";
      /** Expected continuous score value returned by the model. */
      score: number;
      /** Highest-probability discrete rubric index (0-based). */
      index: number;
      /** Probability distribution aligned with `criteria` indices. */
      probabilities: number[];
      /** Model-reported confidence in [0, 1]. */
      confidence: number;
    }
  | {
      type: "choice";
      /** Highest-probability option name. */
      choice: string;
      /** Probability per option name; sums to ~1. */
      probabilities: Record<string, number>;
      /** Model-reported confidence in [0, 1] (peakedness, not correctness). */
      confidence: number;
    };

export interface DecisionRequest {
  state: unknown;
  questions: Record<string, DecisionQuestion>;
}

export interface DecisionResponse {
  answers: Record<string, DecisionAnswer>;
  latencyMs: number;
  inputTokens?: number;
}

export interface DecisionProvider {
  readonly model: string;
  decide(req: DecisionRequest): Promise<DecisionResponse>;
}

export class DecisionProviderError extends Error {
  readonly status?: number;
  constructor(message: string, opts?: { status?: number; cause?: unknown }) {
    super(message);
    this.name = "DecisionProviderError";
    this.status = opts?.status;
    if (opts?.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = opts.cause;
    }
  }
}

export interface JevProviderOptions {
  /** TypeSafe API key. Defaults to `process.env.TYPESAFE_API_KEY`. */
  apiKey?: string;
  /** Model identifier. Defaults to `process.env.SPANDREL_JEV_MODEL ?? "jev-latest"`. */
  model?: string;
  /** Override API endpoint (useful for proxies or mock servers). */
  endpoint?: string;
  /** Per-request timeout in ms. Defaults to 15_000. */
  timeoutMs?: number;
  /** Injectable `fetch` implementation for tests. Defaults to `globalThis.fetch`. */
  fetchImpl?: typeof fetch;
}

export const JEV_DEFAULT_MODEL = "jev-latest";
export const JEV_DEFAULT_ENDPOINT = "https://api.typesafe.ai/v1/systemone";
const JEV_DEFAULT_TIMEOUT_MS = 15_000;

interface RawJevResponse {
  model?: string;
  answers?: Record<string, unknown>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
  };
}

/**
 * Create a TypeSafe AI Jev-backed `DecisionProvider`.
 *
 * Authentication uses `Authorization: Bearer <apiKey>` against
 * `POST https://api.typesafe.ai/v1/systemone`.
 */
export function createJevProvider(opts?: JevProviderOptions): DecisionProvider {
  const apiKey = opts?.apiKey ?? process.env.TYPESAFE_API_KEY;
  if (!apiKey) {
    throw new DecisionProviderError(
      "Jev provider: TYPESAFE_API_KEY is not set. Pass `apiKey` explicitly or set the environment variable.",
    );
  }

  const model = opts?.model ?? process.env.SPANDREL_JEV_MODEL ?? JEV_DEFAULT_MODEL;
  const endpoint = opts?.endpoint ?? JEV_DEFAULT_ENDPOINT;
  const timeoutMs = opts?.timeoutMs ?? JEV_DEFAULT_TIMEOUT_MS;
  const doFetch: typeof fetch = opts?.fetchImpl ?? (globalThis.fetch as typeof fetch);

  return {
    model,
    async decide(req: DecisionRequest): Promise<DecisionResponse> {
      const start = Date.now();
      const questionKeys = Object.keys(req.questions);
      if (questionKeys.length === 0) {
        return { answers: {}, latencyMs: 0 };
      }

      const payload = {
        model,
        state: req.state,
        questions: req.questions,
      };

      let res: Response;
      try {
        const init: RequestInit = {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(payload),
        };
        if (timeoutMs > 0 && typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
          init.signal = AbortSignal.timeout(timeoutMs);
        }
        res = await doFetch(endpoint, init);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new DecisionProviderError(`Jev request failed: ${msg}`, { cause: err });
      }

      if (!res.ok) {
        const bodyText = await res.text().catch(() => "");
        throw new DecisionProviderError(
          `Jev API error: HTTP ${res.status} ${res.statusText}${bodyText ? `: ${bodyText.slice(0, 300)}` : ""}`,
          { status: res.status },
        );
      }

      let json: RawJevResponse;
      try {
        json = (await res.json()) as RawJevResponse;
      } catch (err) {
        throw new DecisionProviderError("Jev API error: response was not valid JSON", { cause: err });
      }

      if (!json || typeof json !== "object" || !json.answers || typeof json.answers !== "object") {
        throw new DecisionProviderError("Jev API error: response missing `answers` object");
      }

      const answers: Record<string, DecisionAnswer> = {};
      for (const key of questionKeys) {
        const q = req.questions[key];
        const raw = json.answers[key];
        if (raw === undefined || raw === null) {
          throw new DecisionProviderError(`Jev API error: missing answer for question "${key}"`);
        }
        answers[key] = parseAnswer(key, q, raw);
      }

      const inputTokens =
        typeof json.usage?.input_tokens === "number" ? json.usage.input_tokens : undefined;

      return {
        answers,
        latencyMs: Date.now() - start,
        inputTokens,
      };
    },
  };
}

function parseAnswer(key: string, question: DecisionQuestion, raw: unknown): DecisionAnswer {
  if (typeof raw !== "object" || raw === null) {
    throw new DecisionProviderError(`Jev API error: answer "${key}" is not an object`);
  }
  const obj = raw as Record<string, unknown>;

  if (question.type === "noul") {
    const val = obj.noul;
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new DecisionProviderError(
        `Jev API error: noul answer "${key}" missing numeric \`noul\` field`,
      );
    }
    return {
      type: "noul",
      probability: clamp01(val),
    };
  }

  if (question.type === "choice") {
    const options = Object.keys(question.criteria);
    const rawProbs =
      obj.probabilities && typeof obj.probabilities === "object" && !Array.isArray(obj.probabilities)
        ? (obj.probabilities as Record<string, unknown>)
        : {};
    const probabilities: Record<string, number> = {};
    for (const opt of options) {
      const v = rawProbs[opt];
      probabilities[opt] = typeof v === "number" && Number.isFinite(v) ? clamp01(v) : 0;
    }
    let choice = typeof obj.choice === "string" && options.includes(obj.choice) ? obj.choice : undefined;
    if (choice === undefined) {
      const best = options.reduce<string | undefined>(
        (acc, opt) => (acc === undefined || probabilities[opt] > probabilities[acc] ? opt : acc),
        undefined,
      );
      if (best === undefined || probabilities[best] === 0) {
        throw new DecisionProviderError(
          `Jev API error: choice answer "${key}" missing both a valid \`choice\` and \`probabilities\``,
        );
      }
      choice = best;
    }
    const confidence =
      typeof obj.confidence === "number" && Number.isFinite(obj.confidence)
        ? clamp01(obj.confidence)
        : probabilities[choice];
    return { type: "choice", choice, probabilities, confidence };
  }

  // score
  const criteriaCount = question.criteria.length;
  const probs = normalizeProbabilities(obj.probabilities, criteriaCount);
  const rawScore = typeof obj.score === "number" && Number.isFinite(obj.score) ? obj.score : undefined;
  const confidence =
    typeof obj.confidence === "number" && Number.isFinite(obj.confidence)
      ? clamp01(obj.confidence)
      : probs.length > 0
        ? Math.max(...probs)
        : 0;

  if (probs.length === 0 && rawScore === undefined) {
    throw new DecisionProviderError(
      `Jev API error: score answer "${key}" missing both \`score\` and \`probabilities\``,
    );
  }

  const index =
    probs.length > 0
      ? argmax(probs)
      : Math.max(0, Math.min(criteriaCount - 1, Math.round(rawScore!)));
  const score =
    rawScore !== undefined
      ? rawScore
      : probs.reduce((acc, p, i) => acc + p * i, 0);

  return {
    type: "score",
    score,
    index,
    probabilities: probs.length > 0 ? probs : oneHot(index, criteriaCount),
    confidence,
  };
}

/**
 * Jev's `score` response returns `probabilities` as a map keyed by integer
 * level strings (`{ "0": 0.01, "1": 0.05, ... }`). Also accept an array of
 * numbers defensively so tests and future SDK revisions work seamlessly.
 */
function normalizeProbabilities(raw: unknown, count: number): number[] {
  if (Array.isArray(raw)) {
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const v = raw[i];
      out.push(typeof v === "number" && Number.isFinite(v) ? clamp01(v) : 0);
    }
    return out;
  }
  if (raw && typeof raw === "object") {
    const map = raw as Record<string, unknown>;
    const out: number[] = [];
    let foundAny = false;
    for (let i = 0; i < count; i++) {
      const v = map[String(i)];
      if (typeof v === "number" && Number.isFinite(v)) {
        foundAny = true;
        out.push(clamp01(v));
      } else {
        out.push(0);
      }
    }
    return foundAny ? out : [];
  }
  return [];
}

function argmax(xs: number[]): number {
  let bestIdx = 0;
  let bestVal = -Infinity;
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] > bestVal) {
      bestVal = xs[i];
      bestIdx = i;
    }
  }
  return bestIdx;
}

function oneHot(index: number, count: number): number[] {
  const out = new Array<number>(count).fill(0);
  if (index >= 0 && index < count) out[index] = 1;
  return out;
}

function clamp01(n: number): number {
  if (n < 0) return 0;
  if (n > 1) return 1;
  return n;
}
