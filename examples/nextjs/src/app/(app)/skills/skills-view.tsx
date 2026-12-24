"use client";

import { useRouter } from "next/navigation";

import { PlugboardNewSkill } from "@/components/plugboard-skill-editor";
import { PlugboardSkillInstall } from "@/components/plugboard-skill-install";
import { PlugboardSkillList } from "@/components/plugboard-skill-list";
import { PlugboardSkillUpload } from "@/components/plugboard-skill-upload";

const skillHref = ({ id }: { id: string }) => `/skills/${id}`;

export function SkillsView({ canManageOrg }: { canManageOrg: boolean }) {
  const router = useRouter();
  return (
    <div className="grid gap-6">
      <h1 className="text-xl font-semibold">Skills</h1>
      <PlugboardSkillList canManageOrg={canManageOrg} skillHref={skillHref} />
      <PlugboardSkillInstall canManageOrg={canManageOrg} />
      <PlugboardSkillUpload canManageOrg={canManageOrg} />
      <PlugboardNewSkill
        canManageOrg={canManageOrg}
        onCreated={(skill) => router.push(skillHref(skill))}
      />
    </div>
  );
}
