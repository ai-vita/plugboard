import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type McpFixture, startMcpServer } from "@ai-vita/plugboard-fixtures";
import { afterEach, describe, expect, test } from "vitest";
import { createCheckedFetch } from "../src/core/checked-fetch.ts";
import type { CatalogEntry, CheckedFetch, FetchPurpose } from "../src/core/types.ts";
import { type CliIo, checkEntry, formatCheck, main, parseEntries } from "./catalog-check.ts";

const closers: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function mcp(options: Parameters<typeof startMcpServer>[0]): Promise<McpFixture> {
  const fixture = await startMcpServer(options);
  closers.push(() => fixture.close());
  return fixture;
}

/** A plain HTTP server for answers the fixtures do not give (icons, odd 401s, errors). */
async function plain(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const entry = (
  fields: Partial<CatalogEntry> & Pick<CatalogEntry, "url" | "auth">,
): CatalogEntry => ({
  id: "fixture",
  title: "Fixture",
  description: "A local fixture server",
  ...fields,
});

const allow = { allowPrivateNetwork: true };

describe("checkEntry", () => {
  test("passes a server that answers initialize without credentials", async () => {
    const fixture = await mcp({ auth: "none" });
    const result = await checkEntry(entry({ url: fixture.mcpUrl, auth: "none" }), allow);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.lines).toEqual(["url: allowed", "initialize: 200 (plugboard-fixture 1.0.0)"]);
  });

  test("fails an entry that claims credentials for a server that needs none", async () => {
    const fixture = await mcp({ auth: "none" });
    const result = await checkEntry(entry({ url: fixture.mcpUrl, auth: "oauth" }), allow);
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([
      'initialize: answered without credentials, but auth is "oauth"',
    ]);
  });

  test("resolves OAuth metadata and records CIMD and DCR", async () => {
    const fixture = await mcp({ auth: "oauth" });
    const result = await checkEntry(entry({ url: fixture.mcpUrl, auth: "oauth" }), allow);
    expect(result.errors).toEqual([]);
    expect(result.lines).toEqual([
      "url: allowed",
      "initialize: 401 with a WWW-Authenticate challenge",
      "oauth: protected-resource metadata from WWW-Authenticate",
      `oauth: issuer ${fixture.authServer?.issuer}, CIMD yes, DCR yes`,
    ]);
  });

  test("needs requiresPreregisteredClient when the server has neither CIMD nor DCR", async () => {
    const fixture = await mcp({ auth: "oauth", authServer: { cimd: false, dcr: false } });
    const without = await checkEntry(entry({ url: fixture.mcpUrl, auth: "oauth" }), allow);
    expect(without.ok).toBe(false);
    expect(without.errors).toEqual([
      "oauth: the authorization server supports neither CIMD nor DCR, so the entry must set requiresPreregisteredClient: true",
    ]);
    expect(without.lines).toContain(`oauth: issuer ${fixture.authServer?.issuer}, CIMD no, DCR no`);

    const withFlag = await checkEntry(
      entry({ url: fixture.mcpUrl, auth: "oauth", requiresPreregisteredClient: true }),
      allow,
    );
    expect(withFlag.ok).toBe(true);
  });

  test("notes requiresPreregisteredClient that the server does not need, without failing", async () => {
    const fixture = await mcp({ auth: "oauth" });
    const result = await checkEntry(
      entry({ url: fixture.mcpUrl, auth: "oauth", requiresPreregisteredClient: true }),
      allow,
    );
    expect(result.ok).toBe(true);
    expect(result.lines.at(-1)).toMatch(/^oauth: note: requiresPreregisteredClient is set/);
  });

  test("falls back to the well-known protected-resource metadata URL", async () => {
    const fixture = await mcp({ auth: "oauth" });
    // Proxies the fixture but drops WWW-Authenticate, so discovery must use the well-known URL.
    const origin = await plain(async (req, res) => {
      const body = await new Promise<Buffer>((resolve) => {
        const chunks: Buffer[] = [];
        req
          .on("data", (c: Buffer) => chunks.push(c))
          .on("end", () => resolve(Buffer.concat(chunks)));
      });
      const upstream = await fetch(new URL(req.url ?? "/", fixture.url), {
        method: req.method ?? "GET",
        headers: Object.fromEntries(
          Object.entries(req.headers).filter(
            (e): e is [string, string] => typeof e[1] === "string" && e[0] !== "host",
          ),
        ),
        ...(body.length > 0 && { body: new Uint8Array(body) }),
      });
      const headers = Object.fromEntries(
        [...upstream.headers].filter(
          ([name]) =>
            ![
              "www-authenticate",
              "content-length",
              "content-encoding",
              "transfer-encoding",
            ].includes(name),
        ),
      );
      const text = await upstream.text();
      // The metadata names the fixture as the resource; point it at this proxy instead.
      res
        .writeHead(upstream.status, headers)
        .end(text.replaceAll(fixture.url, `http://${req.headers.host}`));
    });
    const result = await checkEntry(entry({ url: `${origin}/mcp`, auth: "oauth" }), allow);
    expect(result.errors).toEqual([]);
    expect(result.lines).toContain("initialize: 401");
    expect(result.lines).toContain("oauth: protected-resource metadata from the well-known URL");
  });

  test("fails OAuth when the protected-resource metadata does not resolve", async () => {
    const url = await plain((_req, res) => {
      res.writeHead(401, { "content-type": "application/json" }).end('{"error":"unauthorized"}');
    });
    const result = await checkEntry(entry({ url: `${url}/mcp`, auth: "oauth" }), allow);
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/^oauth: protected-resource metadata did not resolve: /);
  });

  test("fails OAuth when the authorization server has no metadata", async () => {
    const url = await plain((req, res) => {
      if (req.url === "/.well-known/oauth-protected-resource/mcp") {
        const self = `http://${req.headers.host}`;
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ resource: `${self}/mcp`, authorization_servers: [self] }));
        return;
      }
      res
        .writeHead(req.url === "/mcp" ? 401 : 404, { "content-type": "application/json" })
        .end("{}");
    });
    const result = await checkEntry(entry({ url: `${url}/mcp`, auth: "oauth" }), allow);
    expect(result.errors).toEqual([`oauth: no authorization-server metadata for ${url}`]);
  });

  test("passes API-key servers only when the entry declares headers", async () => {
    const fixture = await mcp({ auth: "headers" });
    const headers = [{ name: "X-API-Key", description: "API key" }];
    const ok = await checkEntry(entry({ url: fixture.mcpUrl, auth: "headers", headers }), allow);
    expect(ok.errors).toEqual([]);
    expect(ok.lines).toEqual(["url: allowed", "initialize: 401", "headers: X-API-Key"]);

    const missing = await checkEntry(entry({ url: fixture.mcpUrl, auth: "headers" }), allow);
    expect(missing.errors).toEqual([
      'headers: auth is "headers" but the entry declares no headers',
    ]);

    const none = await checkEntry(entry({ url: fixture.mcpUrl, auth: "none" }), allow);
    expect(none.errors).toEqual(['initialize: needs credentials, but auth is "none"']);
  });

  test("fails a server that answers initialize with another error", async () => {
    const url = await plain((_req, res) => {
      res.writeHead(500, { "content-type": "text/plain" }).end("boom");
    });
    const result = await checkEntry(entry({ url: `${url}/mcp`, auth: "none" }), allow);
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/^initialize: The MCP server failed/);
  });

  test("checks the icon's status and content type", async () => {
    const fixture = await mcp({ auth: "none" });
    const icons = await plain((req, res) => {
      if (req.url === "/icon.png") res.writeHead(200, { "content-type": "image/png" }).end("png");
      else if (req.url === "/page") res.writeHead(200, { "content-type": "text/html" }).end("<p>");
      else res.writeHead(404).end();
    });
    const check = (iconUrl: string) =>
      checkEntry(entry({ url: fixture.mcpUrl, auth: "none", iconUrl }), allow);

    const ok = await check(`${icons}/icon.png`);
    expect(ok.ok).toBe(true);
    expect(ok.lines.at(-1)).toBe("icon: 200 image/png");
    expect((await check(`${icons}/page`)).errors).toEqual(["icon: 200 text/html"]);
    expect((await check(`${icons}/missing`)).errors).toEqual(["icon: 404 no content type"]);
  });

  test("refuses private and http URLs without the private-network flag", async () => {
    const fixture = await mcp({ auth: "none" });
    const result = await checkEntry(entry({ url: fixture.mcpUrl, auth: "none" }));
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/^url: this URL is not allowed/);
    expect(result.lines).toEqual([]);
  });

  test("refuses a private icon URL without the flag, through the checked fetch", async () => {
    const result = await checkEntry(
      entry({
        url: "https://example.invalid/mcp",
        auth: "none",
        iconUrl: "https://127.0.0.1/i.png",
      }),
    );
    expect(result.errors.some((e) => e.startsWith("icon: "))).toBe(true);
  });
});

