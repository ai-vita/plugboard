"use client";

import { fetchServerSentEvents, type UIMessage, useChat } from "@tanstack/ai-react";
import { type FormEvent, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

import { useSignIns } from "./sign-ins";

type ToolCall = Extract<UIMessage["parts"][number], { type: "tool-call" }>;

function toolCallLabel(call: ToolCall, message: UIMessage): string {
  if (call.state === "approval-requested") return "Waiting for approval to call";
  // After a reload, only the result still says that the call was denied.
  const denied =
    call.approval?.approved === false ||
    message.parts.some(
      (part) =>
        part.type === "tool-result" && part.toolCallId === call.id && part.outcome === "denied",
    );
  return denied ? "Denied" : "Called";
}

function MessageView({ message }: { message: UIMessage }) {
  return (
    <div
      data-testid={`message-${message.role}`}
      className={message.role === "user" ? "self-end rounded-lg bg-secondary px-3 py-2" : "px-1"}
    >
      {message.parts.map((part, i) => {
        const key = `${message.id}-${i}`;
        if (part.type === "text") {
          return (
            <p key={key} className="whitespace-pre-wrap text-sm">
              {part.content}
            </p>
          );
        }
        if (part.type === "tool-call") {
          return (
            <p key={key} className="text-xs text-muted-foreground">
              {toolCallLabel(part, message)} {part.name}
            </p>
          );
        }
        return null;
      })}
    </div>
  );
}

export function Chat({ threadId }: { threadId: string }) {
  const [input, setInput] = useState("");
  const {
    messages,
    sendMessage,
    isLoading,
    error,
    stop,
    interrupts,
    hasPendingInterrupts,
    resuming,
  } = useChat({
    connection: fetchServerSentEvents("/api/harness/run"),
    threadId,
    // Server-authoritative: a reload shows the harness session's transcript, so a real model
    // never answers with context that the page does not show.
    persistence: true,
  });

  // The first answer shows that the thread exists on the server.
  const signIns = useSignIns(
    threadId,
    messages.some((m) => m.role === "assistant"),
  );

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = input.trim();
    if (!text || hasPendingInterrupts) return;
    void sendMessage(text);
    setInput("");
  }

  return (
    <div className="flex h-[calc(100vh-10rem)] flex-col gap-4">
      <div className="flex flex-1 flex-col gap-3 overflow-y-auto" data-testid="messages">
        {messages.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Say something. With the scripted model, <code>/call &lt;tool&gt; &lt;json&gt;</code>{" "}
            calls a tool and <code>/skill &lt;name&gt;</code> loads a skill.
          </p>
        )}
        {messages.map((m) => (
          <MessageView key={m.id} message={m} />
        ))}
        {interrupts.map((interrupt) => (
          <div key={interrupt.id} className="grid gap-2 rounded-lg border p-3 text-sm">
            {interrupt.kind === "server-tool-approval" ? (
              <>
                <p>
                  Allow a call to <code>{interrupt.toolName}</code>?
                </p>
                <pre className="overflow-x-auto text-xs">
                  {JSON.stringify(interrupt.originalArgs, null, 2)}
                </pre>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    disabled={resuming}
                    onClick={() => interrupt.resolveInterrupt(true)}
                  >
                    Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={resuming}
                    onClick={() => interrupt.resolveInterrupt(false)}
                  >
                    Deny
                  </Button>
                </div>
              </>
            ) : (
              // For example a tool whose server asks for more input (MCP elicitation).
              <>
                <p>The run waits for an answer that this example cannot give.</p>
                {interrupt.kind !== "unbound" && (
                  <div>
                    <Button size="sm" variant="outline" onClick={() => interrupt.cancel()}>
                      Cancel
                    </Button>
                  </div>
                )}
              </>
            )}
            {interrupt.status === "staged" && (
              <p className="text-muted-foreground">Answered. Answer the other calls to go on.</p>
            )}
            {interrupt.errors.map((e) => (
              <p key={e.message} role="alert" className="text-destructive">
                {e.message}
              </p>
            ))}
          </div>
        ))}
        {signIns.map(({ connector, url }) => (
          <p key={connector} role="status" className="rounded-lg border p-3 text-sm">
            <strong>{connector}</strong> needs your account.{" "}
            {url && (
              <a href={url} className="underline">
                Connect {connector}
              </a>
            )}{" "}
            Then send your message again.
          </p>
        ))}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error.message}
          </p>
        )}
      </div>
      <form onSubmit={onSubmit} className="flex gap-2">
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Message"
          aria-label="Message"
        />
        {isLoading ? (
          <Button type="button" variant="outline" onClick={stop}>
            Stop
          </Button>
        ) : (
          <Button type="submit" disabled={!input.trim() || hasPendingInterrupts}>
            Send
          </Button>
        )}
      </form>
    </div>
  );
}
