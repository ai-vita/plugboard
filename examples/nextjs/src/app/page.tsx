import { redirect } from "next/navigation";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function Home({ searchParams }: { searchParams: SearchParams }) {
  // Plugboard's OAuth callback comes here when its flow cookie expired or is missing (auth.md
  // §1.1); the connectors page shows the error.
  const { plugboard, code } = await searchParams;
  if (plugboard === "error" && typeof code === "string") {
    redirect(`/connectors?${new URLSearchParams({ plugboard, code })}`);
  }
  redirect("/chat");
}
