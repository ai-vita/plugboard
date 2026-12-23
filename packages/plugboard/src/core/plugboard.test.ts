import { describe, expect, test, vi } from "vitest";
import { loadCatalog } from "./catalog.ts";
import type { PlugboardConfig } from "./config.ts";
import { BODY_LIMITS, readBody } from "./handler.ts";
import { createMemoryStore } from "./memory-store.ts";
import type { Module, Route } from "./module.ts";
import { createCaps, plugboard } from "./plugboard.ts";
import { PlugboardConfigError } from "./resolve-config.ts";
import { MODULE_NAMES, type ModuleName } from "./routes.ts";
import type { Store } from "./store.ts";
import { skillRow } from "./testing/store-contract.ts";
import type { Context, SkillFiles } from "./types.ts";

const ORIGIN = "https://app.example.com";
const BASE = `${ORIGIN}/api/plugboard`;
const admin: Context = { userId: "u_admin", orgId: "org_a", role: "admin" };
const member: Context = { userId: "u_member", orgId: "org_a", role: "member" };

/** The context comes from a test header, standing in for the host's session. */
async function getContext(req: Request): Promise<Context | null> {
  const who = req.headers.get("x-test-user");
  return who === "admin" ? admin : who === "member" ? member : null;
}

function baseConfig(overrides: Partial<PlugboardConfig> = {}): PlugboardConfig {
  return {
    baseURL: ORIGIN,
    secret: "s".repeat(32),
    store: createMemoryStore(),
    getContext,
    dangerouslyAllowPrivateNetwork: true,
    ...overrides,
  };
}

const noModules = () =>
  Object.fromEntries(MODULE_NAMES.map((n) => [n, { routes: [] as Route[] }])) as unknown as Record<
    ModuleName,
    Module
  >;

/** Records the inputs the test modules' api functions receive. */
const calls: Record<string, unknown> = {};

/** Test modules: thin api functions that authorize like real ones, plus two raw routes. */
function testModules(): Record<ModuleName, Module> {
  return {
    ...noModules(),
    catalog: {
      routes: [],
      api: (deps) => ({
        catalog: {
          async list(ctx, input) {
            await deps.authorize(ctx, "catalog.read");
            calls["catalog.list"] = input;
            // `secret` is not part of the output schema, so the handler drops it.
            return { items: [], secret: "never sent" } as never;
          },
        },
      }),
    },
    policy: {
      routes: [],
      api: (deps) => ({
        connectors: {
          async setPolicy(ctx, input) {
            await deps.authorize(ctx, "connector.manage", { type: "connector", id: input.id });
            calls["connectors.setPolicy"] = input;
            return input.policy;
          },
        },
      }),
    },
    connectors: {
      routes: [],
      api: (deps) => ({
        connectors: {
          async delete(ctx, input) {
            await deps.authorize(ctx, "connector.manage", { type: "connector", id: input.id });
            calls["connectors.delete"] = input;
          },
        },
      }),
    },
    connections: {
      routes: [],
      api: (deps) => ({
        connections: {
          async tools(ctx, input) {
            await deps.authorize(ctx, "connector.read", { type: "connector", id: input.id });
            calls["connections.tools"] = input;
            return { tools: [], fetchedAt: null };
          },
        },
      }),
    },
    skills: {
      routes: [],
      api: (deps) => ({
        skills: {
          async get(ctx, input) {
            await deps.authorize(ctx, "skill.read");
            calls["skills.get"] = input;
            throw new Error("unused");
          },
          async readFile(ctx, input) {
            await deps.authorize(ctx, "skill.read");
            if (input.path === "missing.md") return null;
            return input.path.endsWith(".bin")
              ? new Uint8Array([0xff, 0xfe, 0x00])
              : new TextEncoder().encode(`<script>${input.path}</script>`);
          },
          async writeFile(ctx, input) {
            // A personal skill owned by u_member.
            await deps.authorize(ctx, "skill.personal.manage", {
              type: "skill",
              id: input.id,
              ownerUserId: "u_member",
            });
            calls["skills.writeFile"] = input;
          },
        },
      }),
    },
    "skill-sources": {
      routes: [],
      api: (deps) => ({
        skills: {
          async search(ctx, input) {
            await deps.authorize(ctx, "skill.read");
            calls["skills.search"] = input;
            return { items: [] };
          },
          async upload(ctx, input) {
            await deps.authorize(ctx, "skill.personal.manage", {
              type: "skill",
              id: "new",
              ownerUserId: ctx.userId,
            });
            calls["skills.upload"] = input;
            throw new Error("stop here");
          },
        },
      }),
    },
    tokens: {
      routes: [],
      api: (deps) => ({
        tokens: {
          async delete(ctx, input) {
            await deps.authorize(ctx, "token.manage", {
              type: "token",
              id: input.id,
              userId: "u_member",
            });
            calls["tokens.delete"] = input;
          },
        },
      }),
    },
    gateway: {
      routes: [
        {
          method: "POST",
          path: "/mcp",
          auth: "token",
          async handle({ ctx, input, req }) {
            calls.gateway = { ctx, input, body: await req.text() };
            return new Response("mcp", { status: 200 });
          },
        },
      ],
    },
    oauth: {
      routes: [
        {
          method: "GET",
          path: "/oauth/callback",
          auth: "public",
          async handle({ ctx, input }) {
            calls.callback = { ctx, input };
            return new Response(null, { status: 303, headers: { location: "/done" } });
          },
        },
      ],
    },
  };
}

