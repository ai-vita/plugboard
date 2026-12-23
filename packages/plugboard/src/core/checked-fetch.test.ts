import type { LookupAddress } from "node:dns";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { MockAgent } from "undici";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { type AddressLookup, safeLookup } from "../vendor/executor/safe-dns.ts";
import { httpsOnlyUrlPolicy } from "../vendor/executor/url-policy.ts";
import {
  assertAllowedUrl,
  createCheckedFetch,
  createCheckedFetchWith,
  MAX_REDIRECTS,
  redact,
  validateReturnTo,
} from "./checked-fetch.ts";
import { isPlugboardError, type PlugboardError } from "./errors.ts";

const strict = { allowPrivateNetwork: false };
const testing = { allowPrivateNetwork: true };

async function codeOf(promise: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof promise === "function" ? promise() : promise);
  } catch (error) {
    if (isPlugboardError(error)) return error.code;
    throw error;
  }
  throw new Error("expected a PlugboardError");
}

async function errorOf(promise: Promise<unknown>): Promise<PlugboardError> {
  try {
    await promise;
  } catch (error) {
    if (isPlugboardError(error)) return error;
    throw error;
  }
  throw new Error("expected a PlugboardError");
}

/** A resolver that answers every hostname with `addresses`, and counts its calls. */
function resolverFor(...addresses: string[]) {
  const answer: LookupAddress[] = addresses.map((address) => ({
    address,
    family: address.includes(":") ? 6 : 4,
  }));
  return vi.fn<AddressLookup>((_hostname, _options, callback) => callback(null, answer));
}

describe("assertAllowedUrl", () => {
  test.each([
    ["plain http", "http://mcp.example.com/mcp"],
    ["another scheme", "ftp://mcp.example.com/"],
    ["a file URL", "file:///etc/passwd"],
    ["not a URL", "mcp.example.com"],
    ["userinfo", "https://user:secret@mcp.example.com/"],
    ["a fragment", "https://mcp.example.com/#x"],
    ["localhost", "https://localhost/"],
    ["a localhost subdomain", "https://api.localhost/"],
    ["loopback", "https://127.0.0.1/"],
    ["loopback anywhere in 127/8", "https://127.4.5.6/"],
    ["loopback as a decimal number", "https://2130706433/"],
    ["loopback in hex shorthand", "https://0x7f.1/"],
    ["the unspecified address", "https://0.0.0.0/"],
    ["RFC 1918 10/8", "https://10.0.0.1/"],
    ["RFC 1918 172.16/12", "https://172.16.0.1/"],
    ["RFC 1918 192.168/16", "https://192.168.1.1/"],
    ["CGNAT and Alibaba metadata", "https://100.100.100.200/"],
    ["link-local and cloud metadata", "https://169.254.169.254/latest/meta-data/"],
    ["GCP metadata by name", "https://metadata.google.internal/"],
    ["a .local name", "https://printer.local/"],
    ["a single-label name", "https://intranet/"],
    ["IPv6 loopback", "https://[::1]/"],
    ["IPv6 unique-local and AWS metadata", "https://[fd00:ec2::254]/"],
    ["IPv6 link-local", "https://[fe80::1]/"],
    ["IPv4-mapped loopback", "https://[::ffff:127.0.0.1]/"],
    ["IPv4-mapped metadata", "https://[::ffff:a9fe:a9fe]/"],
    ["NAT64 of metadata", "https://[64:ff9b::a9fe:a9fe]/"],
  ])("refuses %s", async (_name, url) => {
    expect(await codeOf(() => assertAllowedUrl(url, strict))).toBe("blocked_url");
  });

  test("accepts a public https URL and returns it parsed", () => {
    const url = assertAllowedUrl("https://mcp.notion.com/mcp?x=1", strict);
    expect(url).toBeInstanceOf(URL);
    expect(url.href).toBe("https://mcp.notion.com/mcp?x=1");
  });

  test("redacts the URL in the error", () => {
    try {
      assertAllowedUrl("http://user:pw@10.0.0.1/path?token=secret", strict);
      expect.unreachable();
    } catch (error) {
      expect(isPlugboardError(error) && error.details).toEqual({ url: "http://10.0.0.1/path" });
    }
  });

  test("the private-network flag allows http and private addresses", () => {
    expect(assertAllowedUrl("http://127.0.0.1:3000/mcp", testing).port).toBe("3000");
    expect(assertAllowedUrl("http://localhost/", testing).hostname).toBe("localhost");
    expect(assertAllowedUrl("https://10.0.0.1/", testing).hostname).toBe("10.0.0.1");
  });

  test("the private-network flag still refuses other schemes and userinfo", async () => {
    expect(await codeOf(() => assertAllowedUrl("ftp://127.0.0.1/", testing))).toBe("blocked_url");
    expect(await codeOf(() => assertAllowedUrl("http://a:b@127.0.0.1/", testing))).toBe(
      "blocked_url",
    );
  });
});

