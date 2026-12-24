import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PlugboardProvider } from "plugboard/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PlugboardError } from "../../../../packages/plugboard/src/core/errors.ts";
import {
  createMockApi,
  type MockApi,
} from "../../../../packages/plugboard/src/react/testing/mock-api.ts";
import { createSkillApi } from "../../../../packages/plugboard/src/react/testing/skill-api.ts";
import {
  PlugboardSkillInstall,
  type PlugboardSkillInstallProps,
  parseRepository,
} from "./plugboard-skill-install.tsx";

let api: MockApi;

function renderInstall(props: PlugboardSkillInstallProps = {}) {
  render(
    <PlugboardProvider fetch={api.fetch}>
      <PlugboardSkillInstall {...props} />
    </PlugboardProvider>,
  );
}

const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const bodies = () => api.callsOf("skills.install").map((c) => c.body);

beforeEach(() => {
  api = createMockApi(createSkillApi([]).handlers);
});

afterEach(() => {
  cleanup();
  // Every request the component made must fit the route table.
  expect(api.problems).toEqual([]);
});

test("parseRepository reads owner/name and GitHub addresses", () => {
  expect(parseRepository(" acme/skills ")).toEqual({ repo: "acme/skills" });
  for (const url of [
    "https://github.com/acme/skills/tree/main/pdf",
    "http://www.github.com/acme/skills/tree/main/pdf",
    "github.com/acme/skills/tree/main/pdf",
  ]) {
    expect(parseRepository(url)).toEqual({ url: "https://github.com/acme/skills/tree/main/pdf" });
  }
  for (const other of ["", "skills", "a/b/c", "https://gitlab.com/a/b", "git@github.com:a/b"]) {
    expect(parseRepository(other)).toBeNull();
  }
});

describe("PlugboardSkillInstall", () => {
  test("installs a folder of a repository and clears the form", async () => {
    const onInstalled = vi.fn();
    renderInstall({ onInstalled });
    fill("GitHub repository", "acme/skills");
    fill("Folder", "/skills/pdf/");
    fill("Branch, tag or commit", "v1");
    press("Install");
    await screen.findByText("Installed installed.");
    expect(bodies()).toEqual([
      { scope: "personal", repo: "acme/skills", path: "skills/pdf", ref: "v1" },
    ]);
    expect(onInstalled).toHaveBeenCalledWith(expect.objectContaining({ name: "installed" }));
    expect((screen.getByLabelText("GitHub repository") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Folder") as HTMLInputElement).value).toBe("");
  });

  test("a URL names its own folder and ref", async () => {
    renderInstall();
    fill("Folder", "typed/before");
    fill("GitHub repository", "github.com/acme/skills/tree/main/pdf");
    const folder = screen.getByLabelText("Folder") as HTMLInputElement;
    expect([folder.disabled, folder.value]).toEqual([true, ""]);
    press("Install");
    await screen.findByText("Installed installed.");
    expect(bodies()).toEqual([
      { scope: "personal", url: "https://github.com/acme/skills/tree/main/pdf" },
    ]);
  });

  test("only someone who may manage them installs for the organization", async () => {
    renderInstall({ canManageOrg: true });
    fill("Install for", "org");
    fill("GitHub repository", "acme/skills");
    press("Install");
    await screen.findByText("Installed installed.");
    expect(bodies()).toEqual([{ scope: "org", repo: "acme/skills" }]);
    cleanup();
    renderInstall();
    expect(screen.queryByLabelText("Install for")).toBeNull();
  });

  test("something that is not a repository is not sent", async () => {
    renderInstall();
    fill("GitHub repository", "https://example.com/acme/skills");
    press("Install");
    expect((await screen.findByRole("alert")).textContent).toContain("owner/name");
    expect(bodies()).toEqual([]);
  });

  test("a failure keeps the form and says why GitHub failed", async () => {
    api.on({
      "skills.install": () => {
        throw new PlugboardError("upstream_error", "GitHub failed", { message: "rate limited" });
      },
    });
    renderInstall();
    fill("GitHub repository", "acme/skills");
    press("Install");
    expect((await screen.findByRole("alert")).textContent).toBe("GitHub failed: rate limited");
    expect((screen.getByLabelText("GitHub repository") as HTMLInputElement).value).toBe(
      "acme/skills",
    );
  });

  test("searches on submit and installs a result by its name", async () => {
    renderInstall({ canManageOrg: true });
    fill("Install for", "org");
    fill("Search skills.sh", "p");
    expect((screen.getByRole("button", { name: "Search" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fill("Search skills.sh", "pdf");
    expect(api.callsOf("skills.search")).toEqual([]);
    press("Search");
    const results = await screen.findByRole("list", { name: "Search results" });
    expect(results.textContent).toContain("acme/skills · 12 installs");
    fireEvent.click(
      within(results).getByRole("button", { name: "Install pdf-tools from acme/skills" }),
    );
    await screen.findByText("Installed installed.");
    expect(bodies()).toEqual([{ scope: "org", repo: "acme/skills", skill: "pdf-tools" }]);
  });

  test("a failed search can be tried again, and a search that is turned off says so", async () => {
    let error = new PlugboardError("upstream_error", "Skill search failed", { message: "503" });
    api.on({
      "skills.search": () => {
        throw error;
      },
    });
    renderInstall();
    fill("Search skills.sh", "pdf");
    press("Search");
    expect((await screen.findByRole("alert")).textContent).toBe("Skill search failed: 503");
    error = new PlugboardError("not_found", "skill search is turned off") as never;
    press("Search");
    await screen.findByText("Skill search is turned off.");
    api.on({ "skills.search": () => ({ items: [] }) });
    press("Search");
    await waitFor(() => screen.getByText("No skills found."));
  });
});
