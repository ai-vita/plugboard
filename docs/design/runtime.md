# Runtime

## 1. `caps.runtime`

The core function that both entry points use. It has no TanStack dependency, so the gateway and future adapters (AI SDK, Mastra) need no architectural change.

```ts
interface Runtime {
  orgId: string;
  userId: string | null;
  connections: RuntimeConnection[];   // one per contributing connector, connections.md §1
  lookup(exposedName: string): { connection: RuntimeConnection; serverToolName: string } | undefined;
}

interface RuntimeConnection {
  connector: { id: string; slug: string; title: string };
  connectionId: string | null;
  state: "ready" | "auth_required";
  authRequired?: AuthRequiredDetails; // when state = "auth_required"
  transport?: {                       // when state = "ready"
    url: string;
    fetch: typeof fetch;              // checked fetch, adds API-key headers when auth_type = headers
    authProvider?: OAuthClientProvider; // runtime-mode provider (auth.md §1.4) when auth_type = oauth
  };
  cachedTools: ToolDef[];             // from connections.md §2
  tier(tool: ToolDef): Tier;          // resolveTier with this connector's policy
  exposedName(serverToolName: string): string; // contracts.md §3
  noteTools(tools: ToolDef[]): Promise<void>;  // updates the tool cache after a live listing
}
```

`caps.connect(conn)` returns a connected MCP SDK `Client` for a ready connection (`connectUpstream`, [catalog.md](catalog.md) §2). Clients are cached per process by connection id for 10 minutes after last use, closed on expiry, and dropped when the connection is updated, disconnected or deleted.

`caps.runtime` makes two store reads (the organization's connectors and the caller's connections), so it is cheap to call every turn.

## 2. Harness plugin

`plugboardPlugin(caps, options?)` from `plugboard/tanstack-ai`, built on `@tanstack/ai-harness` 0.9.0 and `@tanstack/ai-mcp` 1.5.0.

The harness creates plugins once per session, with no arguments, and one session can be advanced by different members (a Vita task thread). So the plugin resolves everything per turn, never per session:

- In `discoverTools(turn)`: `orgId = turn.run.tenantId` (no tenant → no tools), `userId = turn.run.user?.id`. Call `caps.runtime({ orgId, userId })`.
- For each **ready** connection, create (or reuse from a per-process cache keyed by connection id and policy) an `@tanstack/ai-mcp` client: `createMCPClient({ transport: { type: "http", url, fetch, authProvider }, toolName: (t) => conn.exposedName(t.name), toolFilter: (t) => conn.tier(t) !== "block", needsApproval: (t) => conn.tier(t) === "ask", name: appName })`. These options exist in ai-mcp 1.5.0, so Plugboard does not need a fork of TanStack AI.
- For each **auth_required** connection, build tools from `cachedTools` with the same naming, filter and approval rules, whose execution throws the harness `AuthRequiredError(slug, connectUrl)`.
- Wrap every tool's execution: map a core `auth_required` error to `AuthRequiredError(slug, connectUrl)` (the harness then publishes `harness.auth_required` and the host can pause the run until the user reconnects), and call `onToolCall` (§4).
- Skills: when `options.skills !== false`, give the turn `withSkills(...)` from `@tanstack/ai-skills` 1.0.8 with the skill source for `{ orgId, userId }` ([skills.md](skills.md) §7).

A test must show two turns of one session by two users getting each user's own personal connection.

## 3. Approvals

Ask-tier tools use TanStack's `needsApproval`. Showing the approval and resuming the run is the host's job; the example app implements an approve/deny UI ([example.md](example.md)).

## 4. `onToolCall`

Called after every tool call through the harness plugin or the gateway, with:

```ts
interface ToolCallEvent {
  orgId: string;
  userId: string | null;
  connectorId: string;
  connectionId: string | null;
  tool: string;                       // server tool name
  exposedName: string;
  via: "harness" | "gateway";
  input: unknown;                     // the arguments; the host decides what to store
  ok: boolean;
  error?: { code: string; message: string };
  durationMs: number;
}
```

A throwing hook is caught and logged; it never fails the tool call.
