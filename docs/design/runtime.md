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
  connectionId: string | null;        // null when the user has no row yet
  credentialsVersion: number | null;  // with connectionId, the key for caching clients
  policy: Policy;                     // the connector's policy, for gatewayAsk (gateway.md §4)
  state: "ready" | "auth_required";
  authRequired?: AuthRequiredDetails; // when state = "auth_required"
  transport?: {                       // when state = "ready"
    url: string;
    fetch: FetchLike;                 // the MCP SDK's type; checked fetch, adds API-key headers when auth_type = headers
    authProvider?: RuntimeAuthProvider; // an MCP SDK AuthProvider from createRuntimeOAuth (auth.md §1.4) when auth_type = oauth
    redact(text: string): string;     // removes the credentials that fetch, or a client of caps.connect(conn), sent; for a client's errors
  };
  cachedTools: ToolDef[];             // from connections.md §2
  tier(tool: ToolDef): Tier;          // resolveTier with this connector's policy
  exposedName(serverToolName: string): string | undefined; // contracts.md §3; undefined = left out, below
  noteTools(tools: ToolDef[]): Promise<void>;  // updateToolCache after a live listing (connections.md §2); logs a failure, never throws
}
```

`caps.runtime` makes two store reads (the organization's connectors and the caller's connections), so it is cheap to call every turn. `connections` is sorted by connector slug, so the order of tools in a prompt is stable. Stored header values are decrypted when a transport first needs them: a row that cannot be decrypted fails its own connection, not the run.

**Tool names.** `caps.runtime` computes exposed names once, over the union of all contributing connectors' cached tools ([contracts.md](contracts.md) §3), and `exposedName` returns from that table. A tool that a live listing returns but the cache lacks gets its plain name (steps 1–3); if that name collides with one already taken, the tool is left out with a logged warning: `exposedName` returns `undefined` for it, and adapters must not offer it. The same holds for a cached tool whose hashed name clashes ([contracts.md](contracts.md) §3). Asking for a live-only tool's name reserves it, so call `exposedName` only for tools the server listed and the tier does not block. `lookup` covers the names of the current turn or gateway request: every cached tool (Block tools too, so check `tier` before a call) and the live-only tools named so far.

**Clients.** `caps.connect(conn)` returns a connected MCP SDK `Client` for a ready connection (`connectUpstream`, [catalog.md](catalog.md) §2). `conn` must be an object that this instance's `caps.runtime` returned, not a copy. It reads the connection row again, so header values are current, and a connection that was disconnected or marked `needs_reauth` since `caps.runtime` fails with `auth_required`, as an auth-required `conn` does. Any other upstream failure to connect is `upstream_error` (or `blocked_url`); a store or decryption failure propagates as it is. Clients are cached per process under `connectionId:credentialsVersion` (`src/core/client-cache.ts`) and shared by concurrent runs, so callers never close them. They are closed 10 minutes after last use: the last `caps.connect` or the last message sent. So call `caps.connect` before each listing or call instead of keeping a client, and a single call cannot run longer than 10 minutes (the SDK's own request timeout is 60 seconds unless the caller raises it). When the server answers 404 or 400 to a message with a session id, it no longer knows the session (it restarted, for example) and the SDK does not start a new one: that call fails, and the next `caps.connect` builds a new client.

**Errors of a connected client** are the SDK's, so callers map them with `toUpstreamError(error, conn.transport.redact)`: it finds Plugboard's own errors (`auth_required`, `blocked_url`) however deep they are wrapped, turns the rest into `upstream_error`, and throws a store or decryption failure (`ServerFault`) as the server fault it is. A server can echo a key in a JSON-RPC error with status 200, which the connection's fetch does not see as an error, hence the `redact`. A new connect, disconnect or header change increments `credentials_version`, so every process builds a new client on its next use; token refreshes do not change the key, because the runtime provider reads tokens from the store on each request.

**Rejected credentials.** For a connection with `auth_type` `headers` or `none`, a 401 from the connector's endpoint is `auth_required { reason: "needs_reauth" }`, thrown by the connection's fetch, so connecting, listing and calling report it the same way as an OAuth connection's dead grant. The row stays `active`: a 401 from the MCP server does not prove that a key is dead for good, and the next run tries it again. The same fetch redacts credentials from error bodies ([auth.md](auth.md) §2).

## 2. Harness plugin

`plugboardPlugin(caps, options?)` from `plugboard/tanstack-ai`, built on `@tanstack/ai-harness` 0.10.0, `@tanstack/ai-mcp` 1.5.2 and `@tanstack/ai-skills` 1.0.9.

One harness session can be advanced by different members (a Vita task thread), so the plugin resolves everything per turn, never per session. It is a plugin with `lifetime: "turn"`: the harness runs its `setup(ctx)` for each turn, with `ctx.turn` set.

- `orgId = ctx.turn.run.tenantId` (no tenant → no tools, no skills), `userId = ctx.turn.run.user?.id`. Call `caps.runtime({ orgId, userId })`. A store failure here fails the turn, so an agent never runs without its tools unnoticed; the harness shows the error to every client of the session, so it is thrown as a `ServerFault` and its cause goes to `ctx.logger`.
- For each **ready** connection, reuse or create an `@tanstack/ai-mcp` client: `createMCPClient({ transport, name: appName, … })`. Here `transport` is `new StreamableHTTPClientTransport(url, { fetch: authProvider ? authProvider.wrapFetch(fetch) : fetch, authProvider })`: ai-mcp accepts a ready transport, and its own `{ type: "http" }` config is typed for an `OAuthClientProvider` only, while the runtime gives the SDK's `AuthProvider` (auth.md §1.4). The clients are in a second `ClientCache` (§1), one per `caps` and not per plugin, because the harness builds its plugins again for every session. It has the same key, idle time and rule for ended sessions as the one behind `caps.connect`.
- Then, on each turn, apply that turn's `conn` to the tools the client lists: leave out a tool whose `conn.tier(t)` is `block` or whose `conn.exposedName(t.name)` is `undefined` (check the tier first), name the rest with `exposedName`, and set `needsApproval` for tier `ask` (the server's name and annotations are in `metadata.mcp`). Do not use ai-mcp's `toolName`, `toolFilter` and `needsApproval` options for this (the plugin uses `toolFilter` only to see the listed definitions and to drop a name that is listed twice): they are fixed when a client is created, while clients are shared by concurrent turns and names, `lookup` and the policy belong to one turn's runtime. Name the tools after every connection has listed, connector by connector and sorted by tool name, so that names and the order of tools in a prompt do not depend on which server answers first.
- After a ready connection lists live, call `conn.noteTools(defs)` so the tool cache stays current. `defs` are all definitions as the server listed them; ai-mcp's tools have the title, description and schema filled in, and lack the tools it cannot call (task-required ones on a server without tasks).
- ai-mcp binds a tool to the client that listed it. When that client is no longer the cached one at a call (idle, or its session ended), the plugin lists again and calls the tool of the new client. A listing that fails because the session ended since the last turn is repeated once with a new client; a tool call is never repeated.
- A turn waits at most 15 seconds for a connection to connect and list, and so does a call that has to reconnect. Turns share a client's connect and its listing, so neither is aborted when one turn stops waiting; a listing ends by itself after the same 15 seconds, and a connect goes on, so a server that starts slowly is ready for a later turn.
- ai-mcp probes for spec 2026-07-28 (`server/discover`) before the 2025 handshake, and `caps.connect` does not. The SDK goes on with the handshake after most errors, but gives up when a server answers the probe with 403, a 5xx status or something that is not MCP, or does not answer at all. The plugin then connects once more with ai-mcp's `prior: { kind: "legacy" }`, which skips the probe, on a new transport, so such a server works as it does through `caps.connect`.
  - No second try when the server wants a sign-in (401), the address is blocked, or the request itself fails within the time below (a server that cannot be reached). When the second try fails too, its error is the one reported, because it is about the handshake that `caps.connect` also makes.
  - The probe may take 4 seconds, where the SDK would allow 60, so that the handshake and the listing still fit in the 15 seconds of the turn. An OAuth token refresh before the probe counts too. The price: a server that takes longer than that gets the 2025 handshake even if it knows the new spec, and one that knows only the new spec is not available in that turn. A host that drops packets looks the same as a server that does not answer, so it gets a second try; the checked fetch gives up connecting after 10 seconds, so the turn still learns the reason.
  - Nothing but the cached client remembers that a server failed the probe. The next client probes again, so a server that is upgraded, or was only down for a moment, gets the new protocol then.
- If connecting or listing a ready connection fails, catch it for that connection only, and map it with `toUpstreamError` (`src/core/upstream.ts`) before looking at its code, because ai-mcp and the SDK wrap Plugboard's own errors: an `auth_required` turns it into an auth-required connection; any other error is logged and the connection's cached tools are offered as stubs that fail with the upstream error.
- For each **auth_required** connection, build tools from `cachedTools` with the same naming, filter and approval rules.
- Wrap every tool's execution. On a core `auth_required` error (or for an auth-required stub), call `ctx.session.authRequired({ connector: slug, url: connectUrl })`, which publishes `harness.auth_required` so the host can show a connect prompt (a session event: the AG-UI stream of a run, `POST …/run`, which TanStack's `useChat` reads, does not carry it, so the host reads the session's `GET …/events`, for example with `createHarnessClient().events()`), then throw the harness `AuthRequiredError(slug, connectUrl)` so the tool fails with that message. v1 does not pause the run: the user connects and sends the message again. Call `onToolCall` (§4) after every call. The model reads the whole error text that a tool reports, the short form of a transport failure (both with the credentials of the connection removed, `transport.redact`), and only a general message for a store or decryption failure, which goes to the harness's `logger`.
- A tool whose server asks the user for input (MCP elicitation, spec 2026-07-28) pauses the run as ai-mcp and the harness define it (a `question` wait), and runs again with the answer.
- Return the tools through `discoverTools`, not `tools`: a name in `tools` that the host's own tools also use fails the whole turn ("No run started"), and any admin can install a connector whose names clash. With `discoverTools` the host's tool wins and the harness warns.
- Unless `options.skills === false`, also give the turn its skills: `middleware: [withSkills(source, …)]` and the tool `createResourceTool(source)`, with `source = cache(skillSource(caps, { orgId, userId }))` ([skills.md](skills.md) §7).
  - `withSkills` adds the catalog and the `load_skill` tool. It does not add the tool that reads a skill's other files, `read_skill_resource`, so the plugin offers that one through `discoverTools`. The cache lives for one turn, so the catalog and the tools agree. A user without skills gets neither tool.
  - `withSkills` fails the turn when the catalog is over 4,000 tokens, which about 16 long descriptions reach. Installing one more skill must not stop an organization's agent, so then descriptions are cut to 200 characters, and if that is still too long, the list ends at the limit, with a logged warning: personal skills first, then the organization's, each by name. A skill that is left out still loads when the user names it.
  - `withSkills` shows the catalog to every member who follows a shared session, with the sender's personal skills: as a `skills:state` event for the browser DevTools, and as the list of allowed names in the error for a wrong name. The plugin removes the event, and gives `load_skill` a plain string as its input, so a wrong name is an error that names no other skill.
  - A connector tool whose exposed name is `load_skill` or `read_skill_resource` (a connector `load` with a tool `skill`) is left out while the turn has skills. A tool of the host with such a name wins, as any host tool does. The harness's `tools` setting and `prepareTools` see `read_skill_resource` and not `load_skill`, which the middleware adds later.
  - A store failure while listing skills fails the turn like one in `caps.runtime`. Skill tools need no approval and are not reported to `onToolCall`, which is about connectors.
  - One chat has room for one `withSkills` (the last one replaces the others), and it refuses a model tool with provider-hosted skills. A host that has either passes `skills: false`; with its own `withSkills`, it adds `skillSource(caps, …)` to that one's sources.

These hook names are confirmed against the ai-harness 0.10.0 typings. From 0.9 to 0.10 nothing that the plugin uses changed; the releases of ai-mcp and ai-skills that go with it differ only in the versions of `ai` and the harness they accept.

Required tests: two turns of one session by two users get each user's own personal connection and skills; Block tools are absent; Ask tools need approval; an unconnected personal connector publishes `harness.auth_required` with the connector slug; `onToolCall` is called with `via: "harness"`; a server that answers the protocol probe with 403 or 5xx, or not at all, gives its live tools in that turn, and a 401 is `auth_required` without a second try.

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

`error.code` is a code of [contracts.md](contracts.md) §2, or `internal` for a store or decryption failure, and `error.message` is the redacted upstream message or a general one. The call waits for the hook. A throwing hook is caught and logged; it never fails the tool call. A call that pauses for the user's input (§2) is not reported; the one that runs with the answer is. A call that the user cancels is a failed call with `upstream_error`.

`reportToolCall(config, event)` and `toolCallFailure(error)` in `src/core/tool-call.ts` do this for both entry points, and `toolErrorText(thrown, failure)` words the failure for the model. A name that belongs to no connector is not reported ([gateway.md](gateway.md) §5).
