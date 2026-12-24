import { afterEach, describe, expect, test, vi } from "vitest";
import { PlugboardError, ServerFault } from "./errors.ts";
import { reportToolCall, toolCallFailure } from "./tool-call.ts";
import type { ToolCallEvent } from "./types.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("toolCallFailure", () => {
  test("an upstream failure carries the upstream's message", () => {
    expect(toolCallFailure(new Error("boom")).event).toEqual({
      code: "upstream_error",
      message: "boom",
    });
  });

  test("redacts the upstream's message", () => {
    const failure = toolCallFailure(new Error("no k1"), (text) => text.replace("k1", "[redacted]"));
    expect(failure.event.message).toBe("no [redacted]");
  });

  test("finds Plugboard's own error under an adapter's wrapping", () => {
    const own = new PlugboardError("blocked_url", "Blocked", { url: "http://10.0.0.1/" });
    const failure = toolCallFailure(new Error("Failed to connect", { cause: own }));
    expect(failure.error).toBe(own);
    expect(failure.event).toEqual({ code: "blocked_url", message: "Blocked" });
  });

  test("a server fault keeps its cause for the log and out of the event", () => {
    const down = new Error("connect ECONNREFUSED db");
    const failure = toolCallFailure(new Error("sdk", { cause: new ServerFault(down) }));
    expect(failure.error).toBeInstanceOf(ServerFault);
    expect(failure.error.cause).toBe(down);
    expect(failure.event.code).toBe("internal");
    expect(failure.event.message).not.toContain("ECONNREFUSED");
  });
});

describe("reportToolCall", () => {
  const event: ToolCallEvent = {
    orgId: "org_a",
    userId: null,
    connectorId: "con_1",
    connectionId: null,
    tool: "search",
    exposedName: "notion_search",
    via: "harness",
    input: {},
    ok: true,
    durationMs: 1,
  };

  test("waits for the hook, and works without one", async () => {
    const seen: ToolCallEvent[] = [];
    await reportToolCall({}, event);
    await reportToolCall(
      {
        onToolCall: async (e) => {
          await Promise.resolve();
          seen.push(e);
        },
      },
      event,
    );
    expect(seen).toEqual([event]);
  });

  test.each([
    [
      "throws",
      () => {
        throw new Error("hook");
      },
    ],
    ["rejects", () => Promise.reject(new Error("hook"))],
  ])("a hook that %s is logged, not thrown", async (_name, onToolCall) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await reportToolCall({ onToolCall }, event);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("notion_search");
  });
});
