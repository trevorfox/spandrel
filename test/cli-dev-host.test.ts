import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  DEFAULT_DEV_HOST,
  isLoopbackHost,
  listenDevServer,
  parseDevArgs,
} from "../src/cli-dev.js";

describe("spandrel dev — listen address", () => {
  let server: Server | null = null;
  afterEach(async () => {
    if (server) await new Promise<void>((r) => server!.close(() => r()));
    server = null;
  });

  it("binds 127.0.0.1 by default", async () => {
    expect(DEFAULT_DEV_HOST).toBe("127.0.0.1");
    server = createServer((_req, res) => res.end("ok"));
    const { host } = await listenDevServer(server, { port: 0, host: parseDevArgs(["dev", "./kb"]).host });
    const addr = server.address() as AddressInfo;
    expect(addr.address).toBe("127.0.0.1");
    expect(host).toBe("127.0.0.1");
  });

  it("parses --host and --host=", () => {
    expect(parseDevArgs(["dev", "./kb"])).toEqual({ rootDir: "./kb", host: "127.0.0.1" });
    expect(parseDevArgs(["dev", "--host", "0.0.0.0", "./kb"])).toEqual({ rootDir: "./kb", host: "0.0.0.0" });
    expect(parseDevArgs(["dev", "./kb", "--host=::1"])).toEqual({ rootDir: "./kb", host: "::1" });
    expect(parseDevArgs(["dev"]).rootDir).toBe(process.cwd());
  });

  it("rejects --host without a value", () => {
    expect(() => parseDevArgs(["dev", "./kb", "--host"])).toThrow(/--host/);
  });

  it("classifies loopback addresses", () => {
    for (const h of ["127.0.0.1", "127.1.2.3", "localhost", "::1", "[::1]"]) {
      expect(isLoopbackHost(h)).toBe(true);
    }
    for (const h of ["0.0.0.0", "::", "192.168.1.10", "example.com"]) {
      expect(isLoopbackHost(h)).toBe(false);
    }
  });

  it("warns that raw routes are ungated when bound beyond loopback", async () => {
    const warnings: string[] = [];
    server = createServer((_req, res) => res.end("ok"));
    await listenDevServer(server, { port: 0, host: "0.0.0.0", warn: (m) => warnings.push(m) });
    expect(warnings.join("\n")).toMatch(/\/graph\.json/);
    expect(warnings.join("\n")).toMatch(/ungated/i);
  });

  it("accepts a bracketed IPv6 address (--host [::1])", async () => {
    const warnings: string[] = [];
    server = createServer((_req, res) => res.end("ok"));
    const { host } = await listenDevServer(server, { port: 0, host: "[::1]", warn: (m) => warnings.push(m) });
    expect((server.address() as AddressInfo).address).toBe("::1");
    expect(host).toBe("::1");
    expect(warnings).toEqual([]);
  });

  it("rejects with a clear message when the address cannot be bound", async () => {
    server = createServer((_req, res) => res.end("ok"));
    await expect(
      listenDevServer(server, { port: 0, host: "203.0.113.7", warn: () => {} })
    ).rejects.toThrow(/Could not start the dev server on 203\.0\.113\.7/);
    server = null;
  });

  it("does not warn on loopback", async () => {
    const warnings: string[] = [];
    server = createServer((_req, res) => res.end("ok"));
    await listenDevServer(server, { port: 0, host: "127.0.0.1", warn: (m) => warnings.push(m) });
    expect(warnings).toEqual([]);
  });
});
