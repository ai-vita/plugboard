import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getAuth } from "./auth";

/** The signed-in session for a server component, or a redirect to /sign-in. */
export async function requireSession() {
  // Read the headers first: during `next build` that call marks the page dynamic and stops
  // here, before Better Auth opens the database.
  const requestHeaders = await headers();
  const session = await getAuth().api.getSession({ headers: requestHeaders });
  if (!session) redirect("/sign-in");
  return session;
}