function caps(overrides: Partial<PlugboardConfig> = {}) {
  return createCaps(baseConfig(overrides), testModules());
}

interface Req {
  method?: string;
  user?: "admin" | "member";
  origin?: string | null;
  site?: string;
  json?: unknown;
  body?: BodyInit;
  type?: string;
  headers?: Record<string, string>;
}

function request(path: string, opts: Req = {}): Request {
  const method = opts.method ?? "GET";
  const headers = new Headers(opts.headers);
  if (opts.user) headers.set("x-test-user", opts.user);
  const stateChanging = method !== "GET";
  if (opts.origin !== null && (opts.origin || stateChanging)) {
    headers.set("origin", opts.origin ?? ORIGIN);
  }
  if (opts.site) headers.set("sec-fetch-site", opts.site);
  let body = opts.body;
  if (opts.json !== undefined) {
    body = JSON.stringify(opts.json);
    headers.set("content-type", "application/json");
  }
  if (opts.type) headers.set("content-type", opts.type);
  return new Request(`${BASE}${path}`, { method, headers, body });
}

async function errorOf(res: Response) {
  return ((await res.json()) as { error: { code: string; details?: unknown } }).error;
}

describe("routing", () => {
  test("static segments win over parameters (/skills/search before /skills/:id)", async () => {
    const c = caps();
    const res = await c.handler(request("/skills/search?q=pdf", { user: "member" }));
    expect(res.status).toBe(200);
    expect(calls["skills.search"]).toEqual({ q: "pdf" });
    await expect(c.handler(request("/skills/skl_1", { user: "member" }))).rejects.toThrow("unused");
    expect(calls["skills.get"]).toEqual({ id: "skl_1" });
  });

  test("404 outside basePath and for unknown paths, as JSON", async () => {
    const c = caps();
    for (const url of [
      `${ORIGIN}/elsewhere`,
      `${ORIGIN}/api/plugboardx`,
      `${BASE}`,
      `${BASE}/nope`,
    ]) {
      const res = await c.handler(new Request(url));
      expect(res.status, url).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/json");
      expect((await errorOf(res)).code).toBe("not_found");
    }
  });

  test("405 with an Allow header (the gateway's GET and DELETE)", async () => {
    const c = caps();
    for (const method of ["GET", "DELETE"]) {
      const res = await c.handler(request("/mcp", { method }));
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
      expect(await errorOf(res)).toMatchObject({
        code: "method_not_allowed",
        details: { allow: ["POST"] },
      });
    }
  });

  test("honours a custom basePath", async () => {
    const c = caps({ basePath: "/pb" });
    expect((await c.handler(new Request(`${ORIGIN}/pb/catalog`))).status).toBe(401);
    expect((await c.handler(new Request(`${BASE}/catalog`))).status).toBe(404);
  });

  test("handlers are all the same function", () => {
    const c = caps();
    expect(new Set(Object.values(c.handlers))).toEqual(new Set([c.handler]));
  });
});

