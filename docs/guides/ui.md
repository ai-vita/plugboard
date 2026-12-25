# UI components

Plugboard's components come through a [shadcn](https://ui.shadcn.com) registry: the command copies their source into your app, and they use your own buttons, cards and colors. You need a project with shadcn set up (`npx shadcn init`), and `plugboard` 0.1.0 or newer, because the placeholder versions on npm have no `plugboard/react`.

```sh
npx shadcn add ai-vita/plugboard/plugboard-connector-catalog ai-vita/plugboard/plugboard-connector-detail
```

This takes the newest version from GitHub. To get the components of a release, add its tag, best the one of the `plugboard` version that you have installed: `…/plugboard-connector-catalog#v0.1.0`. A commit works too.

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

These four files add the list of connectors and the page of each one. First, who is looking at a page:

```tsx
// app/connectors/with-caller.tsx
import { headers } from "next/headers";
import { PlugboardProvider } from "plugboard/react";
import type { ReactNode } from "react";
import { caps } from "@/lib/plugboard";

/** Renders `children` for a signed-in member, with whether they manage the organization. */
export async function WithCaller({
  children,
}: {
  children: (canManageOrg: boolean) => ReactNode | Promise<ReactNode>;
}) {
  const request = new Request(process.env.APP_URL!, { headers: await headers() });
  const caller = await caps.config.getContext(request);
  if (!caller) return <p>Sign in and choose an organization.</p>;
  return (
    <PlugboardProvider key={caller.orgId}>{await children(caller.role === "admin")}</PlugboardProvider>
  );
}
```

Then the components, which need functions as props and so run in the browser:

```tsx
// app/connectors/connectors.tsx
"use client";

import { useRouter } from "next/navigation";
import {
  PlugboardConnectorCatalog,
  PlugboardConnectorList,
} from "@/components/plugboard-connector-catalog";
import { PlugboardConnectorDetail } from "@/components/plugboard-connector-detail";

const href = ({ id }: { id: string }) => `/connectors/${id}`;

export function Connectors({ canManageOrg }: { canManageOrg: boolean }) {
  const router = useRouter();
  return (
    <>
      <PlugboardConnectorList canManageOrg={canManageOrg} connectorHref={href} />
      {canManageOrg && (
        <PlugboardConnectorCatalog onInstalled={(connector) => router.push(href(connector))} />
      )}
    </>
  );
}

export function Connector({ id, canManageOrg }: { id: string; canManageOrg: boolean }) {
  const router = useRouter();
  return (
    <PlugboardConnectorDetail
      connectorId={id}
      canManageOrg={canManageOrg}
      onDeleted={() => router.push("/connectors")}
    />
  );
}
```

And the two pages:

```tsx
// app/connectors/page.tsx
import { Suspense } from "react";
import { Connectors } from "./connectors";
import { WithCaller } from "./with-caller";

export default function ConnectorsPage() {
  return (
    <Suspense>
      <WithCaller>{(canManageOrg) => <Connectors canManageOrg={canManageOrg} />}</WithCaller>
    </Suspense>
  );
}
```

```tsx
// app/connectors/[id]/page.tsx
import { Suspense } from "react";
import { Connector } from "../connectors";
import { WithCaller } from "../with-caller";

export default function ConnectorPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense>
      <WithCaller>
        {async (canManageOrg) => <Connector id={(await params).id} canManageOrg={canManageOrg} />}
      </WithCaller>
    </Suspense>
  );
}
```

`canManageOrg` only hides controls that would fail. The server decides what a caller may do.

A vendor's sign-in returns to the page where it started. That page must not use `plugboard`, `connector` or `code` as query parameters of its own, because the hooks read and remove them.

If your app allows only one kind of connection (`connectionModes`), pass it on: `scopes={["shared"]}` for the detail, and `scope="shared"` for a connect button, which otherwise makes a personal connection. For a handler that is not at `/api/plugboard`, set `basePath` on the provider.

The [example app](../../examples/nextjs/README.md) has pages for all of the components.

## Your own components

`plugboard/react` has the hooks that the components use, with no other data library:

- `useConnectors`, `useConnector`, `useConnectorTools`, `useConnectorMutations`, `useConnect`
- `useCatalog`, `useRegistrySearch`
- `useSkills`, `useSkill`, `useSkillFile`, `useSkillSearch`, `useSkillMutations`
- `useAccessTokens`

Queries return `{ data, error, isLoading, isFetching, refetch }`, and `describeError(error)` words an error for a person. [design/client.md](../design/client.md) describes each one.

## Updates

The components are your code once they are copied. To see what changed in a newer version, run the same command with `--diff`, and with the new tag if you use one.
