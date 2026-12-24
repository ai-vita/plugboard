import { type McpFixture, startMcpServer } from "@ai-vita/plugboard-fixtures";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, test } from "@playwright/test";

import { addConnector, connection, createOrg, signUp } from "./helpers";

let mcp: McpFixture;
let client: Client | undefined;
test.beforeEach(async () => {
  mcp = await startMcpServer({ auth: "none" });
});
test.afterEach(async () => {
  await client?.close();
  client = undefined;
  await mcp.close();
});

test("create a token, call a tool through the gateway, and delete the token", async ({ page }) => {
  await signUp(page);
  await createOrg(page, "Acme");
  await addConnector(page, "Notes", mcp.mcpUrl);
  const shared = connection(page, "Organization connection");
  await shared.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(shared).toContainText("Organization connection: Connected");

  await page.getByRole("link", { name: "Access tokens", exact: true }).click();
  await expect(page.getByText("You have no tokens yet.")).toBeVisible();
  await page.getByLabel("Name").fill("Laptop");
  await page.getByRole("button", { name: "Create token" }).click();

  // The client gets what a person copies: the URL and the header of the Cursor configuration.
  const panel = page.getByRole("region", { name: "New token" });
  const snippet = await panel.locator("pre").filter({ hasText: "mcpServers" }).textContent();
  const { url, headers } = JSON.parse(snippet ?? "").mcpServers.plugboard;
  const token = headers.Authorization.replace("Bearer ", "");
  expect(token).toMatch(/^pbat_/);
  await expect(panel).toContainText(
    `claude mcp add --transport http plugboard ${url} --header "Authorization: Bearer ${token}"`,
  );

  client = new Client({ name: "e2e", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
  );
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name)).toContain("notes_echo");
  const echo = { name: "notes_echo", arguments: { text: "hello from the gateway" } };
  expect(await client.callTool(echo)).toMatchObject({
    content: [{ type: "text", text: "hello from the gateway" }],
  });
  expect(mcp.toolCalls).toEqual([{ name: "echo", arguments: echo.arguments }]);

  // The token was shown once; the list has only its start, and now its last use.
  await page.reload();
  const row = page
    .getByRole("list", { name: "Your tokens" })
    .getByRole("listitem")
    .filter({ hasText: "Laptop" });
  await expect(row).toContainText("Last used");
  await expect(row).not.toContainText("Last used never");
  await expect(page.locator("body")).not.toContainText(token);

  await row.getByRole("button", { name: "Delete Laptop" }).click();
  await row.getByRole("button", { name: "Confirm delete Laptop" }).click();
  await expect(page.getByText("You have no tokens yet.")).toBeVisible();
  await expect(client.callTool(echo)).rejects.toMatchObject({ status: 401 });
  expect(mcp.toolCalls).toHaveLength(1);
});
