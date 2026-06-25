import { describe, it, expect } from "vitest";
import {
  withDefaultListLimit,
  DEFAULT_LIST_PAGE_SIZE,
  DEFAULT_LIST_PAGE_SIZE_DETAIL,
} from "../src/mcp/nodes.js";

// A stub apiFunc that records the params it was called with.
function recorder() {
  const calls: any[] = [];
  const fn = async (_client: any, params: any) => {
    calls.push(params);
    return { data: [], next: undefined };
  };
  return { fn, calls };
}

const client = {} as any;

describe("withDefaultListLimit", () => {
  it("injects the summary default page size when no limit is given", async () => {
    const { fn, calls } = recorder();
    await withDefaultListLimit(fn)(client, { workspaceID: "1" });
    expect(calls[0].limit).toBe(DEFAULT_LIST_PAGE_SIZE);
  });

  it("injects the smaller detail default page size when detail=true and no limit", async () => {
    const { fn, calls } = recorder();
    await withDefaultListLimit(fn)(client, { workspaceID: "1", detail: true });
    expect(calls[0].limit).toBe(DEFAULT_LIST_PAGE_SIZE_DETAIL);
    expect(DEFAULT_LIST_PAGE_SIZE_DETAIL).toBeLessThan(DEFAULT_LIST_PAGE_SIZE);
  });

  it("respects an explicit limit and does not override it", async () => {
    const { fn, calls } = recorder();
    await withDefaultListLimit(fn)(client, { workspaceID: "1", limit: 7 });
    expect(calls[0].limit).toBe(7);
  });

  it("preserves all other params (workspaceID, orderBy, startingFrom)", async () => {
    const { fn, calls } = recorder();
    await withDefaultListLimit(fn)(client, {
      workspaceID: "ws-9",
      orderBy: "id",
      startingFrom: "cursor-123",
    });
    expect(calls[0]).toMatchObject({
      workspaceID: "ws-9",
      orderBy: "id",
      startingFrom: "cursor-123",
      limit: DEFAULT_LIST_PAGE_SIZE,
    });
  });

  it("treats explicit detail=false as summary (default 100)", async () => {
    const { fn, calls } = recorder();
    await withDefaultListLimit(fn)(client, { environmentID: "e1", detail: false });
    expect(calls[0].limit).toBe(DEFAULT_LIST_PAGE_SIZE);
  });
});
