import type { AnyTool, ModelMessage } from "@tanstack/ai";
import { describe, expect, it } from "vitest";

import { scriptedResponse } from "./fake-model";

const tool = (name: string) => ({ name, description: name }) as AnyTool;
const user = (content: string): ModelMessage => ({ role: "user", content });

describe("scriptedResponse", () => {
  it("echoes plain text", () => {
    expect(scriptedResponse({ messages: [user("  hi there ")] })).toEqual({
      text: "Echo: hi there",
    });
  });

  it("calls an offered tool with JSON arguments", () => {
    const res = scriptedResponse({
      messages: [user('/call notion__search {"query":"roadmap"}')],
      tools: [tool("notion__search")],
    });
    expect(res).toEqual({ toolCalls: [{ name: "notion__search", input: { query: "roadmap" } }] });
  });

  it("calls a tool with no arguments as {}", () => {
    expect(scriptedResponse({ messages: [user("/call ping")], tools: [tool("ping")] })).toEqual({
      toolCalls: [{ name: "ping", input: {} }],
    });
  });

  it("refuses a tool that is not offered, so a Block tool is visibly absent", () => {
    expect(scriptedResponse({ messages: [user("/call secret {}")], tools: [] })).toEqual({
      text: "No tool named secret is available.",
    });
  });

  it("reports arguments that are not JSON", () => {
    expect(
      scriptedResponse({ messages: [user("/call ping {nope")], tools: [tool("ping")] }),
    ).toEqual({ text: "The arguments for ping are not valid JSON." });
  });

  it("loads a skill through load_skill", () => {
    expect(
      scriptedResponse({ messages: [user("/skill pdf")], tools: [tool("load_skill")] }),
    ).toEqual({ toolCalls: [{ name: "load_skill", input: { name: "pdf" } }] });
    expect(scriptedResponse({ messages: [user("/skill pdf")] })).toEqual({
      text: "No skills are available.",
    });
  });

  it("answers a tool result with the result, or the error", () => {
    const call: ModelMessage = {
      role: "assistant",
      content: null,
      toolCalls: [{ id: "c1", type: "function", function: { name: "ping", arguments: "{}" } }],
    };
    expect(
      scriptedResponse({
        messages: [user("/call ping"), call, { role: "tool", toolCallId: "c1", content: "pong" }],
      }),
    ).toEqual({ text: "ping returned: pong" });
    expect(
      scriptedResponse({
        messages: [
          user("/call ping"),
          call,
          { role: "tool", toolCallId: "c1", content: "", error: "upstream down" },
        ],
      }),
    ).toEqual({ text: "ping failed: upstream down" });
  });
});
