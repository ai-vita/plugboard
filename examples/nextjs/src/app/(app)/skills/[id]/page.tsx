import Link from "next/link";

import { NoOrganization } from "@/components/no-organization";
import { PlugboardSkillEditor } from "@/components/plugboard-skill-editor";
import { activeOrganization } from "@/lib/org";
import { requireSession } from "@/lib/session";

export default async function SkillPage({ params }: { params: Promise<{ id: string }> }) {
  const org = await activeOrganization(await requireSession());
  if (!org) return <NoOrganization>Skills belong to an organization.</NoOrganization>;
  const { id } = await params;
  return (
    <div className="grid gap-6">
      <Link href="/skills" className="text-sm underline">
        All skills
      </Link>
      <PlugboardSkillEditor skillId={id} canManageOrg={org.role === "admin"} />
    </div>
  );
}
