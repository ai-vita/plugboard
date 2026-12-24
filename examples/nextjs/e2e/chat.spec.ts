import { expect, test } from "@playwright/test";

import { createOrg, openChat, send, signUp } from "./helpers";

test("sign up, create an organization, and get an echo in chat", async ({ page }) => {
  await signUp(page);
  await createOrg(page, "Acme");

  await openChat(page);
  await send(page, "hello plugboard");

  await expect(page.getByTestId("message-user")).toHaveText("hello plugboard");
  await expect(page.getByTestId("message-assistant")).toHaveText("Echo: hello plugboard");
});
