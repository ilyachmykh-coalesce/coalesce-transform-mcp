import { describe, it, expect } from "vitest";
import { isResourceLessClient, RESOURCE_LESS_CLIENT_PATTERNS } from "../src/client-compat.js";

describe("isResourceLessClient", () => {
  it("matches Snowflake Cortex clients (case-insensitive)", () => {
    expect(isResourceLessClient("Snowflake Cortex")).toBe(true);
    expect(isResourceLessClient("cortex-agent")).toBe(true);
    expect(isResourceLessClient("SNOWFLAKE-mcp-connector")).toBe(true);
  });

  it("does not match clients that support resources (Claude, Cursor)", () => {
    expect(isResourceLessClient("claude-ai")).toBe(false);
    expect(isResourceLessClient("Claude Desktop")).toBe(false);
    expect(isResourceLessClient("cursor-vscode")).toBe(false);
    expect(isResourceLessClient("windsurf")).toBe(false);
  });

  it("returns false for absent/empty names", () => {
    expect(isResourceLessClient(undefined)).toBe(false);
    expect(isResourceLessClient(null)).toBe(false);
    expect(isResourceLessClient("")).toBe(false);
  });

  it("exposes the pattern list for extension", () => {
    expect(RESOURCE_LESS_CLIENT_PATTERNS.length).toBeGreaterThan(0);
    expect(RESOURCE_LESS_CLIENT_PATTERNS.every((p) => p instanceof RegExp)).toBe(true);
  });
});
