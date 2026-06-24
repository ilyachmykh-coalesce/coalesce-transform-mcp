import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCoalesceMcpServer } from "../src/server.js";
import {
  buildJsonToolResponse,
  setClientInlineMode,
} from "../src/coalesce/tool-response.js";

/**
 * End-to-end wiring test: the server's `oninitialized` hook must inspect the
 * connected client's `clientInfo` and switch resource-less clients (Cortex)
 * to inline responses, while leaving resource-capable clients on the default
 * (resource-link) path. Guards against the SDK clobbering the hook or the
 * detection failing to reach `buildJsonToolResponse`.
 */
describe("server client-detection wiring", () => {
  const tempDirs: string[] = [];
  const originalEnv = process.env.COALESCE_MCP_INLINE_RESPONSES;

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "coalesce-client-detection-test-"));
    tempDirs.push(dir);
    return dir;
  }

  function largePayload(): unknown {
    return { nodes: Array.from({ length: 50 }, (_, i) => ({ id: i, name: `n${i}` })) };
  }

  function buildServerWithClientName(name: string | undefined) {
    // The client dependency is only used for tool registration, not at
    // construction — a bare stub is sufficient for wiring tests.
    const server = createCoalesceMcpServer({} as never);
    // Stub the underlying transport's client-info accessor.
    (server.server as { getClientVersion: () => unknown }).getClientVersion = () =>
      name === undefined ? undefined : { name, version: "1.0" };
    return server;
  }

  afterEach(() => {
    setClientInlineMode(undefined);
    if (originalEnv === undefined) {
      delete process.env.COALESCE_MCP_INLINE_RESPONSES;
    } else {
      process.env.COALESCE_MCP_INLINE_RESPONSES = originalEnv;
    }
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("installs an oninitialized hook on the underlying server", () => {
    const server = buildServerWithClientName("claude-ai");
    expect(typeof server.server.oninitialized).toBe("function");
  });

  it("switches a resource-less client (Cortex) to inline responses", () => {
    delete process.env.COALESCE_MCP_INLINE_RESPONSES;
    const server = buildServerWithClientName("Snowflake Cortex");

    server.server.oninitialized?.();

    const result = buildJsonToolResponse("list_workspace_nodes", largePayload(), {
      maxInlineBytes: 50,
      baseDir: makeTempDir(),
    });
    expect(result.structuredContent).not.toHaveProperty("autoCached");
    expect(result.content.filter((c) => c.type === "resource_link")).toHaveLength(0);
  });

  it("leaves a resource-capable client (Claude) on the default resource-link path", () => {
    delete process.env.COALESCE_MCP_INLINE_RESPONSES;
    const server = buildServerWithClientName("claude-ai");

    server.server.oninitialized?.();

    const result = buildJsonToolResponse("list_workspace_nodes", largePayload(), {
      maxInlineBytes: 50,
      baseDir: makeTempDir(),
    });
    expect(result.structuredContent).toHaveProperty("autoCached", true);
  });

  it("does not throw when the client does not report its name", () => {
    const server = buildServerWithClientName(undefined);
    expect(() => server.server.oninitialized?.()).not.toThrow();
    // Unknown client → default path
    const result = buildJsonToolResponse("list_workspace_nodes", largePayload(), {
      maxInlineBytes: 50,
      baseDir: makeTempDir(),
    });
    expect(result.structuredContent).toHaveProperty("autoCached", true);
  });

  it("lets COALESCE_MCP_INLINE_RESPONSES=false override detection of a resource-less client", () => {
    process.env.COALESCE_MCP_INLINE_RESPONSES = "false";
    const server = buildServerWithClientName("Snowflake Cortex");

    server.server.oninitialized?.();

    const result = buildJsonToolResponse("list_workspace_nodes", largePayload(), {
      maxInlineBytes: 50,
      baseDir: makeTempDir(),
    });
    // Env override wins → caching restored despite Cortex detection.
    expect(result.structuredContent).toHaveProperty("autoCached", true);
  });
});
