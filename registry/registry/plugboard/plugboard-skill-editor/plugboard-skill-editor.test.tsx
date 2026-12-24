import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PlugboardProvider } from "plugboard/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PlugboardError } from "../../../../packages/plugboard/src/core/errors.ts";
import { parseSkillMd } from "../../../../packages/plugboard/src/core/skill-package.ts";
import {
  createMockApi,
  type MockApi,
} from "../../../../packages/plugboard/src/react/testing/mock-api.ts";
import {
  COMMIT_2,
  createSkillApi,
  githubSource,
  type SkillApi,
  skillView,
} from "../../../../packages/plugboard/src/react/testing/skill-api.ts";
import {
  newSkillMd,
  PlugboardNewSkill,
  type PlugboardNewSkillProps,
  PlugboardSkillEditor,
  type PlugboardSkillEditorProps,
  treeRows,
} from "./plugboard-skill-editor.tsx";

let api: MockApi;
let skills: SkillApi;

async function renderEditor(props: Partial<PlugboardSkillEditorProps> = {}) {
  render(
    <PlugboardProvider fetch={api.fetch}>
      <PlugboardSkillEditor skillId="skl_1" {...props} />
    </PlugboardProvider>,
  );
  return textOf("SKILL.md");
}

const textOf = async (path: string) =>
  (await screen.findByLabelText(`Text of ${path}`)) as HTMLTextAreaElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const written = () =>
  api
    .callsOf("skills.writeFile")
    .map((c) => [
      c.params.path,
      new TextDecoder("utf-8", { ignoreBOM: true }).decode(c.body as Uint8Array),
    ]);

beforeEach(() => {
  skills = createSkillApi([skillView({ source: githubSource })]);
  api = createMockApi(skills.handlers);
});

afterEach(() => {
  cleanup();
  // Every request the component made must fit the route table.
  expect(api.problems).toEqual([]);
});

test("treeRows puts SKILL.md first and keeps folders together", () => {
  const rows = treeRows(["a-b/x.md", "a/b/y.md", "SKILL.md", "a/x.md", "a.md", "Z.md"]);
  expect(rows.map((row) => `${"  ".repeat(row.depth)}${row.type} ${row.name}`)).toEqual([
    "file SKILL.md",
    "file Z.md",
    "folder a",
    "  folder b",
    "    file y.md",
    "  file x.md",
    "folder a-b",
    "  file x.md",
    "file a.md",
  ]);
});

test("newSkillMd is a valid SKILL.md whatever the member types", () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  for (const [name, description] of [
    ["123", 'Quotes " and: colons # and\ttabs'],
    ["true", "- 技能 \\ 'x'"],
  ] as const) {
    expect(parseSkillMd(encode(newSkillMd(name, description)), [])).toMatchObject({
      name,
      description,
    });
  }
});

