import Link from "next/link";
import { PlugboardProvider } from "plugboard/react";
import type { ReactNode } from "react";

import { NavLinks } from "@/components/nav-links";
import { SignOutButton } from "@/components/sign-out-button";
import { activeOrganization } from "@/lib/org";
import { requireSession } from "@/lib/session";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await requireSession();
  const activeOrg = await activeOrganization(session);

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex flex-wrap items-center gap-4 border-b px-6 py-3">
        <Link href="/chat" className="font-semibold">
          Plugboard example
        </Link>
        <NavLinks />
        <div className="ml-auto flex items-center gap-3 text-sm text-muted-foreground">
          <Link href="/orgs" data-testid="active-org">
            {activeOrg?.name ?? "No organization"}
          </Link>
          <span>{session.user.email}</span>
          <SignOutButton />
        </div>
      </header>
      <main className="mx-auto w-full max-w-4xl flex-1 p-6">
        {/* The provider caches API answers, which belong to one organization: a switch starts anew. */}
        <PlugboardProvider key={activeOrg?.id}>{children}</PlugboardProvider>
      </main>
    </div>
  );
}