describe("context", () => {
  test("401 without a context; getContext is called with the request", async () => {
    const spy = vi.fn(getContext);
    const c = caps({ getContext: spy });
    const req = request("/catalog");
    const res = await c.handler(req);
    expect(res.status).toBe(401);
    expect((await errorOf(res)).code).toBe("unauthorized");
    expect(spy).toHaveBeenCalledWith(req);
  });

  test("public and token routes get ctx null and never call getContext", async () => {
    const spy = vi.fn(getContext);
    const c = caps({ getContext: spy });
    const cb = await c.handler(request("/oauth/callback?code=c&state=s", { user: "admin" }));
    expect(cb.status).toBe(303);
    expect(calls.callback).toEqual({ ctx: null, input: { code: "c", state: "s" } });
    const mcp = await c.handler(
      request("/mcp", {
        method: "POST",
        origin: "https://evil.example",
        body: "{}",
        type: "text/plain",
      }),
    );
    expect(mcp.status).toBe(200);
    // No CSRF or content-type rule, and the body is left for the gateway to read.
    expect(calls.gateway).toEqual({ ctx: null, input: {}, body: "{}" });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("parsing into the caps.api input", () => {
  test("query strings are parsed by the table's schema", async () => {
    const c = caps();
    await c.handler(request("/connectors/con_1/tools?refresh=1", { user: "member" }));
    expect(calls["connections.tools"]).toEqual({ id: "con_1", refresh: true });
    const bad = await c.handler(request("/connectors/con_1/tools?refresh=yes", { user: "member" }));
    expect(bad.status).toBe(400);
    expect(await errorOf(bad)).toMatchObject({
      code: "validation",
      details: { issues: [expect.objectContaining({ path: ["query", "refresh"] })] },
    });
  });

  test("a bodyKey wraps the body; path params win over body fields", async () => {
    const c = caps();
    const policy = { default: "ask", tools: { search: "allow" } };
    const res = await c.handler(
      request("/connectors/con_1/policy", { method: "PUT", user: "admin", json: policy }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(policy);
    expect(calls["connectors.setPolicy"]).toEqual({ id: "con_1", policy });
  });

  test("an invalid body is a validation error with body-prefixed paths", async () => {
    const c = caps();
    const res = await c.handler(
      request("/connectors/con_1/policy", { method: "PUT", user: "admin", json: { default: "x" } }),
    );
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({
      code: "validation",
      details: { issues: [expect.objectContaining({ path: ["body", "default"] })] },
    });
    const broken = await c.handler(
      request("/connectors/con_1/policy", {
        method: "PUT",
        user: "admin",
        body: "{",
        type: "application/json",
      }),
    );
    expect(await errorOf(broken)).toMatchObject({ code: "validation" });
  });

  test("an encoded slash cannot smuggle ../ into a file path", async () => {
    const c = caps();
    delete calls["skills.writeFile"];
    const res = await c.handler(
      request("/skills/skl_1/files/..%2F..%2Fsecret", {
        method: "PUT",
        user: "member",
        body: "x",
        type: "application/octet-stream",
      }),
    );
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({
      code: "validation",
      details: { issues: [expect.objectContaining({ code: "invalid_path" })] },
    });
    expect(calls["skills.writeFile"]).toBeUndefined();
  });

  test("a bytes body becomes content", async () => {
    const c = caps();
    const res = await c.handler(
      request("/skills/skl_1/files/scripts/run.sh", {
        method: "PUT",
        user: "member",
        body: new Uint8Array([1, 2, 3]),
        type: "application/octet-stream",
      }),
    );
    expect(res.status).toBe(204);
    expect(calls["skills.writeFile"]).toEqual({
      id: "skl_1",
      path: "scripts/run.sh",
      content: new Uint8Array([1, 2, 3]),
    });
  });

  test("multipart fields are parsed, the file as bytes", async () => {
    const c = caps();
    const form = new FormData();
    form.set("scope", "personal");
    form.set("file", new Blob([new Uint8Array([80, 75, 3, 4])]), "skill.zip");
    const req = new Request(`${BASE}/skills/upload`, {
      method: "POST",
      headers: { origin: ORIGIN, "x-test-user": "member" },
      body: form,
    });
    await expect(c.handler(req)).rejects.toThrow("stop here");
    expect(calls["skills.upload"]).toEqual({
      scope: "personal",
      file: new Uint8Array([80, 75, 3, 4]),
    });
  });

  test("api results are validated, dropping undeclared keys; void is 204", async () => {
    const c = caps();
    const res = await c.handler(request("/catalog?q=no", { user: "member" }));
    expect(await res.json()).toEqual({ items: [] });
    expect(calls["catalog.list"]).toEqual({ q: "no" });
    const del = await c.handler(request("/connectors/con_1", { method: "DELETE", user: "admin" }));
    expect(del.status).toBe(204);
    expect(await del.text()).toBe("");
  });
});

describe("permissions through the handler", () => {
  test("default rules: a member cannot manage connectors, an admin can", async () => {
    const c = caps();
    const put = (user: "admin" | "member") =>
      c.handler(request("/connectors/con_1/policy", { method: "PUT", user, json: {} }));
    const res = await put("member");
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toEqual({
      code: "forbidden",
      message: "Not allowed: connector.manage",
      details: { action: "connector.manage" },
    });
    expect((await put("admin")).status).toBe(200);
  });

  test("an authorize override replaces the role check", async () => {
    const c = caps({
      authorize: (ctx, action) => ctx.role === "member" || action !== "catalog.read",
    });
    expect(
      (
        await c.handler(
          request("/connectors/con_1/policy", { method: "PUT", user: "member", json: {} }),
        )
      ).status,
    ).toBe(200);
    expect((await c.handler(request("/catalog", { user: "admin" }))).status).toBe(403);
  });

  test("own only holds even when authorize allows everything", async () => {
    const c = caps({ authorize: () => true });
    const del = (user: "admin" | "member") =>
      c.handler(request("/tokens/pat_1", { method: "DELETE", user }));
    expect((await del("admin")).status).toBe(403);
    expect((await del("member")).status).toBe(204);
    const write = (user: "admin" | "member") =>
      c.handler(
        request("/skills/skl_1/files/SKILL.md", {
          method: "PUT",
          user,
          body: "x",
          type: "application/octet-stream",
        }),
      );
    expect((await write("admin")).status).toBe(403);
    expect((await write("member")).status).toBe(204);
  });
});

describe("CSRF and content types (security.md §3)", () => {
  const put = (opts: Req) =>
    caps().handler(
      request("/connectors/con_1/policy", { method: "PUT", user: "admin", json: {}, ...opts }),
    );

  test("a state-changing request from another origin is rejected", async () => {
    const res = await put({ origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toMatchObject({ code: "forbidden" });
    expect((await put({ origin: null })).status).toBe(403);
    expect((await put({ origin: `${ORIGIN}:8443` })).status).toBe(403);
  });

  test("Sec-Fetch-Site: same-origin is accepted without Origin", async () => {
    expect((await put({ origin: null, site: "same-origin" })).status).toBe(200);
    expect((await put({ origin: null, site: "same-site" })).status).toBe(403);
  });

  test("the CSRF check runs before the context is resolved", async () => {
    const spy = vi.fn(getContext);
    const res = await caps({ getContext: spy }).handler(
      request("/connectors/con_1", {
        method: "DELETE",
        user: "admin",
        origin: "https://evil.example",
      }),
    );
    expect(res.status).toBe(403);
    expect(spy).not.toHaveBeenCalled();
  });

  test("GET needs no Origin", async () => {
    const res = await caps().handler(request("/catalog", { user: "member", origin: null }));
    expect(res.status).toBe(200);
  });

  test.each([
    ["text/plain", "application/json"],
    ["application/x-www-form-urlencoded", "application/json"],
    ["multipart/form-data; boundary=x", "application/json"],
  ])("a JSON route rejects %s", async (type) => {
    const res = await put({ json: undefined, body: "{}", type });
    expect(res.status).toBe(400);
    expect(await errorOf(res)).toMatchObject({
      code: "validation",
      details: { issues: [expect.objectContaining({ code: "invalid_content_type" })] },
    });
  });

  test("a JSON route accepts a charset parameter", async () => {
    expect((await put({ type: "application/json; charset=utf-8" })).status).toBe(200);
  });

  test("a skill file PUT needs application/octet-stream", async () => {
    const res = await caps().handler(
      request("/skills/skl_1/files/a.md", {
        method: "PUT",
        user: "member",
        body: "x",
        type: "text/plain",
      }),
    );
    expect(res.status).toBe(400);
  });
});

describe("body limits (security.md §3)", () => {
  test("JSON over 1 MB is too_large, and a stream is cut off at the limit", async () => {
    const c = caps();
    const big = JSON.stringify({ tools: { x: "a".repeat(BODY_LIMITS.json) } });
    const res = await c.handler(
      request("/connectors/con_1/policy", {
        method: "PUT",
        user: "admin",
        body: big,
        type: "application/json",
      }),
    );
    expect(res.status).toBe(413);
    expect(await errorOf(res)).toEqual({
      code: "too_large",
      message: "Request body too large",
      details: { limit: 1024 * 1024 },
    });

    // A stream with no Content-Length is cut off as soon as it passes the limit.
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(256 * 1024));
        if (pulled > 100) controller.close();
      },
    });
    const streamed = await c.handler(
      new Request(`${BASE}/skills/skl_1/files/big.bin`, {
        method: "PUT",
        headers: {
          origin: ORIGIN,
          "x-test-user": "member",
          "content-type": "application/octet-stream",
        },
        body: stream,
        duplex: "half",
      } as RequestInit),
    );
    expect(streamed.status).toBe(413);
    expect(pulled).toBeLessThan(10);
  });

  test("a declared Content-Length over the limit is refused before reading", async () => {
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(16));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    ); // pull only when read
    const res = await caps().handler(
      new Request(`${BASE}/skills/upload`, {
        method: "POST",
        headers: {
          origin: ORIGIN,
          "x-test-user": "member",
          "content-type": "multipart/form-data; boundary=b",
          "content-length": String(6 * 1024 * 1024 + 1),
        },
        body: stream,
        duplex: "half",
      } as RequestInit),
    );
    expect(res.status).toBe(413);
    expect((await errorOf(res)).details).toEqual({ limit: 6 * 1024 * 1024 });
    expect(pulled).toBe(0);
  });

  test("a file of exactly 1 MB is accepted", async () => {
    const res = await caps().handler(
      request("/skills/skl_1/files/big.bin", {
        method: "PUT",
        user: "member",
        body: new Uint8Array(BODY_LIMITS.bytes),
        type: "application/octet-stream",
      }),
    );
    expect(res.status).toBe(204);
  });
});

describe("readBody, for module routes that read their own body", () => {
  test("returns the bytes under the limit and refuses more", async () => {
    const req = (body: string) => new Request(`${BASE}/mcp`, { method: "POST", body });
    expect(new TextDecoder().decode(await readBody(req("hello"), 5))).toBe("hello");
    await expect(readBody(req("hello!"), 5)).rejects.toMatchObject({
      code: "too_large",
      details: { limit: 5 },
    });
  });
});

describe("skill file responses (security.md §3)", () => {
  test("text is served as text/plain, never rendered", async () => {
    const res = await caps().handler(request("/skills/skl_1/files/x.html", { user: "member" }));
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.headers)).toMatchObject({
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      "content-disposition": "attachment",
    });
    expect(await res.text()).toBe("<script>x.html</script>");
  });

  test("other bytes are application/octet-stream; a missing file is 404", async () => {
    const c = caps();
    const bin = await c.handler(request("/skills/skl_1/files/x.bin", { user: "member" }));
    expect(bin.headers.get("content-type")).toBe("application/octet-stream");
    expect(new Uint8Array(await bin.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xfe, 0x00]));
    const missing = await c.handler(request("/skills/skl_1/files/missing.md", { user: "member" }));
    expect(missing.status).toBe(404);
  });
});

