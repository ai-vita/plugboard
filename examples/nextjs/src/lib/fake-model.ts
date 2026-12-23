import type { ContentPart, ModelMessage, TextOptions } from "@tanstack/ai";
import { type FakeResponse, FakeTextAdapter } from "@tanstack/ai/testing";

/** The tool that `withSkills` from `@tanstack/ai-skills` adds for loading a skill. */
const LOAD_SKILL_TOOL = "load_skill";

function textOf(content: string | null | Array<ContentPart>): string {
  if (typeof content === "string") return content;
  if (!content) return "";
  return content.map((part) => (part.type === "text" ? part.content : "")).join("");
}

/**
 * The scripted model of example.md. For the last message of the conversation:
 *
 * - `/call <exposed tool name> <json args>` calls that tool with those arguments.
 * - `/skill <name>` loads that skill (the `load_skill` tool).
 * - A tool result is answered with the result, so a test can read it.
 * - Anything else is echoed back as `Echo: <text>`.
 */
export function scriptedResponse(request: Pick<TextOptions, "messages" | "tools">): FakeResponse {
  const last: ModelMessage | undefined = request.messages.at(-1);
  if (!last) return { text: "Echo: " };

  if (last.role === "tool") {
    const call = request.messages
      .flatMap((m) => m.toolCalls ?? [])
      .find((c) => c.id === last.toolCallId);
    const name = call?.function.name ?? "tool";
    return last.error
      ? { text: `${name} failed: ${last.error}` }
      : { text: `${name} returned: ${textOf(last.content)}` };
  }

  const text = textOf(last.content).trim();
  const offered = new Set((request.tools ?? []).map((t) => t.name));

  const call = /^\/call\s+(\S+)\s*([\s\S]*)$/.exec(text);
  if (call) {
    const [, name = "", rawArgs = ""] = call;
    if (!offered.has(name)) return { text: `No tool named ${name} is available.` };
    let input: unknown = {};
    if (rawArgs.trim()) {
      try {
        input = JSON.parse(rawArgs);
      } catch {
        return { text: `The arguments for ${name} are not valid JSON.` };
      }
    }
    return { toolCalls: [{ name, input }] };
  }

  const skill = /^\/skill\s+(\S+)\s*$/.exec(text);
  if (skill) {
    if (!offered.has(LOAD_SKILL_TOOL)) return { text: "No skills are available." };
    return { toolCalls: [{ name: LOAD_SKILL_TOOL, input: { name: skill[1] } }] };
  }

  return { text: `Echo: ${text}` };
}

/**
 * TanStack AI's fake text adapter, answering every call with {@link scriptedResponse}. The fake
 * answers from a queue, so each call queues one scripted step, which then reads that call's
 * request.
 */
export class ScriptedModel extends FakeTextAdapter<"plugboard-scripted"> {
  constructor() {
    super("plugboard-scripted", {});
  }

  override chatStream(options: TextOptions) {
    this.appendResponses([({ request }) => scriptedResponse(request)]);
    return super.chatStream(options);
  }
}
