import type { StreamChunk } from "@tanstack/ai/client";
import { createHarnessClient, HARNESS_EVENTS } from "@tanstack/ai-harness/client";
import { useEffect, useState } from "react";

/** A connector whose tool failed because the user has to connect their account. */
export interface SignIn {
  connector: string;
  url?: string;
}

/** The sign-ins that the last chat turn asked for, after one more event of the session. */
export function nextSignIns(signIns: SignIn[], event: StreamChunk): SignIn[] {
  if (event.type !== "CUSTOM") return signIns;
  if (event.name === HARNESS_EVENTS.operationStarted) {
    return event.value.kind === "chat" && signIns.length > 0 ? [] : signIns;
  }
  if (event.name === HARNESS_EVENTS.authRequired) {
    const { connector, url } = event.value as SignIn;
    return [...signIns.filter((s) => s.connector !== connector), { connector, url }];
  }
  return signIns;
}

/**
 * The connectors the user has to connect, from the harness's `harness.auth_required` events
 * (runtime.md §2). `useChat` cannot give them: it streams the events of its own run, and the
 * harness publishes these on the session. The session is read from its start, so a reload shows
 * the prompt again. Pass `enabled` once the thread exists on the server.
 */
export function useSignIns(threadId: string, enabled: boolean): SignIn[] {
  const [signIns, setSignIns] = useState<SignIn[]>([]);

  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    const client = createHarnessClient({ url: "/api/harness", threadId });
    async function read() {
      for await (const { event } of client.events({ from: "0", signal: abort.signal })) {
        setSignIns((current) => nextSignIns(current, event));
      }
    }
    read().catch((error: unknown) => console.error("[example] harness events:", error));
    return () => abort.abort();
  }, [threadId, enabled]);

  return signIns;
}
