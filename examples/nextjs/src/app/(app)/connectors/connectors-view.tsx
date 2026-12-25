"use client";

import { useRouter } from "next/navigation";

import {
  PlugboardConnectorCatalog,
  PlugboardConnectorList,
} from "@/components/plugboard-connector-catalog";

const connectorHref = ({ id }: { id: string }) => `/connectors/${id}`;

export function ConnectorsView({ canManageOrg }: { canManageOrg: boolean }) {
  const router = useRouter();
  return (
    <div className="grid gap-6">
      <h1 className="text-xl font-semibold">Connectors</h1>
      <PlugboardConnectorList canManageOrg={canManageOrg} connectorHref={connectorHref} />
      {canManageOrg && (
        <PlugboardConnectorCatalog
          onInstalled={(connector) => router.push(connectorHref(connector))}
        />
      )}
    </div>
  );
}
