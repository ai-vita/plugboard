import { type McpFixture, startMcpServer } from "@ai-vita/plugboard-fixtures";
import { expect, type Page, test } from "@playwright/test";

import { createOrg, openChat, send, signUp, uniqueEmail } from "./helpers";

let mcp: McpFixture;
test.afterEach(() => mcp.close());

/** Adds a connector by URL and ends on its page. */
async function addConnector(page: Page, title: string, url: string) {
  await page.getByRole("link", { name: "Connectors", exact: true }).click();
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("URL").fill(url);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
}

/** Invites a member on /orgs and returns the link that accepts the invitation. */
async function invite(page: Page, email: string): Promise<string> {
  await page.getByLabel("Invite by email").fill(email);
  await page.getByRole("button", { name: "Invite", exact: true }).click();
  const invitation = page.getByRole("listitem").filter({ hasText: `Invited ${email}` });
  return invitation.locator("code").innerText();
}

const connection = (page: Page, label: "Your connection" | "Organization connection") =>
  page.getByRole("list", { name: "Connections" }).getByRole("listitem").filter({ hasText: label });
const tool = (page: Page, name: string) =>
  page.getByRole("list", { name: "Tools" }).getByRole("listitem").filter({ hasText: name });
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
  await expect(tool(page, "echo")).toContainText("Allow");
  await expect(tool(page, "create_item")).toContainText("Ask");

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
  await personal.getByRole("button", { name: "Disconnect" }).click();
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
  await expect(member.getByText("Add a connector")).toHaveCount(0);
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
  await expect(connection(member, "Organization connection").getByRole("button")).toHaveCount(0);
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
