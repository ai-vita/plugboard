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
    authProvider?: RuntimeAuthProvider; // an MCP SDK AuthProvider from createRuntimeOAuth (auth.md §1.4) when auth_type = oauth
  };
  cachedTools: ToolDef[];             // from connections.md §2
  tier(tool: ToolDef): Tier;          // resolveTier with this connector's policy
  exposedName(serverToolName: string): string; // contracts.md §3
  noteTools(tools: ToolDef[]): Promise<void>;  // updateToolCache after a live listing (connections.md §2)
}
```

`caps.runtime` makes two store reads (the organization's connectors and the caller's connections), so it is cheap to call every turn.

**Tool names.** `caps.runtime` computes exposed names once, over the union of all contributing connectors' cached tools ([contracts.md](contracts.md) §3), and `exposedName` returns from that table. A tool that a live listing returns but the cache lacks gets its plain name (steps 1–3); if that name collides with one already taken, the tool is left out with a logged warning. `lookup` covers exactly the names offered in the current turn or gateway request.

**Clients.** `caps.connect(conn)` returns a connected MCP SDK `Client` for a ready connection (`connectUpstream`, [catalog.md](catalog.md) §2). The transport is built from the store at that moment, so header values are current. Clients are cached per process under `connectionId:credentialsVersion`, closed 10 minutes after last use. A new connect, disconnect or header change increments `credentials_version`, so every process builds a new client on its next use; token refreshes do not change the key, because the runtime provider reads tokens from the store on each request.

## 2. Harness plugin

`plugboardPlugin(caps, options?)` from `plugboard/tanstack-ai`, built on `@tanstack/ai-harness` 0.9.0, `@tanstack/ai-mcp` 1.5.0 and `@tanstack/ai-skills` 1.0.8.

One harness session can be advanced by different members (a Vita task thread), so the plugin resolves everything per turn, never per session. It is a plugin with `lifetime: "turn"`: the harness runs its `setup(ctx)` for each turn, with `ctx.turn` set.

- `orgId = ctx.turn.run.tenantId` (no tenant → no tools, no skills), `userId = ctx.turn.run.user?.id`. Call `caps.runtime({ orgId, userId })`.
- For each **ready** connection, reuse or create an `@tanstack/ai-mcp` client: `createMCPClient({ transport, toolName: (t) => conn.exposedName(t.name), toolFilter: (t) => conn.tier(t) !== "block", needsApproval: (t) => conn.tier(t) === "ask", name: appName })`. Here `transport` is `new StreamableHTTPClientTransport(url, { fetch: authProvider ? authProvider.wrapFetch(fetch) : fetch, authProvider })`: ai-mcp accepts a ready transport, and its own `{ type: "http" }` config is typed for an `OAuthClientProvider` only, while the runtime gives the SDK's `AuthProvider` (auth.md §1.4). These options exist in ai-mcp 1.5.0, so Plugboard needs no fork of TanStack AI. The plugin caches these clients per process under `connectionId:credentialsVersion:policyHash`.
- After a ready connection lists live, call `conn.noteTools(defs)` so the tool cache stays current.
- If connecting or listing a ready connection fails, catch it for that connection only: an auth failure turns it into an auth-required connection; any other error is logged and the connection's cached tools are offered as stubs that fail with the upstream error.
- For each **auth_required** connection, build tools from `cachedTools` with the same naming, filter and approval rules.
- Wrap every tool's execution. On a core `auth_required` error (or for an auth-required stub), call `ctx.session.authRequired({ connector: slug, url: connectUrl })`, which publishes `harness.auth_required` so the host can show a connect prompt, then throw the harness `AuthRequiredError(slug, connectUrl)` so the tool fails with that message. v1 does not pause the run: the user connects and sends the message again. Call `onToolCall` (§4) after every call.
- Return the tools and, unless `options.skills === false`, `middleware: [withSkills(skillSource(caps, { orgId, userId }))]` ([skills.md](skills.md) §7).

The implementer confirms these hook names against the ai-harness 0.9.0 typings first and updates this section if they differ.

Required tests: two turns of one session by two users get each user's own personal connection and skills; Block tools are absent; Ask tools need approval; an unconnected personal connector publishes `harness.auth_required` with the connector slug; `onToolCall` is called with `via: "harness"`.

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
