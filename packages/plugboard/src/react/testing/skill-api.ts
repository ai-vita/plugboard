// Handlers for the `/skills` routes of the mock API that keep skills and their files the way the
// skills and skill-sources modules do: a content change adds two to the revision, which a write
// may ask for, and makes a GitHub skill authored, and another id is not found.

import { PlugboardError } from "../../core/errors.ts";
import type { ApiName } from "../../core/routes.ts";
import type { SkillView } from "../../core/views.ts";
import { T0 } from "./fixtures.ts";
import type { MockHandler } from "./mock-api.ts";

export const COMMIT_1 = "1".repeat(40);
export const COMMIT_2 = "2".repeat(40);

export function skillView(overrides: Partial<SkillView> = {}): SkillView {
  return {
    id: "skl_1",
    scope: "personal",
    name: "pdf-tools",
    description: "Reads PDF files",
    source: { type: "authored" },
    revision: 1,
    sizeBytes: 100,
    enabled: true,
    updatedAt: T0,
    ...overrides,
  };
}

export const githubSource: SkillView["source"] = {
  type: "github",
  repo: "acme/skills",
  path: "skills/pdf-tools",
  ref: "HEAD",
  commit: COMMIT_1,
};

export interface SkillApi {
  skills: SkillView[];
  /** Contents by skill id and path. */
  files: Record<string, Record<string, string | Uint8Array>>;
  /** The commit GitHub has. */
  latest: string;
  handlers: Partial<Record<ApiName, MockHandler>>;
}

const bytes = (content: string | Uint8Array) =>
  typeof content === "string" ? new TextEncoder().encode(content) : content;

export function createSkillApi(initial: SkillView[] = [skillView()]): SkillApi {
  const find = (id: string | undefined): SkillView => {
    const skill = state.skills.find((s) => s.id === id);
    if (!skill) throw new PlugboardError("not_found", "Skill not found");
    return skill;
  };
  const replace = (id: string, patch: Partial<SkillView>): SkillView => {
    const next = { ...find(id), ...patch };
    state.skills = state.skills.map((s) => (s.id === id ? next : s));
    return next;
  };
  const add = (skill: SkillView, files: Record<string, string | Uint8Array>): SkillView => {
    state.skills = [...state.skills, skill];
    state.files[skill.id] = files;
    return skill;
  };
  const edited = (id: string) =>
    replace(id, { revision: find(id).revision + 2, source: { type: "authored" } });
  const nextId = () => `skl_${state.skills.length + 1}`;

  const state: SkillApi = {
    skills: [...initial],
    files: Object.fromEntries(
      initial.map((s) => [
        s.id,
        { "SKILL.md": `# ${s.name}\n`, "references/style.md": "Short sentences.\n" },
      ]),
    ),
    latest: COMMIT_1,
    handlers: {
      "skills.list": () => ({ items: state.skills }),
      "skills.search": ({ query }) => ({
        items: [
          {
            name: `${query.q}-tools`,
            repo: "acme/skills",
            skill: `${query.q}-tools`,
            installs: 12,
          },
        ],
      }),
      "skills.create": ({ body }) => {
        const { scope, files } = body as {
          scope: SkillView["scope"];
          files: { path: string; content: string }[];
        };
        return add(
          skillView({ id: nextId(), scope, name: "written" }),
          Object.fromEntries(files.map((f) => [f.path, f.content])),
        );
      },
      "skills.install": ({ body }) => {
        const { scope } = body as { scope: SkillView["scope"] };
        return add(skillView({ id: nextId(), scope, name: "installed", source: githubSource }), {
          "SKILL.md": "# installed\n",
        });
      },
      "skills.upload": ({ body }) => {
        const { scope } = body as { scope: SkillView["scope"] };
        return add(
          skillView({ id: nextId(), scope, name: "uploaded", source: { type: "upload" } }),
          { "SKILL.md": "# uploaded\n" },
        );
      },
      "skills.get": ({ params }) => ({
        ...find(params.id),
        files: Object.entries(state.files[params.id as string] ?? {})
          .map(([path, content]) => ({ path, size: bytes(content).byteLength }))
          .sort((a, b) => (a.path < b.path ? -1 : 1)),
      }),
      "skills.readFile": ({ params }) => {
        const content = state.files[find(params.id).id]?.[params.path as string];
        if (content === undefined) throw new PlugboardError("not_found", "File not found");
        return bytes(content);
      },
      "skills.writeFile": ({ params, query, body }) => {
        const { id, revision } = find(params.id);
        if (query.revision !== undefined && query.revision !== revision) {
          throw new PlugboardError("conflict", "The skill changed meanwhile; try again");
        }
        edited(id);
        state.files[id] = { ...state.files[id], [params.path as string]: body as Uint8Array };
        return undefined;
      },
      "skills.deleteFile": ({ params }) => {
        const { id } = edited(find(params.id).id);
        const { [params.path as string]: _, ...rest } = state.files[id] ?? {};
        state.files[id] = rest;
        return undefined;
      },
      "skills.update": ({ params, body }) =>
        replace(find(params.id).id, body as { enabled: boolean }),
      "skills.delete": ({ params }) => {
        const { id } = find(params.id);
        state.skills = state.skills.filter((s) => s.id !== id);
        return undefined;
      },
      "skills.checkUpdate": ({ params }) => {
        const { source } = find(params.id);
        if (source.type !== "github") throw new Error("not a GitHub skill");
        return {
          current: source.commit,
          latest: state.latest,
          updateAvailable: state.latest !== source.commit,
        };
      },
      "skills.applyUpdate": ({ params }) => {
        const skill = find(params.id);
        if (skill.source.type !== "github") throw new Error("not a GitHub skill");
        state.files[skill.id] = { "SKILL.md": "# updated\n" };
        return replace(skill.id, {
          revision: skill.revision + 2,
          source: { ...skill.source, commit: state.latest },
        });
      },
    },
  };
  return state;
}
