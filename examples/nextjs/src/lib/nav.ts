/**
 * The app's navigation. Access tokens are a slot: the page starts as a placeholder, and
 * the issue that owns it replaces only that page file.
 */
export const nav = [
  { href: "/chat", label: "Chat" },
  { href: "/connectors", label: "Connectors" },
  { href: "/skills", label: "Skills" },
  { href: "/settings/tokens", label: "Access tokens" },
  { href: "/orgs", label: "Organizations" },
] as const;
