// Views for the hook tests. They match the route table's response schemas.

import type { CatalogEntry } from "../../core/types.ts";
import type { ConnectionView, ConnectorView, RegistryResult } from "../../core/views.ts";

export const T0 = "2026-12-23T10:00:00.000Z";

export function connectionView(overrides: Partial<ConnectionView> = {}): ConnectionView {
  return {
    id: "cnx_1",
    scope: "personal",
    status: "active",
    authType: "oauth",
    accountLabel: "ming@example.com",
    expiresAt: null,
    updatedAt: T0,
    ...overrides,
  };
}

export function connectorView(overrides: Partial<ConnectorView> = {}): ConnectorView {
  return {
    id: "con_1",
    slug: "notion",
    title: "Notion",
    description: null,
    iconUrl: null,
    source: "curated",
    catalogId: "notion",
    url: "https://mcp.notion.com/mcp",
    sharing: "both",
    enabled: true,
    headers: null,
    policy: {},
    client: null,
    shared: null,
    personal: null,
    toolsFetchedAt: null,
    ...overrides,
  };
}

export const catalogEntry: CatalogEntry = {
  id: "notion",
  title: "Notion",
  description: "Pages and databases",
  url: "https://mcp.notion.com/mcp",
  auth: "oauth",
};

export const registryResult: RegistryResult = {
  name: "io.example/weather",
  title: "Weather",
  description: null,
  url: "https://weather.example.com/mcp",
  headers: null,
  repositoryUrl: null,
  verified: false,
};
