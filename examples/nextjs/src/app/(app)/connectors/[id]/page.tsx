import { NoOrganization } from "@/components/no-organization";
import { activeOrganization } from "@/lib/org";
import { requireSession } from "@/lib/session";

import { ConnectorView } from "./connector-view";

export default async function ConnectorPage({ params }: { params: Promise<{ id: string }> }) {
  const org = await activeOrganization(await requireSession());
  if (!org) return <NoOrganization>Connectors belong to an organization.</NoOrganization>;
  const { id } = await params;
  return <ConnectorView id={id} canManageOrg={org.role === "admin"} />;
}
