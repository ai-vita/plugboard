import { and, eq } from "drizzle-orm";

import { getDb } from "./db";
import { member, organization } from "./schema";

/**
 * The session's active organization, only while the user is still a member of it. Better Auth
 * clears `activeOrganizationId` only on the session that removes a member or deletes an
 * organization, so other sessions can keep a stale id: never use it as a tenant unchecked.
 */
export async function activeOrganization(session: {
  session: { activeOrganizationId?: string | null };
  user: { id: string };
}): Promise<{ id: string; name: string } | null> {
  const orgId = session.session.activeOrganizationId;
  if (!orgId) return null;
  const [row] = await getDb()
    .select({ id: organization.id, name: organization.name })
    .from(member)
    .innerJoin(organization, eq(member.organizationId, organization.id))
    .where(and(eq(member.organizationId, orgId), eq(member.userId, session.user.id)))
    .limit(1);
  return row ?? null;
}
