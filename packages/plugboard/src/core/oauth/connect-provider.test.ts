import { describe, expect, test } from "vitest";
import { createMemoryStore } from "../memory-store.ts";
import { resolveConfig } from "../resolve-config.ts";
import { ConnectModeProvider } from "./connect-provider.ts";

const config = resolveConfig({
  baseURL: "http://localhost:3000",
  secret: "s".repeat(32),
  store: createMemoryStore(),
  getContext: async () => null,
});

const discovery = { authorizationServerUrl: "https://as.example.com" };

describe("ConnectModeProvider", () => {
  test("keeps a DCR client's token endpoint auth method, so refresh authenticates the same way", () => {
    const provider = new ConnectModeProvider({ config, kind: "dcr", client: null, discovery });
    provider.saveClientInformation(
      {
        client_id: "dcr_1",
        client_secret: "secret",
        token_endpoint_auth_method: "client_secret_post",
      },
      { issuer: "https://as.example.com" },
    );
    expect(provider.client).toEqual({
      kind: "dcr",
      issuer: "https://as.example.com",
      client_id: "dcr_1",
      client_secret: "secret",
      token_endpoint_auth_method: "client_secret_post",
    });
    expect(provider.clientInformation()).toMatchObject({
      token_endpoint_auth_method: "client_secret_post",
    });
  });

  test("records no method for a CIMD client", () => {
    const provider = new ConnectModeProvider({ config, kind: "cimd", client: null, discovery });
    provider.saveClientInformation(
      { client_id: "https://app.example.com/client.json", token_endpoint_auth_method: "none" },
      { issuer: "https://as.example.com" },
    );
    expect(provider.client).not.toHaveProperty("token_endpoint_auth_method");
  });
});