describe("addresses checked at connect time", () => {
  test.each([
    ["loopback", ["127.0.0.1"]],
    ["RFC 1918", ["10.0.0.5"]],
    ["link-local metadata", ["169.254.169.254"]],
    ["CGNAT", ["100.64.0.1"]],
    ["IPv6 loopback", ["::1"]],
    ["IPv6 unique-local", ["fd00:ec2::254"]],
    ["IPv6 link-local", ["fe80::1"]],
    ["IPv4-mapped private", ["::ffff:10.0.0.1"]],
    ["a public address next to a private one", ["93.184.216.34", "127.0.0.1"]],
  ])("a public name that resolves to %s is refused", async (_name, addresses) => {
    const resolve = resolverFor(...addresses);
    const checkedFetch = createCheckedFetchWith(strict, { resolve });
    const error = await errorOf(
      checkedFetch("https://mcp.example.com/mcp?token=x", { purpose: "mcp" }),
    );
    expect(error.code).toBe("blocked_url");
    expect(error.details).toEqual({ url: "https://mcp.example.com/mcp" });
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  test("the URL policy never resolves names, so the only answer used is the one checked", async () => {
    const resolve = resolverFor("127.0.0.1");
    assertAllowedUrl("https://rebind.example.com/", strict);
    expect(resolve).not.toHaveBeenCalled();

    // DNS rebinding needs one answer for the check and another for the connection. The lookup
    // that checks the answer is the lookup undici connects with, and it hands back exactly the
    // addresses it checked.
    const lookup = safeLookup(httpsOnlyUrlPolicy, resolverFor("93.184.216.34", "2606:4700::1"));
    const all = await new Promise<unknown>((resolveAll, reject) =>
      lookup("rebind.example.com", { all: true }, (error, addresses) =>
        error ? reject(error) : resolveAll(addresses),
      ),
    );
    expect(all).toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:4700::1", family: 6 },
    ]);
    const first = await new Promise<unknown>((resolveOne, reject) =>
      lookup("rebind.example.com", {}, (error, address, family) =>
        error ? reject(error) : resolveOne({ address, family }),
      ),
    );
    expect(first).toEqual({ address: "93.184.216.34", family: 4 });
  });

  test("a private IP literal is refused without a lookup", async () => {
    const resolve = resolverFor("93.184.216.34");
    const checkedFetch = createCheckedFetchWith(strict, { resolve });
    expect(
      await codeOf(checkedFetch("https://169.254.169.254/latest/", { purpose: "metadata" })),
    ).toBe("blocked_url");
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe("redirect hops without the private-network flag", () => {
  let agent: MockAgent;
  let checkedFetch: ReturnType<typeof createCheckedFetch>;

  beforeAll(() => {
    agent = new MockAgent();
    agent.disableNetConnect();
    checkedFetch = createCheckedFetchWith(strict, { dispatcher: agent });
  });
  afterAll(() => agent.close());

  function redirectTo(location: string) {
    agent
      .get("https://mcp.example.com")
      .intercept({ path: "/mcp", method: "GET" })
      .reply(302, "", { headers: { location } });
  }

  test.each([
    ["a private address", "https://10.0.0.1/mcp"],
    ["loopback", "https://127.0.0.1/"],
    ["cloud metadata", "https://169.254.169.254/latest/meta-data/"],
    ["IPv6 loopback", "https://[::1]/"],
    ["localhost", "https://localhost:8080/"],
    ["plain http on a public host", "http://mcp.example.com/mcp"],
  ])("a redirect to %s is refused", async (_name, location) => {
    redirectTo(location);
    expect(await codeOf(checkedFetch("https://mcp.example.com/mcp", { purpose: "mcp" }))).toBe(
      "blocked_url",
    );
  });

  test("a redirect to a public host is followed", async () => {
    redirectTo("https://other.example.org/mcp#frag");
    agent
      .get("https://other.example.org")
      .intercept({ path: "/mcp", method: "GET" })
      .reply(200, "landed");
    const response = await checkedFetch("https://mcp.example.com/mcp", { purpose: "mcp" });
    expect(await response.text()).toBe("landed");
  });
});

// The rest runs against a real local server, so it uses the private-network flag (security.md §4).
// One server answers on two origins: http://localhost:<port> and http://127.0.0.1:<port>.

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

describe("redirects, headers, timeouts and limits", () => {
  const seen: Seen[] = [];
  let port = 0;
  let local = "";
  let loopback = "";
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
      route(req, res);
    });
  });

  function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://x");
    const redirect = url.searchParams.get("redirect");
    const status = Number(url.searchParams.get("status") ?? 302);
    if (url.pathname === "/redirect" && redirect) {
      res.writeHead(status, { location: redirect });
      return res.end();
    }
    if (url.pathname === "/loop") {
      const left = Number(url.searchParams.get("left"));
      if (left > 0) {
        res.writeHead(302, { location: `/loop?left=${left - 1}` });
        return res.end();
      }
    }
    if (url.pathname === "/hang") return; // never answers
    if (url.pathname === "/stall") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("partial");
      return; // never ends the body
    }
    if (url.pathname === "/slow") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("first ");
      setTimeout(() => res.end("second"), Number(url.searchParams.get("after")));
      return;
    }
    if (url.pathname === "/big") {
      const size = Number(url.searchParams.get("size"));
      const chunked = url.searchParams.has("chunked");
      res.writeHead(200, chunked ? {} : { "content-length": String(size) });
      // Several writes, so a chunked body arrives in pieces.
      const piece = "x".repeat(64 * 1024);
      let left = size;
      while (left > 0) {
        res.write(piece.slice(0, Math.min(left, piece.length)));
        left -= piece.length;
      }
      return res.end();
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(`ok ${req.method} ${url.pathname}`);
  }

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, resolve));
    port = (server.address() as AddressInfo).port;
    local = `http://localhost:${port}`;
    loopback = `http://127.0.0.1:${port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const checkedFetch = createCheckedFetchWith(testing, { timeouts: { discovery: 300, mcp: 300 } });
  const last = () => seen[seen.length - 1] as Seen;

  test("the private-network flag allows 127.0.0.1", async () => {
    const response = await checkedFetch(`${loopback}/hello`, { purpose: "mcp" });
    expect(await response.text()).toBe("ok GET /hello");
  });

  test("without the flag plain http to 127.0.0.1 is refused before any request", async () => {
    const before = seen.length;
    const strictFetch = createCheckedFetch(strict);
    expect(await codeOf(strictFetch(`${loopback}/hello`, { purpose: "mcp" }))).toBe("blocked_url");
    expect(seen.length).toBe(before);
  });

  test("a cross-origin redirect drops Authorization and custom headers", async () => {
    const target = encodeURIComponent(`${loopback}/landed`);
    await checkedFetch(`${local}/redirect?redirect=${target}`, {
      purpose: "mcp",
      headers: {
        authorization: "Bearer secret",
        "x-api-key": "key",
        cookie: "session=1",
        "mcp-session-id": "abc",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
      },
    });
    const landed = last();
    expect(landed.url).toBe("/landed");
    expect(landed.headers.authorization).toBeUndefined();
    expect(landed.headers["x-api-key"]).toBeUndefined();
    expect(landed.headers.cookie).toBeUndefined();
    expect(landed.headers["mcp-session-id"]).toBeUndefined();
    expect(landed.headers.accept).toBe("application/json, text/event-stream");
    expect(landed.headers["mcp-protocol-version"]).toBe("2025-11-25");
  });

  test("a same-origin redirect keeps the headers", async () => {
    await checkedFetch(`${local}/redirect?redirect=/landed`, {
      purpose: "mcp",
      headers: { authorization: "Bearer secret", "x-api-key": "key" },
    });
    expect(last().headers.authorization).toBe("Bearer secret");
    expect(last().headers["x-api-key"]).toBe("key");
  });

  test("the caller cannot ask fetch to follow redirects unchecked", async () => {
    const target = encodeURIComponent(`${loopback}/landed`);
    await checkedFetch(`${local}/redirect?redirect=${target}`, {
      purpose: "mcp",
      redirect: "follow",
      headers: { authorization: "Bearer secret" },
    });
    expect(last().url).toBe("/landed");
    expect(last().headers.authorization).toBeUndefined();
  });

  test.each([301, 302, 303])("%i after POST becomes GET without a body", async (status) => {
    const response = await checkedFetch(`${local}/redirect?status=${status}&redirect=/landed`, {
      purpose: "discovery",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"a":1}',
    });
    expect(await response.text()).toBe("ok GET /landed");
    expect(last().body).toBe("");
    expect(last().headers["content-type"]).toBeUndefined();
  });

  test("303 turns PUT into GET, 301 keeps PUT and its body", async () => {
    await checkedFetch(`${local}/redirect?status=303&redirect=/landed`, {
      purpose: "mcp",
      method: "PUT",
      body: "data",
    });
    expect(last()).toMatchObject({ method: "GET", body: "" });
    await checkedFetch(`${local}/redirect?status=301&redirect=/landed`, {
      purpose: "mcp",
      method: "PUT",
      body: "data",
    });
    expect(last()).toMatchObject({ method: "PUT", body: "data" });
  });

  test.each([301, 303])("HEAD stays HEAD on %i", async (status) => {
    await checkedFetch(`${local}/redirect?status=${status}&redirect=/landed`, {
      purpose: "mcp",
      method: "HEAD",
    });
    expect(last()).toMatchObject({ method: "HEAD", url: "/landed" });
  });

  test("a cross-origin 303 after POST is followed without the body", async () => {
    const target = encodeURIComponent(`${loopback}/landed`);
    await checkedFetch(`${local}/redirect?status=303&redirect=${target}`, {
      purpose: "discovery",
      method: "POST",
      body: "client_secret=s3",
    });
    expect(last()).toMatchObject({ method: "GET", url: "/landed", body: "" });
  });

  test.each([307, 308])("a cross-origin %i refuses to resend the body", async (status) => {
    const before = seen.length;
    const target = encodeURIComponent(`${loopback}/landed`);
    const request = checkedFetch(`${local}/redirect?status=${status}&redirect=${target}`, {
      purpose: "discovery",
      method: "POST",
      body: "grant_type=refresh_token&refresh_token=secret",
    });
    expect(await codeOf(request)).toBe("upstream_error");
    expect(seen.length).toBe(before + 1);
  });

  test("headers stay dropped when a redirect comes back to the first origin", async () => {
    const back = encodeURIComponent(`${local}/landed`);
    const target = encodeURIComponent(`${loopback}/redirect?redirect=${back}`);
    await checkedFetch(`${local}/redirect?redirect=${target}`, {
      purpose: "mcp",
      headers: { authorization: "Bearer secret" },
    });
    expect(last().url).toBe("/landed");
    expect(last().headers.authorization).toBeUndefined();
  });

  test.each([307, 308])("%i keeps the method and body", async (status) => {
    const response = await checkedFetch(`${local}/redirect?status=${status}&redirect=/landed`, {
      purpose: "discovery",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"a":1}',
    });
    expect(await response.text()).toBe("ok POST /landed");
    expect(last().body).toBe('{"a":1}');
    expect(last().headers["content-type"]).toBe("application/json");
  });

  test("a 307 cannot resend a streamed body", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data"));
        controller.close();
      },
    });
    const request = checkedFetch(`${local}/redirect?status=307&redirect=/landed`, {
      purpose: "mcp",
      method: "POST",
      body,
      duplex: "half",
    } as RequestInit & { purpose: "mcp" });
    expect(await codeOf(request)).toBe("upstream_error");
  });

  test("a 307 cannot resend an async iterable body", async () => {
    async function* chunks() {
      yield new TextEncoder().encode("payload");
    }
    const request = checkedFetch(`${local}/redirect?status=307&redirect=/landed`, {
      purpose: "mcp",
      method: "POST",
      body: chunks(),
      duplex: "half",
    } as unknown as RequestInit & { purpose: "mcp" });
    expect(await codeOf(request)).toBe("upstream_error");
  });

  test(`follows ${MAX_REDIRECTS} redirects and refuses one more`, async () => {
    const ok = await checkedFetch(`${local}/loop?left=${MAX_REDIRECTS}`, { purpose: "mcp" });
    expect(await ok.text()).toBe("ok GET /loop");
    expect(ok.url).toBe(`${local}/loop?left=0`);
    const error = await errorOf(
      checkedFetch(`${local}/loop?left=${MAX_REDIRECTS + 1}`, { purpose: "mcp" }),
    );
    expect(error.code).toBe("upstream_error");
  });

  test("a request that outlasts its purpose's timeout fails with upstream_error", async () => {
    const error = await errorOf(checkedFetch(`${local}/hang`, { purpose: "discovery" }));
    expect(error.code).toBe("upstream_error");
    expect(error.message).toMatch(/within 0.3 s/);
  });

  test("the total timeout covers reading the body", async () => {
    const response = await checkedFetch(`${local}/stall`, { purpose: "discovery" });
    await expect(response.text()).rejects.toMatchObject({ code: "upstream_error" });
  });

  test("an mcp request still has to answer within its timeout", async () => {
    expect(await codeOf(checkedFetch(`${local}/hang`, { purpose: "mcp" }))).toBe("upstream_error");
  });

  test("an mcp body is a stream that outlives the timeout", async () => {
    const response = await checkedFetch(`${local}/slow?after=600`, { purpose: "mcp" });
    expect(await response.text()).toBe("first second");
  });

  test("an unknown purpose is a programming error", async () => {
    const request = checkedFetch(`${local}/hello`, {
      purpose: "other",
    } as unknown as RequestInit & { purpose: "mcp" });
    await expect(request).rejects.toThrow(TypeError);
  });

  test("the caller's own abort stays an abort", async () => {
    const controller = new AbortController();
    const request = checkedFetch(`${local}/hang`, { purpose: "mcp", signal: controller.signal });
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
  });

  test("a metadata body over 1 MB is refused up front when its length is declared", async () => {
    const error = await errorOf(
      checkedFetch(`${local}/big?size=${1_000_001}`, { purpose: "metadata" }),
    );
    expect(error.code).toBe("upstream_error");
  });

  test("a chunked metadata body over 1 MB fails while it is read", async () => {
    const response = await checkedFetch(`${local}/big?chunked&size=${1_200_000}`, {
      purpose: "metadata",
    });
    expect(response.url).toBe(`${local}/big?chunked&size=1200000`);
    await expect(response.text()).rejects.toMatchObject({ code: "upstream_error" });
  });

  test("a metadata body of exactly 1 MB is read", async () => {
    const response = await checkedFetch(`${local}/big?chunked&size=${1_000_000}`, {
      purpose: "metadata",
    });
    expect((await response.text()).length).toBe(1_000_000);
  });

  test.each(["mcp", "download"] as const)("%s bodies have no cap", async (purpose) => {
    const response = await checkedFetch(`${local}/big?size=${2_000_000}`, { purpose });
    expect((await response.text()).length).toBe(2_000_000);
  });
});

describe("validateReturnTo", () => {
  test.each(["/", "/settings/connectors", "/c?tab=a&b=1", "/a/b#section"])("accepts %s", (p) => {
    expect(validateReturnTo(p)).toBe(p);
  });

  test.each([
    "//evil.example",
    "/\\evil.example",
    "https://evil.example",
    "javascript:alert(1)",
    "evil.example",
    "",
    "/\t/evil.example",
    "/ok\nLocation: https://evil.example",
    "/\u0000",
  ])("rejects %j", async (p) => {
    expect(await codeOf(() => validateReturnTo(p))).toBe("validation");
  });
});

describe("redact", () => {
  test("strips userinfo, query and fragment", () => {
    expect(redact("https://user:pw@mcp.example.com/mcp?token=secret#frag")).toBe(
      "https://mcp.example.com/mcp",
    );
  });

  test("leaves a URL without secrets alone", () => {
    expect(redact("https://mcp.example.com/mcp")).toBe("https://mcp.example.com/mcp");
  });

  test.each([
    ["https:user:pw@evil.example/p?token=x", "https://evil.example/p"],
    ["https:/user:pw@evil.example/?token=x", "https://evil.example/"],
    ["https:\\\\user:pw@evil.example/?token=x", "https://evil.example/"],
  ])("strips secrets from %s, a spelling without //", (url, expected) => {
    expect(redact(url)).toBe(expected);
  });

  test("strips secrets from a URL it cannot parse", () => {
    const redacted = redact("https://user:pw@exa mple.com/?token=x");
    expect(redacted).not.toContain("pw");
    expect(redacted).not.toContain("token");
  });

  test("a refused URL in such a spelling is redacted in the error", () => {
    try {
      assertAllowedUrl("https:user:pw@evil.example/p?token=x", strict);
      expect.unreachable();
    } catch (error) {
      expect(isPlugboardError(error) && error.details).toEqual({ url: "https://evil.example/p" });
    }
  });

  test("strips the query of a relative URL", () => {
    expect(redact("/oauth/callback?code=abc&state=def")).toBe("/oauth/callback");
  });
});
