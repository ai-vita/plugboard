"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";

const roles = ["owner", "admin", "member"] as const;
type Role = (typeof roles)[number];

type Invitation = { id: string; organizationName?: string; organizationId: string; role: string };

function slugify(name: string) {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${base || "org"}-${Math.random().toString(36).slice(2, 6)}`;
}

export function OrgsView() {
  const router = useRouter();
  const { data: session } = authClient.useSession();
  const { data: orgs } = authClient.useListOrganizations();
  const { data: active } = authClient.useActiveOrganization();
  const [myInvitations, setMyInvitations] = useState<Invitation[]>([]);
  const [error, setError] = useState<string | null>(null);

  const me = active?.members.find((m) => m.userId === session?.user.id);
  const canManage = me?.role === "owner" || me?.role === "admin";

  async function loadMyInvitations() {
    const { data } = await authClient.organization.listUserInvitations();
    setMyInvitations((data ?? []).filter((i) => i.status === "pending"));
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: load once on mount
  useEffect(() => {
    void loadMyInvitations();
  }, []);

  /** Runs a Better Auth call, shows its error, and refreshes the server-rendered header. */
  async function run(call: () => Promise<{ error: { message?: string } | null }>) {
    setError(null);
    const { error } = await call();
    if (error) {
      setError(error.message ?? "Something went wrong");
      return false;
    }
    router.refresh();
    return true;
  }

  async function createOrg(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const name = String(new FormData(formEl).get("name")).trim();
    // A new organization becomes the active one.
    if (await run(() => authClient.organization.create({ name, slug: slugify(name) }))) {
      formEl.reset();
    }
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const email = String(form.get("email"));
    const role = String(form.get("role")) as Role;
    if (await run(() => authClient.organization.inviteMember({ email, role }))) formEl.reset();
  }

  return (
    <div className="grid gap-6">
      <h1 className="text-xl font-semibold">Organizations</h1>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {myInvitations.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Invitations for you</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-2">
            {myInvitations.map((inv) => (
              <div key={inv.id} className="flex items-center justify-between gap-4 text-sm">
                <span>
                  {inv.organizationName ?? inv.organizationId} as {inv.role}
                </span>
                <Button
                  size="sm"
                  onClick={async () => {
                    if (
                      await run(() =>
                        authClient.organization.acceptInvitation({ invitationId: inv.id }),
                      )
                    ) {
                      await loadMyInvitations();
                    }
                  }}
                >
                  Accept
                </Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Your organizations</CardTitle>
          <CardDescription>Chat, connectors and skills belong to the active one.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          <ul className="grid gap-2">
            {(orgs ?? []).map((org) => (
              <li key={org.id} className="flex items-center justify-between gap-4 text-sm">
                <span>{org.name}</span>
                {org.id === active?.id ? (
                  <span className="text-muted-foreground">Active</span>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      run(() => authClient.organization.setActive({ organizationId: org.id }))
                    }
                  >
                    Switch
                  </Button>
                )}
              </li>
            ))}
            {orgs?.length === 0 && (
              <li className="text-sm text-muted-foreground">
                You are not in an organization yet. Create one to start chatting.
              </li>
            )}
          </ul>
          <form onSubmit={createOrg} className="flex items-end gap-2">
            <div className="grid flex-1 gap-2">
              <Label htmlFor="org-name">New organization</Label>
              <Input id="org-name" name="name" placeholder="Acme" required />
            </div>
            <Button type="submit">Create</Button>
          </form>
        </CardContent>
      </Card>

      {active && (
        <Card>
          <CardHeader>
            <CardTitle>Members of {active.name}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <ul className="grid gap-2">
              {active.members.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-4 text-sm">
                  <span>
                    {m.user.name} <span className="text-muted-foreground">{m.user.email}</span>
                  </span>
                  {canManage && m.id !== me?.id ? (
                    <span className="flex items-center gap-2">
                      <select
                        aria-label={`Role of ${m.user.email}`}
                        className="h-8 rounded-md border bg-transparent px-2"
                        value={m.role}
                        onChange={(e) =>
                          run(() =>
                            authClient.organization.updateMemberRole({
                              memberId: m.id,
                              role: e.target.value as Role,
                            }),
                          )
                        }
                      >
                        {roles.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          run(() => authClient.organization.removeMember({ memberIdOrEmail: m.id }))
                        }
                      >
                        Remove
                      </Button>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">{m.role}</span>
                  )}
                </li>
              ))}
            </ul>
            {canManage && (
              <>
                {active.invitations.filter((i) => i.status === "pending").length > 0 && (
                  <ul className="grid gap-2 text-sm">
                    {active.invitations
                      .filter((i) => i.status === "pending")
                      .map((i) => (
                        <li key={i.id} className="flex items-center justify-between gap-4">
                          <span className="text-muted-foreground">
                            Invited {i.email} as {i.role}
                          </span>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              run(() =>
                                authClient.organization.cancelInvitation({ invitationId: i.id }),
                              )
                            }
                          >
                            Cancel
                          </Button>
                        </li>
                      ))}
                  </ul>
                )}
                <form onSubmit={invite} className="flex items-end gap-2">
                  <div className="grid flex-1 gap-2">
                    <Label htmlFor="invite-email">Invite by email</Label>
                    <Input id="invite-email" name="email" type="email" required />
                  </div>
                  <select
                    name="role"
                    aria-label="Role"
                    defaultValue="member"
                    className="h-9 rounded-md border bg-transparent px-2 text-sm"
                  >
                    {roles.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                  <Button type="submit">Invite</Button>
                </form>
                <p className="text-xs text-muted-foreground">
                  The example sends no email: the invited user signs up with that address and
                  accepts the invitation on this page.
                </p>
              </>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
