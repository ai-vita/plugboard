import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { organization } from "better-auth/plugins";

import { getDb } from "./db";
import * as schema from "./schema";

/**
 * Deletes what Plugboard keeps for a deleted organization or a removed member (integration.md §7).
 * Imported on use: plugboard.ts imports this file, and pages that only read the session do not
 * need Plugboard.
 */
async function purge(target: { orgId: string; userId?: string }) {
  const { getCaps } = await import("./plugboard");
  await getCaps().api.purge(target);
}

function createAuth() {
  return betterAuth({
    database: drizzleAdapter(getDb(), { provider: "pg", schema }),
    emailAndPassword: { enabled: true },
    // Better Auth has no hook for a member who leaves, so their Plugboard data would stay. An
    // admin removes them instead.
    disabledPaths: ["/organization/leave"],
    // A production server allows three sign-ups in ten seconds, fewer than the E2E tests need.
    ...(process.env.PLUGBOARD_E2E === "1" && { rateLimit: { enabled: false } }),
    plugins: [
      organization({
        organizationHooks: {
          afterDeleteOrganization: ({ organization }) => purge({ orgId: organization.id }),
          afterRemoveMember: ({ member }) =>
            purge({ orgId: member.organizationId, userId: member.userId }),
        },
      }),
      nextCookies(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
export type Session = Auth["$Infer"]["Session"];

const globalForAuth = globalThis as typeof globalThis & { plugboardExampleAuth?: Auth };

/** Better Auth, created on first use so that `next build` opens no database (see db.ts). */
export function getAuth(): Auth {
  globalForAuth.plugboardExampleAuth ??= createAuth();
  return globalForAuth.plugboardExampleAuth;
}
