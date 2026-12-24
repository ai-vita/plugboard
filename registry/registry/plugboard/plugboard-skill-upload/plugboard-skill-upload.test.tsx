import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PlugboardProvider } from "plugboard/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { PlugboardError } from "../../../../packages/plugboard/src/core/errors.ts";
import {
  createMockApi,
  type MockApi,
} from "../../../../packages/plugboard/src/react/testing/mock-api.ts";
import { createSkillApi } from "../../../../packages/plugboard/src/react/testing/skill-api.ts";
import { PlugboardSkillUpload, type PlugboardSkillUploadProps } from "./plugboard-skill-upload.tsx";

let api: MockApi;

function renderUpload(props: PlugboardSkillUploadProps = {}) {
  render(
    <PlugboardProvider fetch={api.fetch}>
      <PlugboardSkillUpload {...props} />
    </PlugboardProvider>,
  );
}

const zipOf = (bytes: Uint8Array<ArrayBuffer>) => new File([bytes], "skill.zip");
const choose = (file: File) =>
  fireEvent.change(screen.getByLabelText("Zip file"), { target: { files: [file] } });
const button = () => screen.getByRole("button", { name: "Upload" }) as HTMLButtonElement;

beforeEach(() => {
  api = createMockApi(createSkillApi([]).handlers);
});

afterEach(() => {
  cleanup();
  // Every request the component made must fit the route table.
  expect(api.problems).toEqual([]);
});

describe("PlugboardSkillUpload", () => {
  test("uploads the zip for the chosen scope", async () => {
    const onUploaded = vi.fn();
    renderUpload({ canManageOrg: true, onUploaded });
    expect(button().disabled).toBe(true);
    const bytes = new Uint8Array([0x50, 0x4b, 3, 4]);
    choose(zipOf(bytes));
    fireEvent.change(screen.getByLabelText("Upload for"), { target: { value: "org" } });
    fireEvent.click(button());
    await screen.findByText("Uploaded uploaded.");
    expect(api.callsOf("skills.upload").map((c) => c.body)).toEqual([
      { scope: "org", file: bytes },
    ]);
    expect(onUploaded).toHaveBeenCalledWith(expect.objectContaining({ name: "uploaded" }));
    expect(button().disabled).toBe(true);
    expect((screen.getByLabelText("Upload for") as HTMLSelectElement).value).toBe("org");
  });

  test("a member uploads personal skills only", () => {
    renderUpload();
    expect(screen.queryByLabelText("Upload for")).toBeNull();
  });

  test("a zip that would not fit in a request with its form is not sent", async () => {
    renderUpload();
    choose(zipOf(new Uint8Array(6 * 1024 * 1024 - 100)));
    expect((await screen.findByRole("alert")).textContent).toContain("larger than 6 MB");
    expect(button().disabled).toBe(true);
  });

  test("shows what the server says is wrong, until another file is chosen", async () => {
    api.on({
      "skills.upload": () => {
        throw new PlugboardError("validation", "A skill needs a SKILL.md at its root", {
          issues: [],
        });
      },
    });
    renderUpload();
    choose(zipOf(new Uint8Array([1])));
    fireEvent.click(button());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "A skill needs a SKILL.md at its root",
    );
    choose(zipOf(new Uint8Array([2])));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
