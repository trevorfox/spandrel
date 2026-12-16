import { describe, it, expect } from "vitest";
import { parseMcpArgs, resolveMcpDecisionProvider } from "../src/cli-mcp.js";

describe("parseMcpArgs", () => {
  it("defaults to cwd with Jev off", () => {
    expect(parseMcpArgs([], "/cwd")).toEqual({ rootDir: "/cwd", jev: false, jevModel: undefined });
  });

  it("reads the root on either side of the flags", () => {
    expect(parseMcpArgs(["/kb", "--jev"]).rootDir).toBe("/kb");
    expect(parseMcpArgs(["--jev", "--jev-model", "m1", "/kb"])).toEqual({
      rootDir: "/kb",
      jev: true,
      jevModel: "m1",
    });
    expect(parseMcpArgs(["--jev", "--jev-model=m2"]).jevModel).toBe("m2");
  });
});

describe("resolveMcpDecisionProvider", () => {
  const key = { TYPESAFE_API_KEY: "ts_secret" };

  it("stays off when a key is present but --jev is not", () => {
    const logs: string[] = [];
    expect(resolveMcpDecisionProvider({ jev: false }, key, (m) => logs.push(m))).toBeUndefined();
    expect(logs).toEqual([]);
  });

  it("warns and stays off when --jev has no key", () => {
    const logs: string[] = [];
    expect(resolveMcpDecisionProvider({ jev: true }, {}, (m) => logs.push(m))).toBeUndefined();
    expect(logs.join()).toMatch(/TYPESAFE_API_KEY/);
  });

  it("does not let --jev-model opt in on its own", () => {
    const logs: string[] = [];
    expect(
      resolveMcpDecisionProvider({ jev: false, jevModel: "m1" }, key, (m) => logs.push(m)),
    ).toBeUndefined();
    expect(logs.join()).toMatch(/without --jev/);
  });

  it("builds the provider when opted in, without logging the key", () => {
    const logs: string[] = [];
    const provider = resolveMcpDecisionProvider({ jev: true, jevModel: "m1" }, key, (m) => logs.push(m));
    expect(provider?.model).toBe("m1");
    expect(logs.join()).not.toContain("ts_secret");
  });
});
