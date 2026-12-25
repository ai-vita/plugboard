import { type Caps, plugboard } from "plugboard";
import { drizzleStore } from "plugboard/drizzle";

import { getAuth } from "./auth";
import { getDb } from "./db";
import { activeOrganization } from "./org";

/** Only for `pnpm dev`, so it runs without configuration. */
const DEV_SECRET = "plugboard-example-dev-secret-not-for-real-credentials";

function secret(): string {
  if (process.env.PLUGBOARD_SECRET) return process.env.PLUGBOARD_SECRET;
  if (process.env.NODE_ENV === "production") {
    throw new Error("PLUGBOARD_SECRET is not set: it encrypts stored credentials (.env.example)");
  }
  console.warn("[example] PLUGBOARD_SECRET is not set; using a public development secret.");
  return DEV_SECRET;
}

function createCaps(): Caps {
  // E2E uses fixtures instead of GitHub and the MCP registry (example.md).
  const github = process.env.PLUGBOARD_E2E_GITHUB_URL;
  const registry = process.env.PLUGBOARD_E2E_REGISTRY_URL;
  const baseURL = new URL(process.env.BETTER_AUTH_URL || "http://localhost:3000").origin;
  return plugboard({
    baseURL,
    secret: secret(),
    store: drizzleStore(getDb(), { dialect: "pg" }),
    async getContext(request) {
      const session = await getAuth().api.getSession({ headers: request.headers });
      if (!session) return null;
      const org = await activeOrganization(session);
      return org && { userId: session.user.id, orgId: org.id, role: org.role };
    },
    connectUrl: (connector) => `${baseURL}/connectors/${connector.id}`,
    appName: "Plugboard example",
    ...(github && { github: { apiUrl: `${github}/api`, codeloadUrl: `${github}/codeload` } }),
    ...(registry && { registry: { url: registry } }),
    // E2E connects fixture servers on 127.0.0.1 (security.md §4).
    dangerouslyAllowPrivateNetwork: process.env.PLUGBOARD_E2E === "1",
  });
}

let caps: Caps | undefined;

/**
 * Plugboard, created on first use so that `next build` opens no database (see db.ts). Unlike the
 * database it is not on globalThis: Plugboard tells its errors by their class, so when Next.js
 * bundles this module twice, each copy must use the instance it made.
 */
export function getCaps(): Caps {
  caps ??= createCaps();
  return caps;
}
