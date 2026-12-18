import { describe, it, expect } from "vitest";
import { fitPack } from "../src/traversal/fit-pack.js";
import type { ContextPack } from "../src/traversal/collect-context.js";

const size = (p: ContextPack) => JSON.stringify(p).length;

function makePack(
  nodes: number,
  bodyChars: number,
  edges: number,
  inspected: number,
  incomingPerNode = 0,
): ContextPack {
  return {
    goal: "g",
    start: ["/"],
    nodes: Array.from({ length: nodes }, (_, i) => ({
      path: `/n${i}`,
      name: `N${i}`,
      description: "d",
      content: "x".repeat(bodyChars),
      confidence: 1 - i / 100,
      incoming: {
        total: incomingPerNode,
        links: Array.from({ length: incomingPerNode }, (_, j) => ({
          from: `/src${j}`,
          linkType: "uses",
          description: "z".repeat(80),
        })),
      },
    })),
    edges: Array.from({ length: edges }, (_, i) => ({
      from: `/e${i}`,
      to: "/n0",
      linkType: "uses",
      description: "y".repeat(80),
    })),
    edgesOmitted: 0,
    runnerUps: [],
    coverage: {
      hopsRun: 1,
      nodesInspected: inspected,
      inspectedOmitted: 0,
      frontierDropped: 0,
      jevCalls: 1,
      stoppedReason: "done",
      bodyTriageRan: false,
      bySource: [
        {
          source: "/",
          inspected: Array.from({ length: inspected }, (_, i) => `/c${i}`),
        },
      ],
    },
  };
}

const JSON_ = (p: ContextPack) => JSON.stringify(p);

describe("fitPack", () => {
  it("leaves a pack that fits unchanged", () => {
    const pack = makePack(2, 100, 5, 5);
    expect(fitPack(pack, JSON_, 10_000)).toEqual(pack);
  });

  it("trims coverage and edges before any node, and counts the cuts", () => {
    const pack = makePack(3, 1_000, 60, 50);
    const out = fitPack(pack, JSON_, 9_000);
    expect(size(out)).toBeLessThanOrEqual(9_000);
    expect(out.nodes).toHaveLength(3);
    expect(out.edges.length + out.edgesOmitted).toBe(60);
    expect(out.coverage.bySource[0].inspected.length + out.coverage.inspectedOmitted).toBe(50);
    expect(pack.edges).toHaveLength(60); // input untouched
  });

  it("demotes the weakest nodes to runner-ups without their bodies", () => {
    const out = fitPack(makePack(5, 3_000, 0, 0), JSON_, 8_000);
    expect(size(out)).toBeLessThanOrEqual(8_000);
    expect(out.nodes.map((n) => n.path)).toEqual(["/n0", "/n1"]);
    expect(out.runnerUps.map((r) => r.path)).toEqual(["/n2", "/n3", "/n4"]);
    expect(out.runnerUps[0]).not.toHaveProperty("content");
    expect(out.runnerUps[0]).not.toHaveProperty("incoming");
  });

  it("shortens incoming lists, weakest node first, before dropping a node", () => {
    const pack = makePack(3, 1_000, 0, 0, 15);
    const out = fitPack(pack, JSON_, 6_500);
    expect(size(out)).toBeLessThanOrEqual(6_500);
    expect(out.nodes).toHaveLength(3);
    const last = out.nodes[2].incoming;
    expect(last.links.length).toBeLessThan(15);
    expect(last.total).toBe(15);
    expect(last.more).toBe("get_references('/n2', 'incoming')");
    expect(out.nodes[0].incoming.links.length).toBeGreaterThanOrEqual(last.links.length);
    expect(pack.nodes[2].incoming.links).toHaveLength(15); // input untouched
  });

  it("cuts a single oversized body, including one full of escaped characters", () => {
    for (const ch of ["x", "\n", '"']) {
      const pack = makePack(1, 0, 60, 50);
      pack.nodes[0].content = ch.repeat(100_000);
      const out = fitPack(pack, JSON_, 5_000);
      expect(size(out)).toBeLessThanOrEqual(5_000);
      expect(out.nodes[0].content).toContain("Use get_content");
      expect(size(out)).toBeGreaterThan(4_000); // trimmed to fit, not emptied
    }
  });
});
