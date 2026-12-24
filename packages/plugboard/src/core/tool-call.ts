// What every entry point does around a tool call (runtime.md §4), so the harness plugin and the
// gateway report calls and name their failures the same way.

import type { ResolvedConfig } from "./config.ts";
import { isPlugboardError, type PlugboardError, ServerFault } from "./errors.ts";
import type { ToolCallEvent } from "./types.ts";
import { toUpstreamError } from "./upstream.ts";

export interface ToolCallFailure {
  /** A `ServerFault` is Plugboard's own failure: log its cause, and show only its message. */
  error: PlugboardError | ServerFault;
  /** `error` of the `onToolCall` event. */
  event: NonNullable<ToolCallEvent["error"]>;
}

/** Maps whatever a tool call threw, with `redact` applied to an upstream's text. Never throws. */
export function toolCallFailure(
  thrown: unknown,
  redact?: (text: string) => string,
): ToolCallFailure {
  let error: PlugboardError;
  try {
    error = toUpstreamError(thrown, redact);
  } catch (cause) {
    const fault = new ServerFault(cause);
    return { error: fault, event: { code: "internal", message: fault.message } };
  }
  const message = isPlugboardError(error, "upstream_error") ? error.details.message : error.message;
  return { error, event: { code: error.code, message } };
}

/**
 * What the model or client reads about a failed call. A tool that reported an error itself is
 * quoted in full, because the caller needs all of it to correct the call. The text of a transport
 * failure can be a whole error page, so that one is the short form. A `ServerFault` shows only its
 * general message.
 */
export function toolErrorText(
  thrown: unknown,
  { error, event }: ToolCallFailure,
  redact: (text: string) => string = (text) => text,
): string {
  const fromTool =
    isPlugboardError(error, "upstream_error") &&
    error !== thrown &&
    error.details.status === undefined;
  if (fromTool) return redact(thrown instanceof Error ? thrown.message : String(thrown));
  const detail = event.message === error.message ? "" : `: ${event.message}`;
  return `${error.message}${detail}`;
}

/** Tells the host about a finished call and waits for its hook. A failing hook is only logged. */
export async function reportToolCall(
  config: Pick<ResolvedConfig, "onToolCall">,
  event: ToolCallEvent,
): Promise<void> {
  try {
    await config.onToolCall?.(event);
  } catch (error) {
    console.warn(`[plugboard] onToolCall failed for tool ${event.exposedName}:`, error);
  }
}
