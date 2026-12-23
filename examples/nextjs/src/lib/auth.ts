import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { organization } from "better-auth/plugins";

import { getDb } from "./db";
import * as schema from "./schema";

function createAuth() {
  return betterAuth({
    database: drizzleAdapter(getDb(), { provider: "pg", schema }),
    emailAndPassword: { enabled: true },
    plugins: [organization(), nextCookies()],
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
