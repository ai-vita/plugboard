# Deployment

## Where it runs

Plugboard needs the Node.js runtime, 22.12 or newer. Edge runtimes do not work, because the protection against [requests to private addresses](security.md#requests-to-other-servers) needs Node's DNS and sockets.

| | Long-running process (a VM, a container, Fly) | Serverless functions |
|---|---|---|
| Works | yes, the best fit | yes |
| Upstream MCP connections | kept and used again for 10 minutes | often opened again, with the handshake and the tool list |
| Several instances | designed for it: shared state is in the database. Not tested yet with two servers. | the same |

A function must be allowed to run as long as its work takes. Through the gateway, one tool call may take 60 seconds, and connecting to the server comes on top, so allow two minutes. An agent's turn can take longer. The agent's sessions need storage that all instances share, which the [agent guide](agent.md)'s in-memory example is not.

## Before you go live

1. **Serve the app on https,** and set `baseURL` to its public origin. Some servers recognize your app only through a document that Plugboard serves on public https ([connectors](connectors.md#oauth)). The sign-in cookie is marked `Secure` when `baseURL` is https.
2. **Give production its own secret,** and keep it as you keep the database's password. Without it, the stored credentials cannot be read ([security](security.md#keys)).
3. **Run the migrations** before the new version starts.
4. **Call `purge`** where organizations, members and users are deleted ([host contract](host.md#delete-data-mandatory)).
5. **Register OAuth clients** for vendors that need one, with the production redirect URL.

If the origin changes later, users may have to connect again, because vendors tie an authorization to the address of your app.

## Next.js

- **Variables at build time.** `next build` loads your route files, so `plugboard()` runs then, and throws if `APP_URL` or `PLUGBOARD_SECRET` is missing. Set them for the build as well, or create `caps` on the first request, as the [example](../../examples/nextjs/src/lib/plugboard.ts) does. In the second case, export functions from the route file instead of `caps.handlers`.
- **No route config.** Node.js is the default for route handlers. Don't add `export const runtime = "nodejs"`: a new Next.js 16 app has Cache Components on, which rejects it.
- **One `caps` per module copy.** Next.js can bundle a module more than once. Don't share `caps` through `globalThis`: Plugboard recognizes its errors by their class, which differs between the copies.

## Reverse proxies

A wrong `baseURL` shows when someone connects: the vendor refuses the redirect address, sends the browser to the wrong place, or refuses to register your app, and then the UI asks an admin for an OAuth client. Without https, except on `localhost`, saves also fail with 403 `forbidden`, because Plugboard then has only the `Origin` header to compare with `baseURL`. Let the headers `Origin`, `Sec-Fetch-Site`, `Authorization` and `Cookie` through, and allow request bodies of 6 MB for skill uploads.

## Logs

Problems that the answer to a request leaves out, such as a server that could not list its tools or why a vendor refused to register your app, are logged with `console.warn` and `console.error` and start with `[plugboard]`. Logs have no credentials in them.
