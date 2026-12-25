import {
  type McpFixture,
  type RegistryFixture,
  startMcpServer,
  startRegistryFixture,
} from "@ai-vita/plugboard-fixtures";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, type Page, test } from "@playwright/test";

import {
  addConnector,
  connection,
  createOrg,
  openChat,
  send,
  signUp,
  uniqueEmail,
} from "./helpers";
import { registryFixturePort } from "./ports";

let mcp: McpFixture;
let registry: RegistryFixture | undefined;
let gateway: Client | undefined;
test.afterEach(async () => {
  await gateway?.close();
  await registry?.close();
  gateway = undefined;
  registry = undefined;
  await mcp.close();
});

/** Invites a member on /orgs and returns the link that accepts the invitation. */
async function invite(page: Page, email: string): Promise<string> {
  await page.getByLabel("Invite by email").fill(email);
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const invitation = page.getByRole("listitem").filter({ hasText: `Invited ${email}` });
  return invitation.locator("code").innerText();
}

const tool = (page: Page, name: string) =>
  page.getByRole("list", { name: "Tools" }).getByRole("listitem").filter({ hasText: name });
/** The control of a tool's policy, and the text it shows, such as "Default (Allow)". */
const policy = (page: Page, name: string) => page.getByLabel(`Policy of ${name}`, { exact: true });
const policyText = (page: Page, name: string) => policy(page, name).locator("option:checked");
/** Runs `change`, which changes the policy, and waits until the server has saved it. */
async function savePolicy(page: Page, change: () => Promise<unknown>) {
  const saved = page.waitForResponse((response) => response.url().endsWith("/policy"));
  await change();
  expect((await saved).status()).toBe(200);
}
const answer = (page: Page) => page.getByTestId("message-assistant").last();

