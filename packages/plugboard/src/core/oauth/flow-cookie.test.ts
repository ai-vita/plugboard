import { describe, expect, test } from "vitest";
import type { ResolvedConfig } from "../config.ts";
import { createCrypto } from "../crypto.ts";
import {
  clearFlowCookie,
  FLOW_TTL_SECONDS,
  type FlowState,
  newState,
  openFlowCookie,
  sealFlowCookie,
} from "./flow-cookie.ts";

const crypto = createCrypto(["k".repeat(32)]);
const config = { baseURL: "https://app.example.com", basePath: "/api/plugboard" } as ResolvedConfig;

function flow(overrides: Partial<FlowState> = {}): FlowState {
  return {
    v: 1,
    verifier: "v".repeat(43),
    discovery: { authorizationServerUrl: "https://auth.example.com" },
    client: { kind: "cimd", issuer: "https://auth.example.com", client_id: "https://app/c.json" },
    connectorId: "con_1",
    connectionId: "cnx_1",
    orgId: "org_a",
    userId: "u_1",
    scope: "shared",
    returnTo: "/settings",
    issuer: "https://auth.example.com",
    exp: Date.now() + FLOW_TTL_SECONDS * 1000,
    ...overrides,
  };
}

/** A request carrying the cookie from a Set-Cookie value. */
function withCookie(setCookie: string, extra = ""): Request {
  const pair = setCookie.split(";")[0] ?? "";
  return new Request("https://app.example.com/api/plugboard/oauth/callback", {
    headers: { cookie: `${extra}${pair}` },
  });
}

describe("flow cookie", () => {
  test("round-trips with the attributes of auth.md §1.3", () => {
    const state = newState();
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const header = sealFlowCookie(config, crypto, state, flow());
    expect(header).toMatch(new RegExp(`^pb_oauth_${state}=pb1\\.`));
    expect(header).toContain(
      "; HttpOnly; SameSite=Lax; Path=/api/plugboard/oauth; Max-Age=600; Secure",
    );
    expect(openFlowCookie(crypto, withCookie(header, "other=1; "), state)).toEqual(
      flow({ exp: expect.any(Number) }),
    );
  });

  test("leaves Secure out for an http baseURL", () => {
    const http = { ...config, baseURL: "http://localhost:3000" };
    expect(sealFlowCookie(http, crypto, newState(), flow())).not.toContain("Secure");
    expect(clearFlowCookie(http, "s")).toBe(
      "pb_oauth_s=; HttpOnly; SameSite=Lax; Path=/api/plugboard/oauth; Max-Age=0",
    );
  });

  test("refuses a missing, tampered, expired, misnamed or malformed state", () => {
    const state = newState();
    const header = sealFlowCookie(config, crypto, state, flow());
    expect(openFlowCookie(crypto, withCookie(header), undefined)).toBeNull();
    expect(openFlowCookie(crypto, withCookie(header), "short")).toBeNull();
    expect(openFlowCookie(crypto, withCookie(header), newState())).toBeNull();
    const tampered = header.replace(/\.(.)/, (_m, c: string) => `.${c === "A" ? "B" : "A"}`);
    expect(openFlowCookie(crypto, withCookie(tampered), state)).toBeNull();
    const expired = sealFlowCookie(config, crypto, state, flow({ exp: Date.now() - 1 }));
    expect(openFlowCookie(crypto, withCookie(expired), state)).toBeNull();
    // A cookie encrypted for another state cannot be renamed onto this one (AAD).
    const other = newState();
    const moved = sealFlowCookie(config, crypto, other, flow()).replace(other, state);
    expect(openFlowCookie(crypto, withCookie(moved), state)).toBeNull();
  });

  test("fails with upstream_error rather than set a cookie over the size limit", () => {
    expect(() =>
      sealFlowCookie(config, crypto, newState(), flow({ returnTo: `/${"x".repeat(4000)}` })),
    ).toThrow(expect.objectContaining({ code: "upstream_error" }));
  });
});
