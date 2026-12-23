import { expect, test } from "@playwright/test";

test("sign up, create an organization, and get an echo in chat", async ({ page }) => {
  const email = `e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

  await page.goto("/sign-up");
  await page.getByLabel("Name").fill("E2E User");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-horse-battery");
  await page.getByRole("button", { name: "Sign up" }).click();

  // A new account has no organization, so it lands on /orgs.
  await expect(page).toHaveURL(/\/orgs$/);
  await page.getByLabel("New organization").fill("Acme");
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByTestId("active-org")).toHaveText("Acme");

  await page.getByRole("link", { name: "Chat", exact: true }).click();
  await expect(page).toHaveURL(/\/chat$/);
  await page.getByLabel("Message").fill("hello plugboard");
  await page.getByRole("button", { name: "Send" }).click();

  await expect(page.getByTestId("message-user")).toHaveText("hello plugboard");
  await expect(page.getByTestId("message-assistant")).toHaveText("Echo: hello plugboard");
});
