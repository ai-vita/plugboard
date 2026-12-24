import type { StreamChunk } from "@tanstack/ai/client";
import { describe, expect, it } from "vitest";

import { nextSignIns, type SignIn } from "./sign-ins";

const custom = (name: string, value: unknown) =>
  ({ type: "CUSTOM", name, value, timestamp: 0 }) as unknown as StreamChunk;
const required = (connector: string, url?: string) =>
  custom("harness.auth_required", { connector, url });
const started = (kind: string) => custom("harness.operation.started", { operationId: "r", kind });

const replay = (...events: StreamChunk[]) => events.reduce<SignIn[]>(nextSignIns, []);

describe("nextSignIns", () => {
  it("lists each connector once, with its latest link", () => {
    expect(replay(required("linear", "/a"), required("notion"), required("linear", "/b"))).toEqual([
      { connector: "notion", url: undefined },
      { connector: "linear", url: "/b" },
    ]);
  });

  it("starts anew with the next chat turn only", () => {
    expect(replay(required("linear"), started("chat"))).toEqual([]);
    expect(replay(required("linear"), started("command"))).toHaveLength(1);
  });

  it("ignores every other event", () => {
    const signIns = replay(required("linear"));
    const text = { type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "hi" };
    expect(nextSignIns(signIns, text as unknown as StreamChunk)).toBe(signIns);
    expect(nextSignIns(signIns, custom("harness.usage", {}))).toBe(signIns);
  });
});
