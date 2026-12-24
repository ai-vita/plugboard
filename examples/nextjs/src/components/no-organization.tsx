import Link from "next/link";
import type { ReactNode } from "react";

/** Shown by a page that needs an active organization; `children` says why. */
export function NoOrganization({ children }: { children: ReactNode }) {
  return (
    <p className="text-sm text-muted-foreground">
      {children}{" "}
      <Link href="/orgs" className="underline">
        Create or pick one
      </Link>{" "}
      first.
    </p>
  );
}
