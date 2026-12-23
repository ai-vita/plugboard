/**
 * The app's navigation. Connectors, skills and access tokens are slots: their pages start as
 * placeholders, and the issue that owns each feature replaces only its own page file.
 */
export const nav = [
  { href: "/chat", label: "Chat" },
  { href: "/connectors", label: "Connectors" },
  { href: "/skills", label: "Skills" },
  { href: "/settings/tokens", label: "Access tokens" },
  { href: "/orgs", label: "Organizations" },
] as const;