describe("caps.api.purge (integration.md §7)", () => {
  async function seeded() {
    const store = createMemoryStore();
    const orgSkill = await store.skills.create(skillRow({ orgId: "org_a", name: "org-skill" }));
    const mine = await store.skills.create(
      skillRow({ orgId: "org_a", ownerUserId: "u_member", name: "mine" }),
    );
    const elsewhere = await store.skills.create(
      skillRow({ orgId: "org_b", ownerUserId: "u_member", name: "mine" }),
    );
    return { store, orgSkill, mine, elsewhere };
  }
  const recording = () => {
    const deleted: unknown[] = [];
    const skillFiles: SkillFiles = {
      list: async () => [],
      read: async () => null,
      write: async () => {},
      delete: async (ref, path) => {
        deleted.push({ ref, path });
      },
    };
    return { skillFiles, deleted };
  };

  test("deletes the rows, then calls SkillFiles.delete with each deleted skill's ref", async () => {
    const { store, mine } = await seeded();
    const { skillFiles, deleted } = recording();
    const c = createCaps(baseConfig({ store, skillFiles }), noModules());
    await c.api.purge({ orgId: "org_a", userId: "u_member" });
    expect(deleted).toEqual([
      {
        ref: { id: mine.id, orgId: "org_a", ownerUserId: "u_member", name: "mine" },
        path: undefined,
      },
    ]);
    expect((await store.skills.list("org_a", "u_member")).map((s) => s.name)).toEqual([
      "org-skill",
    ]);
  });

  test("a whole organization", async () => {
    const { store, orgSkill, mine } = await seeded();
    const { skillFiles, deleted } = recording();
    await createCaps(baseConfig({ store, skillFiles }), noModules()).api.purge({ orgId: "org_a" });
    expect(deleted.map((d) => (d as { ref: { id: string } }).ref.id).sort()).toEqual(
      [orgSkill.id, mine.id].sort(),
    );
  });

  test("the default SkillFiles deletes the files from the store", async () => {
    const { store, mine } = await seeded();
    await store.skillFiles.write(mine.id, "SKILL.md", new Uint8Array([1]));
    await createCaps(baseConfig({ store }), noModules()).api.purge({ userId: "u_member" });
    expect(await store.skillFiles.list(mine.id)).toEqual([]);
  });

  test("keeps deleting files when one fails, then reports the failures", async () => {
    const { store } = await seeded();
    const tried: string[] = [];
    const skillFiles: SkillFiles = {
      ...recording().skillFiles,
      delete: async (ref) => {
        tried.push(ref.id);
        if (tried.length === 1) throw new Error("disk");
      },
    };
    const c = createCaps(baseConfig({ store, skillFiles }), noModules());
    await expect(c.api.purge({ orgId: "org_a" })).rejects.toThrow(AggregateError);
    expect(tried).toHaveLength(2);
  });

  test("an empty target is a validation error from the store", async () => {
    const c = createCaps(baseConfig(), noModules());
    await expect(c.api.purge({})).rejects.toMatchObject({ code: "validation" });
  });
});

