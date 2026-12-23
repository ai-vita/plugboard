/** The one chat thread of a member in an organization. The harness allows no other thread id. */
export function chatThreadId(orgId: string, userId: string): string {
  return `chat-${orgId}-${userId}`;
}
