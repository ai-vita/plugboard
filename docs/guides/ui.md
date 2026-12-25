# UI components

Plugboard's components come through a [shadcn](https://ui.shadcn.com) registry: the command copies their source into your app, and they use your own buttons, cards and colors. You need a project with shadcn set up (`npx shadcn init`), and `plugboard` 0.1.0 or newer, because the placeholder versions on npm have no `plugboard/react`.

```sh
npx shadcn add ai-vita/plugboard/plugboard-connector-catalog
```

This takes the newest version from GitHub. To pin one, add a tag or a commit: `…/plugboard-connector-catalog#<tag>`.

| Item | Components |
|---|---|
| `plugboard-connector-catalog` | `PlugboardConnectorList`, the organization's connectors; `PlugboardConnectorCatalog`, for an admin to add one |
| `plugboard-connector-detail` | `PlugboardConnectorDetail`: connect and disconnect, the tools and their policy, turn off, delete |
| `plugboard-connect-button` | `PlugboardConnectButton`: connects one connector from any page, with the forms for API keys and OAuth clients. The detail installs it too. |
| `plugboard-skill-list` | `PlugboardSkillList` |
| `plugboard-skill-install` | `PlugboardSkillInstall`: from GitHub or from search |
| `plugboard-skill-upload` | `PlugboardSkillUpload`: a zip |
| `plugboard-skill-editor` | `PlugboardSkillEditor`, the files of one skill; `PlugboardNewSkill`, a form that writes a new one |
| `plugboard-access-tokens` | `PlugboardAccessTokens`: tokens for the [gateway](gateway.md) |

## Add pages

Every component and hook needs a `PlugboardProvider` above it. The provider caches answers for one organization, so give it the organization's id as `key`: switching then starts with an empty cache.

```tsx
// app/connectors/connectors.tsx
"use client";

import { useRouter } from "next/navigation";
import { PlugboardProvider } from "plugboard/react";
import {
  PlugboardConnectorCatalog,
  PlugboardConnectorList,
} from "@/components/plugboard-connector-catalog";

export function Connectors({ orgId, canManageOrg }: { orgId: string; canManageOrg: boolean }) {
  const router = useRouter();
  return (
    <PlugboardProvider key={orgId}>
      <PlugboardConnectorList
        canManageOrg={canManageOrg}
        connectorHref={({ id }) => `/connectors/${id}`}
      />
      {canManageOrg && (
        <PlugboardConnectorCatalog onInstalled={({ id }) => router.push(`/connectors/${id}`)} />
      )}
    </PlugboardProvider>
  );
}
```

```tsx
// app/connectors/page.tsx
import { headers } from "next/headers";
import { Suspense } from "react";
import { caps } from "@/lib/plugboard";
import { Connectors } from "./connectors";

async function OrganizationConnectors() {
  const request = new Request(process.env.APP_URL!, { headers: await headers() });
  const caller = await caps.config.getContext(request);
  if (!caller) return <p>Sign in and choose an organization.</p>;
  return <Connectors orgId={caller.orgId} canManageOrg={caller.role === "admin"} />;
}

export default function ConnectorsPage() {
  return (
    <Suspense>
      <OrganizationConnectors />
    </Suspense>
  );
}
```

`canManageOrg` only hides controls that would fail. The server decides what a caller may do.

The page for one connector renders `<PlugboardConnectorDetail connectorId={id} canManageOrg={…} />`. A vendor's sign-in returns to the page where it started. That page must not use `plugboard`, `connector` or `code` as query parameters of its own, because the hooks read and remove them.

If your app allows only one kind of connection (`connectionModes`), pass it on: `scopes={["shared"]}`. For a handler that is not at `/api/plugboard`, set `basePath` on the provider.

The [example app](../../examples/nextjs/README.md) has pages for all of the components.

## Your own components

`plugboard/react` has the hooks that the components use, with no other data library:

- `useConnectors`, `useConnector`, `useConnectorTools`, `useConnectorMutations`, `useConnect`
- `useCatalog`, `useRegistrySearch`
- `useSkills`, `useSkill`, `useSkillFile`, `useSkillSearch`, `useSkillMutations`
- `useAccessTokens`

Queries return `{ data, error, isLoading, isFetching, refetch }`, and `describeError(error)` words an error for a person. [design/client.md](../design/client.md) describes each one.

## Updates

The components are your code once they are copied. To see what changed in a newer version, run the same command with `--diff`.
