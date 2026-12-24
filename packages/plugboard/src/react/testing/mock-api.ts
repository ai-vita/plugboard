// A mocked Plugboard API for the hook tests, built from the route table (src/core/routes.ts).
// It matches each request to a route the way the handler will (static segments win), parses
// params, query and body with the table's schemas, calls the test's handler for the route's
// `caps.api` name, and checks the handler's answer against the route's response schema. Any
// request the table does not allow is recorded in `problems`, so tests fail when the client
// and the route table drift apart.

import { PlugboardError } from "../../core/errors.ts";
import { type ApiName, type RouteSpec, routeTable } from "../../core/routes.ts";

export interface MockCall {
  api: ApiName;
  method: string;
  /** Path relative to basePath, with its query string. */
  path: string;
  params: Record<string, string>;
  query: Record<string, unknown>;
  body: unknown;
}

export type MockHandler = (input: {
  params: Record<string, string>;
  query: Record<string, unknown>;
  body: unknown;
  call: MockCall;
}) => unknown;

export interface MockApi {
  fetch: typeof fetch;
  calls: MockCall[];
  /** Requests that broke the route table: unknown routes, bad input, wrong output. */
  problems: string[];
  /** Calls of one `caps.api` name. */
  callsOf(api: ApiName): MockCall[];
  /** Replaces or adds handlers. */
  on(handlers: Partial<Record<ApiName, MockHandler>>): void;
}

function matchRoute(
  method: string,
  path: string,
): { spec: RouteSpec; params: Record<string, string> } | null {
  const segments = path.split("/").slice(1);
  let best: { spec: RouteSpec; params: Record<string, string>; statics: number } | null = null;
  for (const spec of routeTable as readonly RouteSpec[]) {
    if (spec.method !== method) continue;
    const pattern = spec.path.split("/").slice(1);
    const params: Record<string, string> = {};
    let statics = 0;
    let ok = true;
    for (let i = 0; i < pattern.length; i++) {
      const part = pattern[i] as string;
      if (part.startsWith("*")) {
        const rest = segments.slice(i);
        if (rest.length === 0) ok = false;
        else params[part.slice(1)] = rest.map(decodeURIComponent).join("/");
        break;
      }
      const segment = segments[i];
      if (segment === undefined) {
        ok = false;
        break;
      }
      if (part.startsWith(":")) params[part.slice(1)] = decodeURIComponent(segment);
      else if (part === segment) statics++;
      else {
        ok = false;
        break;
      }
      if (i === pattern.length - 1 && segments.length !== pattern.length) ok = false;
    }
    if (ok && (!best || statics > best.statics)) best = { spec, params, statics };
  }
  return best;
}

/** The bytes of a form file. jsdom's Blob is not the one Node's `Response` reads. */
function readBlob(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

export function createMockApi(
  handlers: Partial<Record<ApiName, MockHandler>> = {},
  basePath = "/api/plugboard",
): MockApi {
  const calls: MockCall[] = [];
  const problems: string[] = [];
  const current = { ...handlers };

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), "http://localhost");
    const method = init?.method ?? "GET";
    if (!url.pathname.startsWith(basePath)) {
      problems.push(`${method} ${url.pathname} is outside basePath ${basePath}`);
      return json({ error: { code: "not_found", message: "outside basePath" } }, 404);
    }
    const path = url.pathname.slice(basePath.length);
    const match = matchRoute(method, path);
    if (!match) {
      problems.push(`${method} ${path} is not in the route table`);
      return json({ error: { code: "not_found", message: "no such route" } }, 404);
    }
    const { spec } = match;
    const label = `${spec.method} ${spec.path}`;
    const fail = (what: string, error: unknown) => {
      problems.push(`${label}: ${what}: ${error instanceof Error ? error.message : String(error)}`);
      return json({ error: { code: "validation", message: what, details: { issues: [] } } }, 400);
    };

    let params: Record<string, string> = match.params;
    let query: Record<string, unknown> = {};
    let body: unknown;
    try {
      if (spec.params) params = spec.params.parse(params) as Record<string, string>;
    } catch (e) {
      return fail("params", e);
    }
    const rawQuery = Object.fromEntries(url.searchParams);
    if (spec.query) {
      try {
        query = spec.query.parse(rawQuery) as Record<string, unknown>;
      } catch (e) {
        return fail("query", e);
      }
    } else if (url.search) {
      return fail("query", new Error(`the route takes no query, got ${url.search}`));
    }
    const headers = new Headers(init?.headers);
    if (spec.body?.type === "json") {
      if (headers.get("content-type") !== "application/json")
        return fail("content type", new Error(String(headers.get("content-type"))));
      try {
        body = spec.body.schema.parse(JSON.parse(String(init?.body)));
      } catch (e) {
        return fail("body", e);
      }
    } else if (spec.body?.type === "multipart") {
      // The browser adds the content type with its boundary; one set by hand would lack it.
      if (!(init?.body instanceof FormData) || headers.has("content-type"))
        return fail("body", new Error("expected a FormData without a content type"));
      const fields: Record<string, unknown> = {};
      for (const [name, value] of init.body)
        fields[name] = typeof value === "string" ? value : await readBlob(value);
      try {
        body = spec.body.schema.parse(fields);
      } catch (e) {
        return fail("body", e);
      }
    } else if (spec.body?.type === "bytes") {
      if (headers.get("content-type") !== "application/octet-stream")
        return fail("content type", new Error(String(headers.get("content-type"))));
      // Not instanceof: jsdom and Node, whose TextEncoder this is, have a Uint8Array each.
      if (!ArrayBuffer.isView(init?.body)) return fail("body", new Error("expected bytes"));
      body = init.body;
    } else if (init?.body !== undefined && init.body !== null) {
      return fail("body", new Error("the route takes no body"));
    }

    const api = spec.api as ApiName;
    const call: MockCall = { api, method, path: `${path}${url.search}`, params, query, body };
    calls.push(call);
    const handler = current[api];
    if (!handler) {
      problems.push(`${label}: no handler for ${api}`);
      return json({ error: { code: "not_found", message: "no handler" } }, 404);
    }

    let result: unknown;
    try {
      result = await handler({ params, query, body, call });
    } catch (e) {
      if (e instanceof PlugboardError) return e.toResponse();
      throw e;
    }
    if (result instanceof Response) return result;
    if (spec.response.type === "empty") {
      if (result !== undefined) problems.push(`${label}: answered a body for a 204 route`);
      return new Response(null, { status: 204 });
    }
    if (spec.response.type === "json") {
      const checked = spec.response.schema.safeParse(result);
      if (!checked.success) problems.push(`${label}: response: ${checked.error.message}`);
      return json(result);
    }
    if (spec.response.type === "bytes") {
      if (!ArrayBuffer.isView(result)) problems.push(`${label}: answered no bytes`);
      return new Response(result as Uint8Array<ArrayBuffer>);
    }
    problems.push(`${label}: the mock does not serve ${spec.response.type} responses`);
    return new Response(null, { status: 500 });
  };

  return {
    fetch: fetchImpl as typeof fetch,
    calls,
    problems,
    callsOf: (api) => calls.filter((c) => c.api === api),
    on: (more) => Object.assign(current, more),
  };
}
