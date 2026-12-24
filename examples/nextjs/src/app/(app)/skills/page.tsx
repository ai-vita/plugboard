import { NoOrganization } from "@/components/no-organization";
import { activeOrganization } from "@/lib/org";
import { requireSession } from "@/lib/session";

import { SkillsView } from "./skills-view";

export default async function SkillsPage() {
  const org = await activeOrganization(await requireSession());
  if (!org) return <NoOrganization>Skills belong to an organization.</NoOrganization>;
  return <SkillsView canManageOrg={org.role === "admin"} />;
}
