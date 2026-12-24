import type { Role } from "plugboard";

/**
 * Plugboard's role for a Better Auth member: owners and admins manage the organization's
 * connectors. Better Auth stores several roles of one member separated by commas.
 */
export function plugboardRole(memberRole: string): Role {
  const roles = memberRole.split(",").map((role) => role.trim());
  return roles.includes("owner") || roles.includes("admin") ? "admin" : "member";
}
