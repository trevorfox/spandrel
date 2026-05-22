import { describe, it, expect } from "vitest";
import { validateName } from "../src/cli-init.js";

describe("validateName", () => {
  it("accepts a kebab-case name", () => {
    expect(() => validateName("my-thing")).not.toThrow();
  });

  it("accepts single-word lowercase", () => {
    expect(() => validateName("thing")).not.toThrow();
  });

  it("accepts digits", () => {
    expect(() => validateName("thing-2")).not.toThrow();
  });

  it("rejects uppercase", () => {
    expect(() => validateName("MyThing")).toThrow(/kebab-case/i);
  });

  it("rejects spaces", () => {
    expect(() => validateName("my thing")).toThrow(/kebab-case/i);
  });

  it("rejects leading hyphen", () => {
    expect(() => validateName("-thing")).toThrow(/kebab-case/i);
  });

  it("rejects trailing hyphen", () => {
    expect(() => validateName("thing-")).toThrow(/kebab-case/i);
  });

  it("rejects names over 64 chars", () => {
    expect(() => validateName("x".repeat(65))).toThrow(/length/i);
  });

  it("rejects empty string", () => {
    expect(() => validateName("")).toThrow();
  });
});
