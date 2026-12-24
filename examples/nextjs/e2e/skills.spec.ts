import { type GitHubFixture, startGitHubFixture, zip } from "@ai-vita/plugboard-fixtures";
import { expect, type Page, test } from "@playwright/test";

import { createOrg, openChat, send, signUp } from "./helpers";
import { githubFixturePort } from "./ports";

const REPO = "acme/skills";

const skillMd = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: About ${name}\n---\n\n${body}\n`;
const pdfTools = (body: string) => [
  { path: "README.md", content: "Skills of Acme" },
  { path: "skills/pdf-tools/SKILL.md", content: skillMd("pdf-tools", body) },
  { path: "skills/pdf-tools/references/forms.md", content: "Fill every field." },
];

let github: GitHubFixture;
test.beforeEach(async () => {
  github = await startGitHubFixture({
    repos: { [REPO]: { refs: { main: pdfTools("Use the first PDF way.") } } },
    port: githubFixturePort,
  });
});
test.afterEach(() => github.close());

async function openSkills(page: Page) {
  await page.getByRole("link", { name: "Skills", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Skills", exact: true })).toBeVisible();
}
const row = (page: Page, name: string) =>
  page.getByRole("list", { name: "Skills" }).getByRole("listitem").filter({ hasText: name });
const answer = (page: Page) => page.getByTestId("message-assistant").last();

async function loadSkill(page: Page, name: string, expected: string) {
  await openChat(page);
  await send(page, `/skill ${name}`);
  await expect(answer(page)).toContainText("load_skill returned:");
  await expect(answer(page)).toContainText(expected);
}

test("upload a skill, edit it, turn it off, and load it in chat", async ({ page }) => {
  await signUp(page);
  await createOrg(page, "Acme");
  await openSkills(page);
  await page.getByLabel("Zip file").setInputFiles({
    name: "release-notes.zip",
    mimeType: "application/zip",
    buffer: Buffer.from(
      zip([
        { path: "release-notes/SKILL.md", content: skillMd("release-notes", "Write a lot.") },
        { path: "release-notes/references/style.md", content: "Short sentences." },
      ]),
    ),
  });
  await page.getByLabel("Upload for").selectOption("org");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await expect(page.getByText("Uploaded release-notes.")).toBeVisible();
  await expect(row(page, "release-notes")).toContainText("Organization");
  await loadSkill(page, "release-notes", "Write a lot.");

  await openSkills(page);
  await page.getByRole("link", { name: "release-notes" }).click();
  await page
    .getByLabel("Text of SKILL.md")
    .fill(skillMd("release-notes", "Write one line per change."));
  await page.getByRole("button", { name: "references/style.md", exact: true }).click();
  await page.getByLabel("Text of references/style.md").fill("Shorter sentences.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  // The unsaved text of the other file is still there.
  await page.getByRole("button", { name: "SKILL.md (unsaved)" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Text of SKILL.md")).toHaveValue(/Write one line per change\./);
  await page.getByRole("button", { name: "references/style.md" }).click();
  await expect(page.getByLabel("Text of references/style.md")).toHaveValue("Shorter sentences.");
  await loadSkill(page, "release-notes", "Write one line per change.");

  await openSkills(page);
  await page.getByRole("button", { name: "Turn off release-notes (organization)" }).click();
  await expect(row(page, "release-notes")).toContainText("Off");
  await openChat(page);
  await send(page, "/skill release-notes");
  await expect(answer(page)).toContainText("No skills are available.");
});

test("install a skill from GitHub, load it in chat, and update it", async ({ page }) => {
  await signUp(page);
  await createOrg(page, "Acme");
  await openSkills(page);
  await page.getByLabel("GitHub repository").fill(REPO);
  await page.getByLabel("Folder").fill("skills/pdf-tools");
  await page.getByRole("button", { name: "Install", exact: true }).click();
  await expect(page.getByText("Installed pdf-tools.")).toBeVisible();
  await expect(row(page, "pdf-tools")).toContainText(`From GitHub: ${REPO}`);
  await loadSkill(page, "pdf-tools", "Use the first PDF way.");

  const latest = github.setRef(REPO, "main", pdfTools("Use the second PDF way."));
  await openSkills(page);
  await page.getByRole("link", { name: "pdf-tools" }).click();
  await page.getByRole("button", { name: "Check for updates" }).click();
  await expect(page.getByText(`Version ${latest.slice(0, 7)} is available.`)).toBeVisible();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect(page.getByLabel("Text of SKILL.md")).toHaveValue(/Use the second PDF way\./);
  await loadSkill(page, "pdf-tools", "Use the second PDF way.");
});