test("a server without auth: call a tool, and approve or deny an Ask tool", async ({ page }) => {
  mcp = await startMcpServer({ auth: "none" });
  await signUp(page);
  await createOrg(page, "Acme");
  await addConnector(page, "Notes", mcp.mcpUrl);

  const shared = connection(page, "Organization connection");
  await expect(shared).toContainText("Not connected");
  await shared.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(shared).toContainText("Organization connection: Connected");
  await expect(policyText(page, "echo")).toHaveText("Default (Allow)");
  await expect(policyText(page, "create_item")).toHaveText("Default (Ask)");

  await openChat(page);
  await send(page, '/call notes_echo {"text":"hello from MCP"}');
  await expect(answer(page)).toContainText("notes_echo returned:");
  await expect(answer(page)).toContainText("hello from MCP");

  await send(page, '/call notes_create_item {"title":"Milk"}');
  await expect(page.getByText("Allow a call to notes_create_item?")).toBeVisible();
  expect(mcp.toolCalls.map((call) => call.name)).toEqual(["echo"]);
  // The approval is kept on the server, so a reload shows it again.
  await page.reload();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(answer(page)).toContainText("notes_create_item returned:");
  await expect(answer(page)).toContainText("Milk");
  expect(mcp.toolCalls.at(-1)).toEqual({ name: "create_item", arguments: { title: "Milk" } });

  await send(page, '/call notes_create_item {"title":"Eggs"}');
  await page.getByRole("button", { name: "Deny" }).click();
  await expect(page.getByText("Denied notes_create_item")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Denied notes_create_item")).toBeVisible();
  await send(page, "still there?");
  await expect(answer(page)).toContainText("Echo: still there?");
  expect(mcp.toolCalls).toHaveLength(2);
});

test("browse the catalog, and install a server from the registry", async ({ page }) => {
  mcp = await startMcpServer({ auth: "none" });
  registry = await startRegistryFixture({
    port: registryFixturePort,
    servers: [
      {
        name: "io.example/notes",
        version: "1.0.0",
        title: "Example Notes",
        description: "Notes of the example",
        remotes: [{ type: "streamable-http", url: mcp.mcpUrl }],
      },
      // Left out: Plugboard cannot connect to a server that runs locally.
      { name: "io.example/notes-local", version: "1.0.0", title: "Local Notes" },
    ],
  });
  await signUp(page);
  await createOrg(page, "Acme");
  await page.getByRole("link", { name: "Connectors", exact: true }).click();
  await expect(page.getByText("There are no connectors yet.")).toBeVisible();
  const catalog = page.getByRole("list", { name: "Catalog" });
  await expect(catalog.getByRole("button", { name: "Install Notion" })).toBeVisible();
  await expect(catalog.getByRole("button", { name: "Install Linear" })).toBeVisible();

  const search = page.getByLabel("Search for a server");
  await search.fill("linear");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(catalog.getByRole("button", { name: "Install Notion" })).toHaveCount(0);
  await expect(catalog.getByRole("button", { name: "Install Linear" })).toBeVisible();
  await expect(page.getByText("No servers found")).toBeVisible();

  await search.fill("io.example");
  await search.press("Enter");
  const results = page.getByRole("list", { name: "Registry results" });
  await expect(results.getByRole("listitem")).toHaveCount(1);
  await expect(results).toContainText("Unverified");
  await expect(results).toContainText(`io.example/notes · ${mcp.mcpUrl}`);
  await results.getByRole("button", { name: "Install Example Notes" }).click();

  await expect(page.getByRole("heading", { name: "Example Notes" })).toBeVisible();
  await expect(page.getByText("Unverified")).toBeVisible();
  const personal = connection(page, "Your connection");
  await personal.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(personal).toContainText("Your connection: Connected");
  await expect(tool(page, "echo")).toBeVisible();

  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Confirm: Delete Example Notes" }).click();
  await expect(page).toHaveURL(/\/connectors$/);
  await expect(page.getByText("There are no connectors yet.")).toBeVisible();
});

test("an API-key server by URL: its key, and a policy for chat and gateway", async ({ page }) => {
  mcp = await startMcpServer({ auth: "headers" });
  await signUp(page);
  await createOrg(page, "Acme");
  await page.getByRole("link", { name: "Connectors", exact: true }).click();
  await page.getByLabel("Title", { exact: true }).fill("Keyed");
  await page.getByLabel("URL", { exact: true }).fill(mcp.mcpUrl);
  await page.getByLabel("The server needs an API key in a header").check();
  await page.getByLabel("Header", { exact: true }).fill("X-API-Key");
  await page.getByLabel("Format of its value").fill("{api_key}");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Keyed" })).toBeVisible();
  const connectorUrl = page.url();

  const shared = connection(page, "Organization connection");
  await shared.getByRole("button", { name: "Connect", exact: true }).click();
  await shared.getByLabel("api_key").fill("wrong");
  await shared.getByRole("button", { name: "Save and connect" }).click();
  await expect(shared.getByRole("alert")).toHaveText("The server rejected these headers");
  await shared.getByLabel("api_key").fill("test-api-key");
  await shared.getByRole("button", { name: "Save and connect" }).click();
  await expect(shared).toContainText("Organization connection: Connected");

  await openChat(page);
  await send(page, '/call keyed_echo {"text":"with a key"}');
  await expect(answer(page)).toContainText("with a key");

  await page.goto(connectorUrl);
  await savePolicy(page, () => policy(page, "echo").selectOption("block"));
  await page.reload();
  await expect(policy(page, "echo")).toHaveValue("block");
  await openChat(page);
  await send(page, '/call keyed_echo {"text":"blocked"}');
  await expect(answer(page)).toContainText("No tool named keyed_echo is available.");
  expect(mcp.toolCalls).toHaveLength(1);

  // The gateway leaves the blocked tool out too, and the Ask tools once an admin hides them.
  await page.goto(connectorUrl);
  const token = await page.evaluate(async () => {
    const response = await fetch("/api/plugboard/tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "E2E" }),
    });
    return (await response.json()).token as string;
  });
  const client = new Client({ name: "e2e", version: "1" });
  gateway = client;
  await client.connect(
    new StreamableHTTPClientTransport(new URL("/api/plugboard/mcp", page.url()), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  );
  const offered = async () => (await client.listTools()).tools.map(({ name }) => name).sort();
  expect(await offered()).toEqual([
    "keyed_create_item",
    "keyed_delete_item",
    "keyed_list_items",
    "keyed_notes_search",
  ]);
  const hide = page.getByLabel(/^Hide tools set to Ask/);
  await savePolicy(page, () => hide.check());
  expect(await offered()).toEqual(["keyed_list_items", "keyed_notes_search"]);
  await page.reload();
  await expect(hide).toBeChecked();
  await expect(policy(page, "echo")).toHaveValue("block");
});

test("an OAuth server: connect, disconnect, and connect again from the chat", async ({ page }) => {
  mcp = await startMcpServer({ auth: "oauth" });
  await signUp(page);
  await createOrg(page, "Acme");
  await addConnector(page, "Tracker", mcp.mcpUrl);
  const connectorUrl = page.url();

  const personal = connection(page, "Your connection");
  await personal.getByRole("button", { name: "Connect", exact: true }).click();
  // Through the authorization server and back, without the callback's query parameters.
  await expect(personal).toContainText("Your connection: Connected");
  await expect(page).toHaveURL(connectorUrl);

  await openChat(page);
  await send(page, '/call tracker_echo {"text":"signed in"}');
  await expect(answer(page)).toContainText("signed in");

  await page.goto(connectorUrl);
  await personal.getByRole("button", { name: "Disconnect", exact: true }).click();
  await personal.getByRole("button", { name: "Confirm: Disconnect your connection" }).click();
  await expect(personal).toContainText("Not connected");

  await openChat(page);
  await send(page, '/call tracker_echo {"text":"signed out"}');
  await expect(answer(page)).toContainText("tracker_echo failed:");
  const link = page.getByRole("status").getByRole("link", { name: "Connect tracker" });
  await expect(link).toBeVisible();
  await page.reload();
  await link.click();
  await expect(page).toHaveURL(connectorUrl);

  await personal.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(personal).toContainText("Your connection: Connected");
  await openChat(page);
  await expect(link).toBeVisible(); // until the next message
  await send(page, '/call tracker_echo {"text":"signed in again"}');
  await expect(answer(page)).toContainText("signed in again");
  await expect(link).toHaveCount(0);
});

for (const [name, registration] of [
  ["without registration", { dcr: false }],
  ["that refuses registration", { refuseRegistration: 403 }],
] as const)
  test(`an OAuth server ${name}: an admin enters a client`, async ({ page }) => {
    mcp = await startMcpServer({
      auth: "oauth",
      authServer: {
        cimd: false,
        ...registration,
        preregistered: [{ clientId: "acme-app", clientSecret: "acme-secret" }],
      },
    });
    await signUp(page);
    await createOrg(page, "Acme");
    await addConnector(page, "Tracker", mcp.mcpUrl);

    const personal = connection(page, "Your connection");
    await personal.getByRole("button", { name: "Connect", exact: true }).click();
    const callback = new URL("/api/plugboard/oauth/callback", page.url()).href;
    await expect(personal.getByRole("form", { name: "OAuth client" })).toContainText(callback);
    await personal.getByLabel("Client ID", { exact: true }).fill("acme-app");
    await personal.getByLabel("Client secret (optional)").fill("acme-secret");
    await personal.getByRole("button", { name: "Save and connect" }).click();
    await expect(personal).toContainText("Your connection: Connected");
    await expect(page.getByText("OAuth client acme-app")).toBeVisible();
    await expect(tool(page, "echo")).toBeVisible();
  });

test("a member uses their own account and cannot manage connectors", async ({ page, browser }) => {
  mcp = await startMcpServer({ auth: "oauth" });
  await signUp(page);
  await createOrg(page, "Acme");
  const memberEmail = uniqueEmail("member");
  const invitationLink = await invite(page, memberEmail);
  await addConnector(page, "Tracker", mcp.mcpUrl);
  const connectorUrl = page.url();
  const own = connection(page, "Your connection");
  await own.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(own).toContainText("Your connection: Connected");

  const context = await browser.newContext();
  const member = await context.newPage();
  await signUp(member, memberEmail);
  await member.goto(invitationLink);
  await member.getByRole("button", { name: "Accept" }).click();
  await expect(member).toHaveURL(/\/orgs$/);
  await expect(member.getByTestId("active-org")).toHaveText("Acme");
  await expect(member.getByRole("main").getByRole("alert")).toHaveCount(0);

  await member.getByRole("link", { name: "Connectors", exact: true }).click();
  await expect(member.getByRole("link", { name: "Tracker" })).toBeVisible();
  await expect(member.getByText("Add a connector", { exact: true })).toHaveCount(0);
  const install = await member.evaluate(async () => {
    const response = await fetch("/api/plugboard/connectors", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ catalogId: "notion" }),
    });
    return response.status;
  });
  expect(install).toBe(403);

  // The owner's personal connection is not the member's.
  await openChat(member);
  await send(member, '/call tracker_echo {"text":"mine"}');
  await member.getByRole("link", { name: "Connect tracker" }).click();
  await expect(member).toHaveURL(connectorUrl);
  // Loaded, so that the absence of a control says something.
  await expect(member.getByRole("heading", { name: "Tracker" })).toBeVisible();
  await expect(connection(member, "Organization connection")).toBeVisible();
  await expect(connection(member, "Organization connection").getByRole("button")).toHaveCount(0);
  await expect(member.getByRole("combobox")).toHaveCount(0);
  await expect(member.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  const personal = connection(member, "Your connection");
  await expect(personal).toContainText("Not connected");
  await personal.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(personal).toContainText("Your connection: Connected");

  await openChat(member);
  await send(member, '/call tracker_echo {"text":"mine"}');
  await expect(answer(member)).toContainText("tracker_echo returned:");

  // Removing the member deletes their connection: it is gone when they join again.
  await page.goto("/orgs");
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove", exact: true })).toHaveCount(0);
  await member.goto(await invite(page, memberEmail));
  await member.getByRole("button", { name: "Accept" }).click();
  await expect(member).toHaveURL(/\/orgs$/);
  await member.goto(connectorUrl);
  await expect(personal).toContainText("Your connection: Not connected");
  await context.close();
});
