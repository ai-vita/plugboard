"use client";

import { fetchServerSentEvents, type UIMessage, useChat } from "@tanstack/ai-react";
import { type FormEvent, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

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
              Called {part.name}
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
  const { messages, sendMessage, isLoading, error, stop } = useChat({
    connection: fetchServerSentEvents("/api/harness/run"),
    threadId,
    // Server-authoritative: a reload shows the harness session's transcript, so a real model
    // never answers with context that the page does not show.
    persistence: true,
  });

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = input.trim();
    if (!text) return;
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
          <Button type="submit" disabled={!input.trim()}>
            Send
          </Button>
        )}
      </form>
    </div>
  );
}