/**
 * A server that answers 401 at `/mcp` and serves the given protected-resource and
 * authorization-server metadata, with the resource and issuer filled in from its own origin.
 */
async function oauthStub(fields: {
  resource?: (self: string) => string;
  metadata?: Record<string, unknown>;
}): Promise<string> {
  return plain((req, res) => {
    const self = `http://${req.headers.host}`;
    const send = (body: unknown) =>
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (req.url === "/.well-known/oauth-protected-resource/mcp") {
      return send({
        resource: fields.resource ? fields.resource(self) : `${self}/mcp`,
        authorization_servers: [self],
      });
    }
    if (req.url === "/.well-known/oauth-authorization-server") {
      return send({
        issuer: self,
        authorization_endpoint: `${self}/authorize`,
        token_endpoint: `${self}/token`,
        registration_endpoint: `${self}/register`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        ...fields.metadata,
      });
    }
    res.writeHead(req.url === "/mcp" ? 401 : 404, { "content-type": "application/json" }).end("{}");
  });
}

describe("checkEntry: what the connect flow would refuse", () => {
  test("passes the stub as it is, so the cases below fail for their one reason", async () => {
    const url = await oauthStub({});
    const result = await checkEntry(entry({ url: `${url}/mcp`, auth: "oauth" }), allow);
    expect(result.errors).toEqual([]);
  });

  test("fails protected-resource metadata for another resource", async () => {
    const url = await oauthStub({ resource: () => "https://elsewhere.test/other" });
    const result = await checkEntry(entry({ url: `${url}/mcp`, auth: "oauth" }), allow);
    expect(result.errors).toEqual([
      `oauth: the protected-resource metadata is for https://elsewhere.test/other, not ${url}/mcp`,
    ]);
  });

  test("fails an authorization server without the code response type or S256", async () => {
    const noCode = await oauthStub({ metadata: { response_types_supported: ["token"] } });
    expect(
      (await checkEntry(entry({ url: `${noCode}/mcp`, auth: "oauth" }), allow)).errors,
    ).toEqual([
      "oauth: the authorization server does not support the authorization code response type",
    ]);
    const plainPkce = await oauthStub({
      metadata: { code_challenge_methods_supported: ["plain"] },
    });
    expect(
      (await checkEntry(entry({ url: `${plainPkce}/mcp`, auth: "oauth" }), allow)).errors,
    ).toEqual(["oauth: the authorization server does not support PKCE with S256"]);
  });

  test("fails headers on an entry whose auth is not headers, and bad declarations", async () => {
    const fixture = await mcp({ auth: "oauth" });
    const result = await checkEntry(
      entry({ url: fixture.mcpUrl, auth: "oauth", headers: [{ name: "X-API-Key" }] }),
      allow,
    );
    expect(result.errors).toEqual([
      'headers: declared, but auth is "oauth"; a server that answers 401 would connect with API-key headers',
    ]);

    const keyed = await mcp({ auth: "headers" });
    const reserved = await checkEntry(
      entry({
        url: keyed.mcpUrl,
        auth: "headers",
        headers: [{ name: "Content-Type" }, { name: "X-Key", value: "{key}" }],
      }),
      allow,
    );
    expect(reserved.errors).toEqual([
      "headers: headers.0.name: Content-Type is set by Plugboard",
      "headers: headers.1.value: {key} is not declared in variables",
    ]);
  });

  test("fails a headers entry whose server needs no credentials", async () => {
    const fixture = await mcp({ auth: "none" });
    const result = await checkEntry(
      entry({ url: fixture.mcpUrl, auth: "headers", headers: [{ name: "X-API-Key" }] }),
      allow,
    );
    expect(result.errors).toEqual([
      'initialize: answered without credentials, but auth is "headers"',
    ]);
  });

  test("cuts off a server that opens a stream and never answers initialize", async () => {
    const url = await plain((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.flushHeaders();
    });
    const started = Date.now();
    const result = await checkEntry(entry({ url: `${url}/mcp`, auth: "none" }), {
      ...allow,
      initializeTimeoutMs: 300,
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toMatch(/^initialize: /);
  });

  test("sends every request through the checked fetch, with the right purposes", async () => {
    const fixture = await mcp({ auth: "oauth" });
    const icons = await plain((_req, res) => {
      res.writeHead(200, { "content-type": "image/png" }).end("png");
    });
    const checked = createCheckedFetch({ allowPrivateNetwork: true });
    const seen: [string, FetchPurpose][] = [];
    const fetch: CheckedFetch = (input, init) => {
      seen.push([new URL(input instanceof Request ? input.url : input).origin, init.purpose]);
      return checked(input, init);
    };
    const result = await checkEntry(
      entry({ url: fixture.mcpUrl, auth: "oauth", iconUrl: `${icons}/i.png` }),
      { ...allow, fetch },
    );
    expect(result.errors).toEqual([]);
    const purposes = new Set(seen.map(([, p]) => p));
    expect(purposes).toEqual(new Set(["mcp", "discovery", "metadata"]));
    expect(seen).toContainEqual([fixture.url, "mcp"]);
    expect(seen).toContainEqual([fixture.authServer?.url, "discovery"]);
    expect(seen).toContainEqual([icons, "metadata"]);
  });
});

describe("formatCheck", () => {
  test("prints the mark, the id and URL, then findings and errors", () => {
    expect(
      formatCheck({
        id: "acme",
        url: "https://mcp.acme.test/mcp",
        ok: false,
        lines: ["url: allowed"],
        errors: ["initialize: boom"],
      }),
    ).toBe("FAIL acme  https://mcp.acme.test/mcp\n       url: allowed\n     ✗ initialize: boom");
  });
});

describe("parseEntries", () => {
  test("is the startup check of catalog.json without the flag", () => {
    expect(() =>
      parseEntries([entry({ url: "http://mcp.acme.test/mcp", auth: "none" })], {
        allowHttp: false,
      }),
    ).toThrow(/https URL/);
    expect(() =>
      parseEntries([{ ...entry({ url: "https://a.test/mcp", auth: "none" }), extra: 1 }], {
        allowHttp: true,
      }),
    ).toThrow(/unknown catalog entry keys: extra/);
    const twice = entry({ url: "http://127.0.0.1/mcp", auth: "none" });
    expect(() => parseEntries([twice, twice], { allowHttp: true })).toThrow(
      /duplicate catalog id "fixture"/,
    );
  });
});

describe("main", () => {
  function io(files: Record<string, string> = {}, bundled: unknown = []) {
    const out: string[] = [];
    const err: string[] = [];
    const cli: CliIo = {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      readFile: async (path) => {
        const file = files[path];
        if (file === undefined) throw new Error(`ENOENT: ${path}`);
        return file;
      },
      bundled: async () => bundled,
    };
    return { cli, out, err };
  }

  test("checks every entry of a catalog file and exits 1 when one fails", async () => {
    const none = await mcp({ auth: "none" });
    const oauth = await mcp({ auth: "oauth" });
    const catalog = JSON.stringify([
      entry({ id: "open", url: none.mcpUrl, auth: "none" }),
      entry({ id: "wrong", url: oauth.mcpUrl, auth: "none" }),
    ]);
    const { cli, out, err } = io({ "c.json": catalog });
    const code = await main(["--catalog", "c.json", "--dangerously-allow-private-network"], cli);
    expect(err).toEqual([]);
    expect(code).toBe(1);
    expect(out[0]).toMatch(/^ok {3}open {2}http:\/\/127\.0\.0\.1/);
    expect(out[1]).toMatch(/^FAIL wrong /);
    expect(out.at(-1)).toBe("\n2 checked, 1 failed: wrong");
  });

  test("checks only the given ids and exits 0 when they pass", async () => {
    const none = await mcp({ auth: "none" });
    const catalog = JSON.stringify([
      entry({ id: "open", url: none.mcpUrl, auth: "none" }),
      entry({ id: "never", url: "http://127.0.0.1:9/mcp", auth: "none" }),
    ]);
    const { cli, out } = io({ "c.json": catalog });
    const code = await main(["open", "--catalog", "c.json"], cli, allow);
    expect(code).toBe(0);
    expect(out).toHaveLength(2);
    expect(out.at(-1)).toBe("\n1 checked, all passed");
  });

  test("takes ids after --", async () => {
    const none = await mcp({ auth: "none" });
    const catalog = JSON.stringify([entry({ id: "open", url: none.mcpUrl, auth: "none" })]);
    const { cli, out } = io({ "c.json": catalog });
    expect(await main(["--catalog", "c.json", "--", "open"], cli, allow)).toBe(0);
    expect(out.at(-1)).toBe("\n1 checked, all passed");
  });

  test("exits 2 for unknown ids, options, empty or invalid catalogs", async () => {
    const valid = JSON.stringify([entry({ url: "https://mcp.acme.test/mcp", auth: "none" })]);
    const cases: [string[], Record<string, string>, unknown, RegExp][] = [
      [["nope", "--catalog", "c.json"], { "c.json": valid }, [], /^unknown catalog id: nope$/],
      [["--verbose"], {}, [], /^unknown option --verbose/],
      [["--catalog"], {}, [], /^usage: /],
      [["--catalog", "--dangerously-allow-private-network"], {}, [], /^usage: /],
      [[], {}, [], /^the catalog has no entries to check$/],
      [["--catalog", "missing.json"], {}, [], /ENOENT/],
      [[], {}, [{ id: "Bad id" }], /Invalid catalog\.json/],
    ];
    for (const [argv, files, bundled, message] of cases) {
      const { cli, out, err } = io(files, bundled);
      expect(await main(argv, cli)).toBe(2);
      expect(out).toEqual([]);
      expect(err[0]).toMatch(message);
    }
  });
});

describe("the command", () => {
  test("runs under Node's type stripping, as pnpm catalog:check does", async () => {
    const fixture = await mcp({ auth: "none" });
    const dir = await mkdtemp(join(tmpdir(), "catalog-check-"));
    closers.push(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "catalog.json");
    await writeFile(file, JSON.stringify([entry({ url: fixture.mcpUrl, auth: "none" })]));
    const cli = new URL("./catalog-check-cli.ts", import.meta.url).pathname;
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        "--disable-warning=ExperimentalWarning",
        cli,
        "--catalog",
        file,
        "--dangerously-allow-private-network",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk;
    });
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(stdout).toMatch(/^ok {3}fixture /);
    expect(stdout).toMatch(/1 checked, all passed\n$/);
  }, 20_000);
});
