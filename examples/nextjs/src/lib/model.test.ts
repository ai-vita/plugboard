import { describe, expect, it, vi } from "vitest";

import { ScriptedModel } from "./fake-model";
import { createModel } from "./model";

describe("createModel", () => {
  it("uses the scripted model with PLUGBOARD_FAKE_MODEL=1, even if a model is set", () => {
    const model = createModel({ PLUGBOARD_FAKE_MODEL: "1", PLUGBOARD_MODEL: "openai:gpt-5" });
    expect(model).toBeInstanceOf(ScriptedModel);
  });

  it("falls back to the scripted model with a warning when no model is set", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(createModel({})).toBeInstanceOf(ScriptedModel);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("builds a provider adapter from PLUGBOARD_MODEL", () => {
    // The provider adapter reads its key from process.env.
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
    const model = createModel({ PLUGBOARD_MODEL: "anthropic:claude-opus-5" });
    vi.unstubAllEnvs();
    expect(model.name).toBe("anthropic");
    expect(model.model).toBe("claude-opus-5");
  });

  it("rejects a malformed or unknown PLUGBOARD_MODEL", () => {
    expect(() => createModel({ PLUGBOARD_MODEL: "anthropic" })).toThrow(/<provider>:<model>/);
    expect(() => createModel({ PLUGBOARD_MODEL: "mistral:large" })).toThrow(/unknown provider/);
  });
});
