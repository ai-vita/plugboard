// The HTTP handler (contracts.md §5, http-api.md §1, security.md §3): matches the route under
// basePath, checks CSRF, resolves the context, reads and parses the request with the route
// table's schemas, then calls the module's route or, for a table route with a `caps.api` name and
// no module route, the api function itself, and serializes its result by the table's response.

import type { z } from "zod";
import type { Api } from "./api.ts";
import type { RequestHandler, ResolvedConfig } from "./config.ts";
import { PlugboardError } from "./errors.ts";
import type { ModuleDeps, Route } from "./module.ts";
import { createRouter } from "./router.ts";
import { type RouteSpec, routeTable } from "./routes.ts";

const MB = 1024 * 1024;

/** Request body caps, applied before parsing (security.md §3). */
export const BODY_LIMITS = { json: MB, multipart: 6 * MB, bytes: MB } as const;

const CONTENT_TYPES = {
  json: "application/json",
  multipart: "multipart/form-data",
  bytes: "application/octet-stream",
} as const;

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function validation(message: string, issues: unknown[]): PlugboardError<"validation"> {
  return new PlugboardError("validation", message, { issues });
}

function zodIssues(where: "params" | "query" | "body", error: z.ZodError): unknown[] {
  return error.issues.map((issue) => ({ ...issue, path: [where, ...issue.path] }));
}

function parseWith(where: "params" | "query" | "body", schema: z.ZodType, value: unknown) {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw validation(`Invalid request ${where}`, zodIssues(where, result.error));
  }
  return result.data;
}

/** The media type without parameters, lowercased. */
function mediaType(req: Request): string {
  return (req.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

/**
 * Reads the whole body, failing with `too_large` as soon as it passes `limit` bytes. A module
 * route that reads its own body (the gateway's JSON-RPC) uses this with `BODY_LIMITS.json`.
 */
export async function readBody(req: Request, limit: number): Promise<Uint8Array> {
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) > limit) {
    throw new PlugboardError("too_large", "Request body too large", { limit });
  }
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new PlugboardError("too_large", "Request body too large", { limit });
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function readTypedBody(req: Request, spec: RouteSpec): Promise<unknown> {
  const body = spec.body;
  if (!body) return undefined;
  const expected = CONTENT_TYPES[body.type];
  if (mediaType(req) !== expected) {
    // Also what stops cross-site form posts: a form cannot send these types (security.md §3).
    throw validation(`Content-Type must be ${expected}`, [
      { code: "invalid_content_type", path: ["headers", "content-type"], expected },
    ]);
  }
  const bytes = await readBody(req, BODY_LIMITS[body.type]);
  switch (body.type) {
    case "bytes":
      return bytes;
    case "json": {
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        throw validation("Request body is not valid JSON", [
          { code: "invalid_json", path: ["body"], message: "not valid JSON" },
        ]);
      }
      return parseWith("body", body.schema, value);
    }
    case "multipart": {
      let form: FormData;
      try {
        form = await new Response(bytes as Uint8Array<ArrayBuffer>, {
          headers: { "content-type": req.headers.get("content-type") ?? "" },
        }).formData();
      } catch {
        throw validation("Request body is not valid multipart/form-data", [
          { code: "invalid_multipart", path: ["body"], message: "not valid multipart/form-data" },
        ]);
      }
      const fields: Record<string, unknown> = {};
      for (const [name, value] of form) {
        fields[name] =
          typeof value === "string" ? value : new Uint8Array(await value.arrayBuffer());
      }
      return parseWith("body", body.schema, fields);
    }
  }
}

/**
 * The `caps.api` input of a request: query, then body, then path params, so a body field can
 * never override a path parameter. A `bytes` body is `content`; `bodyKey` wraps the body.
 */
async function parseInput(
  req: Request,
  url: URL,
  spec: RouteSpec,
  params: Record<string, string>,
): Promise<unknown> {
  if (!spec.params && !spec.query && !spec.body) return {};
  const query = spec.query
    ? (parseWith("query", spec.query, Object.fromEntries(url.searchParams)) as object)
    : {};
  const body = await readTypedBody(req, spec);
  const bodyKey = spec.body?.type === "bytes" ? "content" : spec.bodyKey;
  const bodyFields =
    body === undefined ? {} : bodyKey ? { [bodyKey]: body } : (body as Record<string, unknown>);
  const parsedParams = spec.params ? (parseWith("params", spec.params, params) as object) : {};
  return { ...query, ...bodyFields, ...parsedParams };
}

function isUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** A skill file, served so that it never renders in the host's origin (security.md §3). */
export function fileResponse(bytes: Uint8Array): Response {
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    status: 200,
    headers: {
      "content-type": isUtf8(bytes) ? "text/plain; charset=utf-8" : "application/octet-stream",
      "x-content-type-options": "nosniff",
      "content-security-policy": "sandbox; default-src 'none'",
      "content-disposition": "attachment",
    },
  });
}

/** A `caps.api` result as the response the route table names. */
function serialize(spec: RouteSpec, result: unknown): Response {
  switch (spec.response.type) {
    case "json":
      // Parsing the output drops any key a view does not declare, so nothing else leaks.
      return Response.json(spec.response.schema.parse(result));
    case "empty":
      return new Response(null, { status: 204 });
    case "bytes":
      if (result === null) throw new PlugboardError("not_found", "File not found");
      return fileResponse(result as Uint8Array);
    default:
      throw new Error(
        `${spec.method} ${spec.path}: a ${spec.response.type} response needs a module route`,
      );
  }
}

/** The route a table entry gets when its module defines none: a thin wrapper over caps.api. */
function apiRoute(spec: RouteSpec, api: Omit<Api, "purge">): Route {
  return {
    method: spec.method,
    path: spec.path,
    auth: spec.auth,
    async handle({ ctx, input }) {
      const [ns, fn] = (spec.api as string).split(".") as [string, string];
      const call = (
        api as unknown as Record<
          string,
          Record<string, (c: unknown, i: unknown) => Promise<unknown>>
        >
      )[ns]?.[fn];
      if (!call) throw new Error(`caps.api.${spec.api} is missing`);
      return serialize(spec, await call(ctx, input));
    },
  };
}

function unimplementedRoute(spec: RouteSpec): Route {
  return {
    method: spec.method,
    path: spec.path,
    auth: spec.auth,
    async handle() {
      throw new Error(`${spec.method} ${spec.path} (module ${spec.module}) is not implemented yet`);
    },
  };
}

export interface HandlerOptions {
  config: ResolvedConfig;
  deps: ModuleDeps;
  /** Module routes by `METHOD path` (compose.ts). */
  routes: Map<string, Route>;
  api: Omit<Api, "purge">;
}

export function createHandler({ config, deps, routes, api }: HandlerOptions): RequestHandler {
  const router = createRouter(
    routeTable.map((spec: RouteSpec) => ({
      method: spec.method,
      path: spec.path,
      value: {
        spec,
        route:
          routes.get(`${spec.method} ${spec.path}`) ??
          (spec.api ? apiRoute(spec, api) : unimplementedRoute(spec)),
      },
    })),
  );
  const origin = new URL(config.baseURL).origin;
  const basePath = config.basePath;

  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname !== basePath && !url.pathname.startsWith(`${basePath}/`)) {
      throw new PlugboardError("not_found", "Not found");
    }
    const match = router.match(req.method, url.pathname.slice(basePath.length) || "/");
    if (match.kind === "not_found") throw new PlugboardError("not_found", "Not found");
    if (match.kind === "method_not_allowed") {
      throw new PlugboardError("method_not_allowed", `${req.method} is not allowed here`, {
        allow: match.allow,
      });
    }
    const { spec, route } = match.value;

    if (spec.auth === "context" && STATE_CHANGING.has(spec.method)) {
      const sameOrigin =
        req.headers.get("origin") === origin || req.headers.get("sec-fetch-site") === "same-origin";
      if (!sameOrigin) {
        throw new PlugboardError("forbidden", "Cross-site request rejected", {
          action: spec.action ?? spec.path,
        });
      }
    }

    const ctx = spec.auth === "context" ? await config.getContext(req) : null;
    if (spec.auth === "context" && !ctx) throw new PlugboardError("unauthorized", "Sign in first");

    const input = await parseInput(req, url, spec, match.params);
    return route.handle({ req, params: match.params, ctx, deps, input });
  }

  return async (req) => {
    try {
      return await handle(req);
    } catch (error) {
      if (!(error instanceof PlugboardError)) throw error;
      const headers =
        error.code === "method_not_allowed"
          ? { allow: (error.details as { allow: string[] }).allow.join(", ") }
          : undefined;
      return error.toResponse({ headers });
    }
  };
}
