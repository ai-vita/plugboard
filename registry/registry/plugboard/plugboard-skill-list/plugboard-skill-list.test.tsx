import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PlugboardProvider } from "plugboard/react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  createMockApi,
  type MockApi,
} from "../../../../packages/plugboard/src/react/testing/mock-api.ts";
import {
  createSkillApi,
  githubSource,
  type SkillApi,
  skillView,
} from "../../../../packages/plugboard/src/react/testing/skill-api.ts";
import { PlugboardSkillList, type PlugboardSkillListProps } from "./plugboard-skill-list.tsx";

let api: MockApi;
let skills: SkillApi;

async function renderList(props: PlugboardSkillListProps = {}) {
  render(
    <PlugboardProvider fetch={api.fetch}>
      <PlugboardSkillList {...props} />
    </PlugboardProvider>,
  );
  const list = await screen.findByRole("list", { name: "Skills" });
  return { list, rows: () => within(list).getAllByRole("listitem") };
}

beforeEach(() => {
  skills = createSkillApi([
    skillView({ id: "skl_org", scope: "org", name: "report", source: githubSource }),
    skillView({ id: "skl_own", scope: "personal", name: "report", enabled: false }),
  ]);
  api = createMockApi(skills.handlers);
});

afterEach(() => {
  cleanup();
  // Every request the component made must fit the route table.
  expect(api.problems).toEqual([]);
});

describe("PlugboardSkillList", () => {
  test("shows scope, source and state, and links to the skill", async () => {
    const { rows } = await renderList({ skillHref: (skill) => `/skills/${skill.id}` });
    const [org, own] = rows();
    expect(org?.textContent).toContain("Organization");
    expect(org?.textContent).toContain("From GitHub: acme/skills");
    expect(org?.textContent).not.toContain("Off");
    expect(own?.textContent).toContain("Personal");
    expect(own?.textContent).toContain("Written here");
    expect(own?.textContent).toContain("Off");
    expect(
      within(org as HTMLElement)
        .getByRole("link")
        .getAttribute("href"),
    ).toBe("/skills/skl_org");
  });

  test("a member manages only personal skills", async () => {
    const { rows } = await renderList();
    const [org, own] = rows() as [HTMLElement, HTMLElement];
    expect(within(org).queryAllByRole("button")).toEqual([]);
    expect(within(own).getAllByRole("button")).toHaveLength(2);
  });

  test("turns a skill off and on", async () => {
    await renderList({ canManageOrg: true });
    fireEvent.click(screen.getByRole("button", { name: "Turn off report (organization)" }));
    await screen.findByRole("button", { name: "Turn on report (organization)" });
    fireEvent.click(screen.getByRole("button", { name: "Turn on report (personal)" }));
    await screen.findByRole("button", { name: "Turn off report (personal)" });
    expect(api.callsOf("skills.update").map((c) => [c.path, c.body])).toEqual([
      ["/skills/skl_org", { enabled: false }],
      ["/skills/skl_own", { enabled: true }],
    ]);
  });

  test("delete asks to confirm, then removes the skill", async () => {
    const { rows } = await renderList();
    fireEvent.click(screen.getByRole("button", { name: "Delete report (personal)" }));
    const cancel = screen.getByRole("button", { name: "Cancel deleting report (personal)" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Delete report (personal)" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete report (personal)" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete report (personal)" }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(api.callsOf("skills.delete").map((c) => c.path)).toEqual(["/skills/skl_own"]);
  });

  test("a failed delete shows the server's message, and the list loads again", async () => {
    const { rows } = await renderList();
    // Another tab turned the organization skill off and deleted this one.
    fireEvent.click(screen.getByRole("button", { name: "Delete report (personal)" }));
    api.on({
      "skills.delete": () => {
        throw new Error("lost");
      },
    });
    // A thrown Error rejects the fetch, as a lost connection does.
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete report (personal)" }));
    expect((await screen.findByRole("alert")).textContent).toContain("did not respond");
    screen.getByRole("button", { name: "Delete report (personal)" });
    expect(rows()).toHaveLength(2);
  });

  test("says so when there are no skills", async () => {
    skills.skills = [];
    render(
      <PlugboardProvider fetch={api.fetch}>
        <PlugboardSkillList />
      </PlugboardProvider>,
    );
    await screen.findByText("There are no skills yet.");
  });
});
