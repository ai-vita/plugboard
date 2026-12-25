// A fixture of the official MCP registry's list endpoint (catalog.md §1.2, testing.md §2):
// `GET /v0.1/servers?search=&version=latest&limit=&cursor=`, answering in the registry's own
// shape. Point `config.registry.url` at `url`.

import { json, listen } from "./http.ts";

/**
 * One server as the registry stores it (server.schema.json): `name` and `version` are required;
 * pass `remotes`, `packages`, `title` and the rest as the test needs, including invalid shapes.
 */
export interface RegistryServer {
  name: string;
  version: string;
  [field: string]: unknown;
}

export interface RegistryEntry {
  server: RegistryServer;
  /** Default true. Older versions of a server set it to false. */
  isLatest?: boolean;
  /** Default `active`. */
  status?: "active" | "deprecated" | "deleted";
}

export interface RegistryRequest {
  path: string;
  query: Record<string, string>;
}

export interface RegistryFixture {
  /** Origin of the server; use as `config.registry.url`. */
  url: string;
  requests: RegistryRequest[];
  close(): Promise<void>;
}

const OFFICIAL = "io.modelcontextprotocol.registry/official";
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;

/**
 * Like the registry: `search` matches a substring of the name, case-insensitively;
 * `version=latest` keeps latest versions; results are ordered by name, then version; the cursor
 * is `<name>:<version>` of the last item, and `metadata.nextCursor` is set while more remain.
 */
export async function startRegistryFixture(options: {
  servers: Array<RegistryServer | RegistryEntry>;
  /** Default a random port. A fixed one lets an app be configured before the fixture starts. */
  port?: number;
}): Promise<RegistryFixture> {
  const entries = options.servers
    .map((s): Required<RegistryEntry> => {
      const entry =
        "server" in s && typeof s.server === "object"
          ? (s as RegistryEntry)
          : { server: s as RegistryServer };
      return {
        server: entry.server,
        isLatest: entry.isLatest ?? true,
        status: entry.status ?? "active",
      };
    })
    // Plain code-unit order, the same order the cursor comparison below uses.
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const requests: RegistryRequest[] = [];

  const listening = await listen((request) => {
    const url = new URL(request.url);
    requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams) });
    if (request.method !== "GET" || url.pathname !== "/v0.1/servers") {
      return json({ title: "Not Found", status: 404 }, 404);
    }
    const q = url.searchParams;
    const limit = Number(q.get("limit") ?? DEFAULT_LIMIT);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      return json({ title: "Unprocessable Entity", status: 422, detail: "invalid limit" }, 422);
    }
    const search = q.get("search")?.toLowerCase();
    const version = q.get("version");
    const cursor = q.get("cursor");

    const matching = entries.filter(
      (e) =>
        e.status !== "deleted" &&
        (!search || e.server.name.toLowerCase().includes(search)) &&
        (!version || (version === "latest" ? e.isLatest : e.server.version === version)) &&
        (!cursor || key(e) > cursor),
    );
    const page = matching.slice(0, limit);
    const last = page.at(-1);
    return json({
      servers: page.map((e) => ({
        server: e.server,
        _meta: {
          [OFFICIAL]: {
            status: e.status,
            publishedAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
            isLatest: e.isLatest,
          },
        },
      })),
      metadata: {
        ...(last && matching.length > page.length ? { nextCursor: key(last) } : {}),
        count: page.length,
      },
    });
  }, options.port);

  return { url: listening.url, requests, close: () => listening.close() };
}

function key(entry: RegistryEntry): string {
  return `${entry.server.name}:${entry.server.version}`;
}
