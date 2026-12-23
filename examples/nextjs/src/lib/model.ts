import type { AnyTextAdapter } from "@tanstack/ai";
import { anthropicText } from "@tanstack/ai-anthropic";
import { openaiText } from "@tanstack/ai-openai";

import { ScriptedModel } from "./fake-model";

type AnthropicModel = Parameters<typeof anthropicText>[0];
type OpenAIModel = Parameters<typeof openaiText>[0];

/**
 * The chat model, from environment variables:
 *
 * - `PLUGBOARD_FAKE_MODEL=1`: the scripted model (fake-model.ts). CI uses it.
 * - `PLUGBOARD_MODEL=anthropic:<model>` (reads `ANTHROPIC_API_KEY`) or `openai:<model>` (reads
 *   `OPENAI_API_KEY`).
 * - Neither: the scripted model, with a warning, so `pnpm dev` works without a key.
 */
export function createModel(env: Record<string, string | undefined> = process.env): AnyTextAdapter {
  if (env.PLUGBOARD_FAKE_MODEL === "1") return new ScriptedModel();

  const spec = env.PLUGBOARD_MODEL;
  if (!spec) {
    console.warn(
      "[example] PLUGBOARD_MODEL is not set; using the scripted model (see the example README).",
    );
    return new ScriptedModel();
  }

  const [provider, ...rest] = spec.split(":");
  const model = rest.join(":");
  if (!model) throw new Error(`PLUGBOARD_MODEL must look like "<provider>:<model>", got "${spec}"`);
  switch (provider) {
    case "anthropic":
      return anthropicText(model as AnthropicModel);
    case "openai":
      return openaiText(model as OpenAIModel);
    default:
      throw new Error(`PLUGBOARD_MODEL: unknown provider "${provider}" (use anthropic or openai)`);
  }
}
