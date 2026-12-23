import Link from "next/link";

import { requireSession } from "@/lib/session";

import { Chat } from "./chat";

export default async function ChatPage() {
  const { session, user } = await requireSession();
  const orgId = session.activeOrganizationId;
  if (!orgId) {
    return (
      <p className="text-sm text-muted-foreground">
        Chat runs in an organization.{" "}
        <Link href="/orgs" className="underline">
          Create or pick one
        </Link>{" "}
        first.
      </p>
    );
  }
  // One conversation per member and organization. `key` starts a fresh chat on a switch.
  const threadId = `chat-${orgId}-${user.id}`;
  return <Chat key={threadId} threadId={threadId} />;
}