describe("PlugboardSkillEditor", () => {
  test("edits and saves a file", async () => {
    const text = await renderEditor();
    expect(text.value).toBe("# pdf-tools\n");
    expect(button("Save").disabled).toBe(true);
    type(text, "# New\n");
    screen.getByText("Unsaved changes");
    fireEvent.click(button("Save"));
    await screen.findByText("Saved");
    expect(written()).toEqual([["SKILL.md", "# New\n"]]);
    expect(text.value).toBe("# New\n");
    expect(button("Save").disabled).toBe(true);
    // The edit made it an authored skill, which has no updates.
    await waitFor(() => expect(screen.queryByRole("region", { name: "Source" })).toBeNull());
  });

  test("typing the old text again leaves nothing to save", async () => {
    const text = await renderEditor();
    type(text, "x");
    type(text, "# pdf-tools\n");
    expect(button("Save").disabled).toBe(true);
  });

  test("keeps unsaved text of a file while another one is open", async () => {
    const text = await renderEditor();
    type(text, "draft");
    fireEvent.click(button("references/style.md"));
    expect((await textOf("references/style.md")).value).toBe("Short sentences.\n");
    fireEvent.click(button("SKILL.md (unsaved)"));
    expect((await textOf("SKILL.md")).value).toBe("draft");
    fireEvent.click(button("Discard changes"));
    expect((await textOf("SKILL.md")).value).toBe("# pdf-tools\n");
    expect(written()).toEqual([]);
  });

  test("what is typed while a save runs stays unsaved", async () => {
    const text = await renderEditor();
    let finish = () => {};
    api.on({
      "skills.writeFile": () =>
        new Promise<undefined>((resolve) => {
          finish = () => resolve(undefined);
        }),
    });
    type(text, "one");
    fireEvent.click(button("Save"));
    await screen.findByText("Saving…");
    type(text, "one two");
    await act(async () => finish());
    await screen.findByText("Unsaved changes");
    expect(text.value).toBe("one two");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a failed save keeps the text and says why", async () => {
    api.on({
      "skills.writeFile": () => {
        throw new PlugboardError("validation", "Invalid SKILL.md: name is required", {
          issues: [],
        });
      },
    });
    const text = await renderEditor();
    type(text, "broken");
    fireEvent.click(button("Save"));
    expect((await screen.findByRole("alert")).textContent).toContain("name is required");
    expect(text.value).toBe("broken");
    expect(button("Save").disabled).toBe(false);
  });

  test("keeps the line ends and the byte-order mark of a file", async () => {
    skills.files.skl_1 = { "SKILL.md": "\uFEFFa\r\nb\r\n" };
    const text = await renderEditor();
    expect(text.value).toBe("\uFEFFa\nb\n");
    type(text, "\uFEFFa\nb\nc\n");
    fireEvent.click(button("Save"));
    await screen.findByText("Saved");
    expect(written()).toEqual([["SKILL.md", "\uFEFFa\r\nb\r\nc\r\n"]]);
  });

  test("adds a file, but opens one that exists instead of erasing it", async () => {
    await renderEditor();
    type(screen.getByLabelText("New file"), "notes/new.md");
    fireEvent.click(button("Add"));
    expect((await textOf("notes/new.md")).value).toBe("");
    expect(written()).toEqual([["notes/new.md", ""]]);
    type(screen.getByLabelText("New file"), "references/style.md");
    fireEvent.click(button("Add"));
    expect((await textOf("references/style.md")).value).toBe("Short sentences.\n");
    expect(written()).toHaveLength(1);
  });

  test("a file name that is not a path is refused", async () => {
    await renderEditor();
    type(screen.getByLabelText("New file"), "/etc/x");
    fireEvent.click(button("Add"));
    expect((await screen.findByRole("alert")).textContent).toContain("Not a valid file path");
  });

  test("deletes a file after a confirmation, but never SKILL.md", async () => {
    await renderEditor();
    expect(screen.queryByRole("button", { name: "Delete SKILL.md" })).toBeNull();
    fireEvent.click(button("references/style.md"));
    await textOf("references/style.md");
    fireEvent.click(button("Delete references/style.md"));
    expect(document.activeElement).toBe(button("Cancel deleting references/style.md"));
    fireEvent.click(button("Confirm delete references/style.md"));
    await textOf("SKILL.md");
    const files = screen.getByRole("list", { name: "Files" });
    await waitFor(() => expect(within(files).getAllByRole("button")).toHaveLength(1));
    expect(api.callsOf("skills.deleteFile").map((c) => c.params.path)).toEqual([
      "references/style.md",
    ]);
  });

  test("a file that is not text cannot be edited", async () => {
    skills.files.skl_1 = { "SKILL.md": "x", "logo.png": new Uint8Array([0xff, 0xfe]) };
    await renderEditor();
    fireEvent.click(button("logo.png"));
    await screen.findByText(/This file is not text \(2 bytes\)/);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  test("checks for an update, installs it, and warns about text based on the old version", async () => {
    const text = await renderEditor();
    fireEvent.click(button("Check for updates"));
    await screen.findByText("Up to date.");
    skills.latest = COMMIT_2;
    type(text, "draft");
    fireEvent.click(button("Check for updates"));
    await screen.findByText("Version 2222222 is available.");
    fireEvent.click(button("Update"));
    expect((await screen.findByRole("alert")).textContent).toContain("This file changed");
    expect(text.value).toBe("draft");
    fireEvent.click(button("Discard changes"));
    expect(text.value).toBe("# updated\n");
    await screen.findByText("2222222");
    button("Check for updates");
    expect(screen.queryByRole("button", { name: "references/style.md" })).toBeNull();
  });

  test("an organization skill is read-only for a member", async () => {
    skills.skills = [skillView({ scope: "org", source: githubSource })];
    const text = await renderEditor();
    expect(text.readOnly).toBe(true);
    const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual(["SKILL.md", "references/style.md"]);
    cleanup();
    expect((await renderEditor({ canManageOrg: true })).readOnly).toBe(false);
  });

  test("a skill that does not exist says so", async () => {
    render(
      <PlugboardProvider fetch={api.fetch}>
        <PlugboardSkillEditor skillId="skl_gone" />
      </PlugboardProvider>,
    );
    expect((await screen.findByRole("alert")).textContent).toContain("Skill not found");
  });
});

describe("PlugboardNewSkill", () => {
  function renderNew(props: PlugboardNewSkillProps = {}) {
    render(
      <PlugboardProvider fetch={api.fetch}>
        <PlugboardNewSkill {...props} />
      </PlugboardProvider>,
    );
  }

  test("creates a skill with a first SKILL.md", async () => {
    const onCreated = vi.fn();
    renderNew({ canManageOrg: true, onCreated });
    type(screen.getByLabelText("Name"), " release-notes ");
    expect(button("Create").disabled).toBe(true);
    type(screen.getByLabelText("Description"), "How we write them");
    type(screen.getByLabelText("Create for"), "org");
    fireEvent.click(button("Create"));
    await screen.findByText("Created written.");
    expect(api.callsOf("skills.create")[0]?.body).toEqual({
      scope: "org",
      files: [{ path: "SKILL.md", content: newSkillMd("release-notes", "How we write them") }],
    });
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ name: "written" }));
  });

  test("shows the server's message and keeps the fields", async () => {
    api.on({
      "skills.create": () => {
        throw new PlugboardError("conflict", "A skill with this name exists", { field: "name" });
      },
    });
    renderNew();
    expect(screen.queryByLabelText("Create for")).toBeNull();
    type(screen.getByLabelText("Name"), "taken");
    type(screen.getByLabelText("Description"), "x");
    fireEvent.click(button("Create"));
    expect((await screen.findByRole("alert")).textContent).toContain("this name exists");
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("taken");
  });
});