describe("plugboard()", () => {
  test("throws PlugboardConfigError on an invalid config", () => {
    expect(() => plugboard({ ...baseConfig(), secret: "short" })).toThrow(PlugboardConfigError);
  });

  test("wires the real module stubs: unimplemented work throws only where it is called", async () => {
    const c = plugboard(baseConfig());
    expect(c.config.basePath).toBe("/api/plugboard");
    // A table route whose caps.api function no module implements yet; whoever implements
    // the skills module moves this to another unimplemented route.
    await expect(c.handler(request("/skills/search?q=pdf", { user: "member" }))).rejects.toThrow(
      /caps\.api\.skills\.search is not implemented yet/,
    );
    // Whoever implements the skill-sources module (#20) moves this to another unimplemented api.
    await expect(c.api.skills.search(member, { q: "x" })).rejects.toThrow(/not implemented yet/);
    // A route without a caps.api function and no module route yet.
    await expect(c.handler(request("/mcp", { method: "POST" }))).rejects.toThrow(
      /POST \/mcp \(module gateway\) is not implemented yet/,
    );
    // The runtime stub (#9) is reached through caps.
    await expect(c.runtime({ orgId: "org_a" })).rejects.toThrow(/createRuntime/);
    // Errors that are not PlugboardErrors still answer 401 first when there is no context.
    expect((await c.handler(request("/catalog"))).status).toBe(401);
  });

  test("modules receive the shared services as ModuleDeps", async () => {
    let deps: Parameters<NonNullable<Module["api"]>>[0] | undefined;
    const store: Store = createMemoryStore();
    const c = createCaps(baseConfig({ store }), {
      ...noModules(),
      catalog: {
        routes: [],
        api: (d) => {
          deps = d;
          return {};
        },
      },
    });
    expect(deps?.config).toBe(c.config);
    expect(deps?.store).toBe(store);
    expect(typeof deps?.authorize).toBe("function");
    // The cipher uses the configured secrets (auth.md §3.1).
    const envelope = deps?.crypto.encrypt("plain", "connection:cnx_1") ?? "";
    expect(envelope).toMatch(/^pb1\./);
    expect(deps?.crypto.decrypt(envelope, "connection:cnx_1")).toBe("plain");
    // The checked fetch is wired in: a URL its policy refuses fails before any request.
    await expect(deps?.fetch("ftp://example.com", { purpose: "mcp" })).rejects.toMatchObject({
      code: "blocked_url",
    });
    // The catalog is loaded at startup (catalog.md §1.3).
    expect(deps?.catalog).toEqual(loadCatalog(c.config));
    expect(Object.isFrozen(deps?.catalog)).toBe(true);
    await expect(deps?.runtime.connect({} as never)).rejects.toThrow(/createRuntime/);
  });
});
