import { expect, type Page } from "@playwright/test";

export function uniqueEmail(name: string): string {
  return `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
}

/** Signs up; a new account has no organization, so it lands on /orgs. */
export async function signUp(page: Page, email = uniqueEmail("e2e")): Promise<string> {
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill("E2E User");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("correct-horse-battery");
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page).toHaveURL(/\/orgs$/);
  return email;
}

/** Creates an organization, which becomes the active one. */
export async function createOrg(page: Page, name: string): Promise<void> {
  await page.getByLabel("New organization").fill(name);
  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.getByTestId("active-org")).toHaveText(name);
}

export async function openChat(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Chat", exact: true }).click();
  await expect(page).toHaveURL(/\/chat$/);
}

export async function send(page: Page, message: string): Promise<void> {
  await page.getByLabel("Message").fill(message);
  await page.getByRole("button", { name: "Send" }).click();
}
