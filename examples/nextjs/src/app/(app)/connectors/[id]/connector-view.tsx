"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { PlugboardConnectorDetail } from "@/components/plugboard-connector-detail";

export function ConnectorView({ id, canManageOrg }: { id: string; canManageOrg: boolean }) {
  const router = useRouter();
  return (
    <div className="grid gap-6">
      <Link href="/connectors" className="text-sm underline">
        All connectors
      </Link>
      <PlugboardConnectorDetail
        connectorId={id}
        canManageOrg={canManageOrg}
        onDeleted={() => router.push("/connectors")}
      />
    </div>
  );
}
