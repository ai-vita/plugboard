import { NoOrganization } from "@/components/no-organization";
import { activeOrganization } from "@/lib/org";
import { requireSession } from "@/lib/session";
import { chatThreadId } from "@/lib/threads";

import { Chat } from "./chat";

export default async function ChatPage() {
  const session = await requireSession();
  const org = await activeOrganization(session);
  if (!org) return <NoOrganization>Chat runs in an organization.</NoOrganization>;
  // One conversation per member and organization. `key` starts a fresh chat on a switch.
  const threadId = chatThreadId(org.id, session.user.id);
  return <Chat key={threadId} threadId={threadId} />;
}
