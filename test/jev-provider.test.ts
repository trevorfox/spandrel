import { describe, it, expect, vi } from "vitest";
import {
  createJevProvider,
  DecisionProviderError,
  JEV_DEFAULT_ENDPOINT,
  JEV_DEFAULT_MODEL,
} from "../src/traversal/decision-provider.js";

function jsonResponse(body: unknown, status = 200, statusText = "OK"): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { "Content-Type": "application/json" },
  });
}

describe("createJevProvider", () => {
  it("throws when apiKey is missing and TYPESAFE_API_KEY is unset", () => {
    const prev = process.env.TYPESAFE_API_KEY;
    delete process.env.TYPESAFE_API_KEY;
    try {
      expect(() => createJevProvider()).toThrow(DecisionProviderError);
      expect(() => createJevProvider()).toThrow(/TYPESAFE_API_KEY/);
    } finally {
      if (prev !== undefined) process.env.TYPESAFE_API_KEY = prev;
    }
  });

  it("sends Bearer auth, model, state, and questions and normalizes noul + score responses", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;

    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      capturedUrl = String(input);
      capturedInit = init;
      return jsonResponse({
        model: "jev-latest",
        answers: {
          open_0: { type: "noul", noul: 0.87 },
          body_0: {
            type: "score",
            score: 2.6,
            confidence: 0.78,
            probabilities: { "0": 0.02, "1": 0.08, "2": 0.30, "3": 0.60 },
          },
        },
        usage: { input_tokens: 412, output_tokens: 4 },
      });
    });

    const provider = createJevProvider({
      apiKey: "ts_test_key",
      fetchImpl: mockFetch,
    });

    expect(provider.model).toBe(JEV_DEFAULT_MODEL);

    const res = await provider.decide({
      state: { goal: "Find lead", frontier: [{ path: "/clients/acme" }] },
      questions: {
        open_0: { type: "noul", instructions: "Should we open /clients/acme?" },
        body_0: {
          type: "score",
          instructions: "Rate relevance",
          criteria: ["Irrelevant", "Tangential", "Supporting", "Load-bearing"],
        },
      },
    });

    expect(capturedUrl).toBe(JEV_DEFAULT_ENDPOINT);
    expect(capturedInit?.method).toBe("POST");
    const headers = capturedInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer ts_test_key");
    expect(headers["Content-Type"]).toBe("application/json");

    const parsedBody = JSON.parse(String(capturedInit?.body));
    expect(parsedBody.model).toBe("jev-latest");
    expect(parsedBody.questions.open_0.type).toBe("noul");
    expect(parsedBody.questions.body_0.criteria).toHaveLength(4);

    expect(res.inputTokens).toBe(412);
    expect(res.answers.open_0).toEqual({ type: "noul", probability: 0.87 });
    expect(res.answers.body_0).toEqual({
      type: "score",
      score: 2.6,
      index: 3,
      probabilities: [0.02, 0.08, 0.3, 0.6],
      confidence: 0.78,
    });
  });

  it("also accepts array-form probabilities on score responses", async () => {
    const mockFetch: typeof fetch = vi.fn(async () =>
      jsonResponse({
        answers: {
          q1: {
            type: "score",
            score: 1.9,
            confidence: 0.7,
            probabilities: [0.1, 0.2, 0.7],
          },
        },
      }),
    );

    const provider = createJevProvider({ apiKey: "k", fetchImpl: mockFetch });
    const res = await provider.decide({
      state: "x",
      questions: { q1: { type: "score", instructions: "rate", criteria: ["low", "mid", "high"] } },
    });
    expect(res.answers.q1).toEqual({
      type: "score",
      score: 1.9,
      index: 2,
      probabilities: [0.1, 0.2, 0.7],
      confidence: 0.7,
    });
  });

  it("parses choice answers keyed by option name", async () => {
    const mockFetch: typeof fetch = vi.fn(async () =>
      jsonResponse({
        answers: {
          pick: {
            type: "choice",
            choice: "/docs/b",
            confidence: 0.6,
            probabilities: { "/docs/a": 0.2, "/docs/b": 0.8 },
          },
        },
      }),
    );

    const provider = createJevProvider({ apiKey: "k", fetchImpl: mockFetch });
    const res = await provider.decide({
      state: { goal: "g" },
      questions: {
        pick: { type: "choice", instructions: "which?", criteria: { "/docs/a": { name: "A" }, "/docs/b": { name: "B" } } },
      },
    });
    expect(res.answers.pick).toEqual({
      type: "choice",
      choice: "/docs/b",
      probabilities: { "/docs/a": 0.2, "/docs/b": 0.8 },
    });
  });

  it("short-circuits without calling fetch when questions is empty", async () => {
    const mockFetch = vi.fn();
    const provider = createJevProvider({ apiKey: "k", fetchImpl: mockFetch as unknown as typeof fetch });
    const res = await provider.decide({ state: {}, questions: {} });
    expect(res.answers).toEqual({});
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("throws DecisionProviderError with status on HTTP error", async () => {
    const mockFetch: typeof fetch = vi.fn(async () =>
      new Response("rate limited", { status: 429, statusText: "Too Many Requests" }),
    );
    const provider = createJevProvider({ apiKey: "k", fetchImpl: mockFetch });

    await expect(
      provider.decide({
        state: {},
        questions: { q: { type: "noul", instructions: "yes?" } },
      }),
    ).rejects.toThrow(/HTTP 429/);
  });

  it("throws DecisionProviderError on malformed JSON or missing answers", async () => {
    const badJsonFetch: typeof fetch = vi.fn(async () => new Response("{bad", { status: 200 }));
    const p1 = createJevProvider({ apiKey: "k", fetchImpl: badJsonFetch });
    await expect(
      p1.decide({ state: {}, questions: { q: { type: "noul", instructions: "?" } } }),
    ).rejects.toThrow(/not valid JSON/);

    const missingAnsFetch: typeof fetch = vi.fn(async () =>
      jsonResponse({ answers: {} }),
    );
    const p2 = createJevProvider({ apiKey: "k", fetchImpl: missingAnsFetch });
    await expect(
      p2.decide({ state: {}, questions: { q: { type: "noul", instructions: "?" } } }),
    ).rejects.toThrow(/missing answer for question "q"/);
  });

  it("throws DecisionProviderError on network error", async () => {
    const failFetch: typeof fetch = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const provider = createJevProvider({ apiKey: "k", fetchImpl: failFetch });
    await expect(
      provider.decide({ state: {}, questions: { q: { type: "noul", instructions: "?" } } }),
    ).rejects.toThrow(/ECONNREFUSED/);
  });
  it("normalizes choice answers and falls back to argmax when `choice` is absent", async () => {
    const fetchImpl: typeof fetch = vi.fn(async () =>
      jsonResponse({
        answers: {
          picked: {
            type: "choice",
            choice: "owns",
            confidence: 0.9,
            probabilities: { owns: 0.9, "depends-on": 0.1 },
          },
          derived: { type: "choice", probabilities: { owns: 0.2, "depends-on": 0.8 } },
        },
      }),
    );
    const provider = createJevProvider({ apiKey: "k", fetchImpl });
    const criteria = { owns: "A is responsible for B.", "depends-on": "A needs B to work." };
    const res = await provider.decide({
      state: {},
      questions: {
        picked: { type: "choice", instructions: "Which?", criteria },
        derived: { type: "choice", instructions: "Which?", criteria },
      },
    });
    expect(res.answers.picked).toEqual({
      type: "choice",
      choice: "owns",
      probabilities: { owns: 0.9, "depends-on": 0.1 },
    });
    expect(res.answers.derived).toMatchObject({ type: "choice", choice: "depends-on" });
  });

  it("rejects a choice answer with no usable choice or probabilities", async () => {
    const fetchImpl: typeof fetch = vi.fn(async () =>
      jsonResponse({ answers: { q: { type: "choice", choice: "not-an-option" } } }),
    );
    const provider = createJevProvider({ apiKey: "k", fetchImpl });
    await expect(
      provider.decide({
        state: {},
        questions: { q: { type: "choice", instructions: "?", criteria: { a: "x", b: "y" } } },
      }),
    ).rejects.toThrow(/choice answer "q"/);
  });
});
