import { OrgsView } from "./orgs-view";

export default async function OrgsPage({
  searchParams,
}: {
  searchParams: Promise<{ invitation?: string | string[] }>;
}) {
  const { invitation } = await searchParams;
  return <OrgsView invitationId={typeof invitation === "string" ? invitation : undefined} />;
}
