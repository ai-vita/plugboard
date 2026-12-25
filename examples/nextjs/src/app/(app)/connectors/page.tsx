import { NoOrganization } from "@/components/no-organization";
import { activeOrganization } from "@/lib/org";
import { requireSession } from "@/lib/session";

import { ConnectorsView } from "./connectors-view";

export default async function ConnectorsPage() {
  const org = await activeOrganization(await requireSession());
  if (!org) return <NoOrganization>Connectors belong to an organization.</NoOrganization>;
  return <ConnectorsView canManageOrg={org.role === "admin"} />;
}
