"use client";

// `plugboard-skill-editor` (client.md §2): the files of a skill as a tree with a text editor, the
// update check of a GitHub skill, and `PlugboardNewSkill`, the form that writes a new skill. Data
// comes only through the skill hooks.

import {
  type PlugboardClientError,
  type SkillDetail,
  type SkillScope,
  type SkillUpdateCheck,
  type SkillView,
  useSkill,
  useSkillFile,
  useSkillMutations,
} from "plugboard/react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export interface PlugboardSkillEditorProps {
  skillId: string;
  /**
   * Whether the member may change the organization's skills (`skill.org.manage`, an admin by
   * default). Without it an organization skill is read-only here; the server decides.
   */
  canManageOrg?: boolean;
  className?: string;
}

const SKILL_MD = "SKILL.md";

/** GitHub's failures say what went wrong only in their details. */
function messageOf(error: PlugboardClientError): string {
  const reason =
    error.code === "upstream_error"
      ? (error.details as { message?: string } | undefined)?.message
      : undefined;
  return reason ? `${error.message}: ${reason}` : error.message;
}

function ErrorText({ error }: { error: PlugboardClientError | undefined }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {messageOf(error)}
    </p>
  );
}

export function PlugboardSkillEditor({
  skillId,
  canManageOrg = false,
  className,
}: PlugboardSkillEditorProps) {
  const { data: skill, error, refetch } = useSkill(skillId);
  if (!skill) {
    return error ? (
      <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
        Could not load the skill: {error.message}
        <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>
          Try again
        </Button>
      </div>
    ) : (
      <p className="text-sm text-muted-foreground">Loading the skill…</p>
    );
  }
  const canManage = skill.scope === "personal" || canManageOrg;
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>{skill.name}</CardTitle>
        <CardDescription>{skill.description}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        {skill.source.type === "github" && (
          <GitHubSource
            // A check answers for one commit.
            key={skill.source.commit}
            skillId={skill.id}
            source={skill.source}
            canManage={canManage}
          />
        )}
        <Files key={skill.id} skill={skill} canManage={canManage} />
      </CardContent>
    </Card>
  );
}

function GitHubSource({
  skillId,
  source,
  canManage,
}: {
  skillId: string;
  source: Extract<SkillView["source"], { type: "github" }>;
  canManage: boolean;
}) {
  const { checkUpdate, applyUpdate, isPending, error } = useSkillMutations();
  const [check, setCheck] = useState<SkillUpdateCheck | null>(null);
  return (
    <section aria-label="Source" className="grid gap-2 text-sm">
      <p>
        From GitHub: {source.repo}
        {source.path && `, folder ${source.path}`}
        {source.ref !== "HEAD" && `, at ${source.ref}`}{" "}
        <code className="text-xs text-muted-foreground">{source.commit.slice(0, 7)}</code>
      </p>
      {canManage && (
        <>
          <p className="text-muted-foreground">
            If you change a file here, the skill becomes your own copy and gets no more updates.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {check?.updateAvailable ? (
              <Button
                type="button"
                size="sm"
                disabled={isPending}
                onClick={() => {
                  applyUpdate(skillId).catch(() => {}); // shown below
                }}
              >
                Update
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isPending}
                onClick={() => {
                  checkUpdate(skillId).then(setCheck, () => setCheck(null));
                }}
              >
                Check for updates
              </Button>
            )}
            <span role="status">
              {check &&
                (check.updateAvailable
                  ? `Version ${check.latest.slice(0, 7)} is available.`
                  : "Up to date.")}
            </span>
          </div>
          <ErrorText error={error} />
        </>
      )}
    </section>
  );
}

type TreeRow =
  | { type: "folder"; path: string; name: string; depth: number }
  | { type: "file"; path: string; name: string; depth: number };

/** `SKILL.md` first, then the other files by path, with a row for each folder before its files. */
export function treeRows(paths: readonly string[]): TreeRow[] {
  const rows: TreeRow[] = [];
  const folders = new Set<string>();
  // Sorted by segments, so that the files of a folder stay together (`a/x` before `a-b/x`).
  const sorted = paths
    .map((path) => ({ path, segments: path.split("/") }))
    .sort((a, b) => {
      if (a.path === SKILL_MD || b.path === SKILL_MD) return a.path === SKILL_MD ? -1 : 1;
      for (let i = 0; i < Math.min(a.segments.length, b.segments.length); i++) {
        const [x, y] = [a.segments[i] as string, b.segments[i] as string];
        if (x !== y) return x < y ? -1 : 1;
      }
      return a.segments.length - b.segments.length;
    });
  for (const { path, segments } of sorted) {
    for (let depth = 0; depth < segments.length - 1; depth++) {
      const folder = segments.slice(0, depth + 1).join("/");
      if (folders.has(folder)) continue;
      folders.add(folder);
      rows.push({ type: "folder", path: folder, name: segments[depth] as string, depth });
    }
    const depth = segments.length - 1;
    rows.push({ type: "file", path, name: segments[depth] as string, depth });
  }
  return rows;
}

interface Draft {
  text: string;
  /** The file's text when the edit began, to tell when someone else changed it since. */
  base: string;
}

/** A textarea holds `\n` only, so files with other line ends are compared and edited as `\n`. */
const toLf = (text: string) => text.replace(/\r\n?/g, "\n");

function Files({ skill, canManage }: { skill: SkillDetail; canManage: boolean }) {
  const [selected, setSelected] = useState(SKILL_MD);
  // Unsaved text by path, so that looking at another file loses nothing.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  // An update or another member can remove the selected file.
  const path = skill.files.some((file) => file.path === selected) ? selected : SKILL_MD;

  function setDraft(file: string, draft: Draft | null) {
    setDrafts(({ [file]: _, ...others }) => (draft ? { ...others, [file]: draft } : others));
  }

  return (
    <div className="grid gap-6 md:grid-cols-[16rem_1fr]">
      <div className="grid content-start gap-4">
        <ul aria-label="Files" className="grid gap-0.5 text-sm">
          {treeRows(skill.files.map((file) => file.path)).map((row) => (
            <li key={`${row.type} ${row.path}`} style={{ paddingLeft: `${row.depth}rem` }}>
              {row.type === "folder" ? (
                <span className="block truncate px-2 py-1 text-muted-foreground">{row.name}/</span>
              ) : (
                <button
                  type="button"
                  title={row.path}
                  aria-label={drafts[row.path] ? `${row.path} (unsaved)` : row.path}
                  aria-current={row.path === path}
                  onClick={() => setSelected(row.path)}
                  className="w-full truncate rounded-md px-2 py-1 text-left hover:bg-accent aria-[current=true]:bg-accent aria-[current=true]:font-medium"
                >
                  {row.name}
                  {drafts[row.path] && " •"}
                </button>
              )}
            </li>
          ))}
        </ul>
        {canManage && (
          <NewFile
            skillId={skill.id}
            paths={skill.files.map((file) => file.path)}
            onOpen={setSelected}
          />
        )}
      </div>
      <FileEditor
        key={path}
        skillId={skill.id}
        path={path}
        canManage={canManage}
        draft={drafts[path] ?? null}
        setDraft={setDraft}
        onDeleted={() => setSelected(SKILL_MD)}
      />
    </div>
  );
}

function NewFile({
  skillId,
  paths,
  onOpen,
}: {
  skillId: string;
  paths: readonly string[];
  onOpen(path: string): void;
}) {
  const { writeFile, isPending, error } = useSkillMutations();
  const [value, setValue] = useState("");
  const id = useId();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const path = value.trim();
    // Writing an empty file over one that exists would erase it.
    if (!paths.includes(path)) {
      try {
        await writeFile(skillId, path, "");
      } catch {
        return; // shown from `error`
      }
    }
    setValue("");
    onOpen(path);
  }

  return (
    <form onSubmit={submit} className="grid gap-2">
      <Label htmlFor={id}>New file</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          value={value}
          placeholder="references/style.md"
          onChange={(e) => setValue(e.target.value)}
        />
        <Button type="submit" variant="outline" disabled={!value.trim() || isPending}>
          Add
        </Button>
      </div>
      <ErrorText error={error} />
    </form>
  );
}

function FileEditor({
  skillId,
  path,
  canManage,
  draft,
  setDraft,
  onDeleted,
}: {
  skillId: string;
  path: string;
  canManage: boolean;
  draft: Draft | null;
  setDraft(path: string, draft: Draft | null): void;
  onDeleted(): void;
}) {
  const file = useSkillFile(skillId, path);
  const { writeFile, deleteFile, isPending, error, reset } = useSkillMutations();
  const [saved, setSaved] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  // Keep focus here when the buttons swap, instead of losing it to the page.
  useEffect(() => {
    if (!moved.current) return;
    (confirming ? cancelButton : deleteButton).current?.focus();
  }, [confirming]);
  // What the member typed while a save ran is newer than what was saved.
  const latest = useRef(draft);
  latest.current = draft;

  if (!file.data) {
    return file.error ? (
      <div role="alert" className="flex items-start gap-3 text-sm text-destructive">
        Could not load {path}: {file.error.message}
        <Button type="button" variant="outline" size="sm" onClick={() => file.refetch()}>
          Try again
        </Button>
      </div>
    ) : (
      <p className="text-sm text-muted-foreground">Loading {path}…</p>
    );
  }

  const original = file.data.text;
  const loaded = original === null ? null : toLf(original);

  async function save(text: string) {
    setSaved(false);
    try {
      const crlf = original?.includes("\r\n");
      await writeFile(skillId, path, crlf ? text.replaceAll("\n", "\r\n") : text);
    } catch {
      return; // shown from `error`; the draft stays
    }
    const current = latest.current;
    setDraft(path, current && current.text !== text ? { text: current.text, base: text } : null);
    setSaved(true);
  }

  function confirm(next: boolean) {
    moved.current = true;
    setConfirming(next);
  }

  return (
    <section aria-label={path} className="grid min-w-0 content-start gap-3">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
        <code className="text-sm break-all">{path}</code>
        {canManage && path !== SKILL_MD && (
          <span className="flex gap-2">
            {confirming ? (
              <>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={isPending}
                  aria-label={`Confirm delete ${path}`}
                  onClick={() => {
                    deleteFile(skillId, path).then(
                      () => {
                        setDraft(path, null);
                        onDeleted();
                      },
                      () => confirm(false), // shown from `error`
                    );
                  }}
                >
                  Delete
                </Button>
                <Button
                  ref={cancelButton}
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isPending}
                  aria-label={`Cancel deleting ${path}`}
                  onClick={() => confirm(false)}
                >
                  Cancel
                </Button>
              </>
            ) : (
              <Button
                ref={deleteButton}
                type="button"
                variant="outline"
                size="sm"
                disabled={isPending}
                aria-label={`Delete ${path}`}
                onClick={() => {
                  reset();
                  confirm(true);
                }}
              >
                Delete
              </Button>
            )}
          </span>
        )}
      </div>

      {loaded === null ? (
        <p className="text-sm text-muted-foreground">
          This file is not text ({file.data.size.toLocaleString()} bytes), so it cannot be shown
          here.
        </p>
      ) : (
        <>
          <Textarea
            aria-label={`Text of ${path}`}
            value={draft?.text ?? loaded}
            readOnly={!canManage}
            spellCheck={false}
            className="min-h-96 font-mono text-xs"
            onChange={(e) => {
              const text = e.target.value;
              setSaved(false);
              setDraft(path, text === loaded ? null : { text, base: draft?.base ?? loaded });
            }}
          />
          {draft && draft.base !== loaded && (
            <p role="alert" className="text-sm text-destructive">
              This file changed since you started to edit it. Saving replaces the new version;
              discard your changes to see it.
            </p>
          )}
          {canManage && (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                disabled={!draft || isPending}
                onClick={() => draft && void save(draft.text)}
              >
                Save
              </Button>
              {draft && (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={isPending}
                  onClick={() => {
                    reset();
                    setDraft(path, null);
                  }}
                >
                  Discard changes
                </Button>
              )}
              <span role="status" className="text-sm text-muted-foreground">
                {isPending && !confirming
                  ? "Saving…"
                  : draft
                    ? "Unsaved changes"
                    : saved && "Saved"}
              </span>
            </div>
          )}
        </>
      )}
      <ErrorText error={error} />
    </section>
  );
}

export interface PlugboardNewSkillProps {
  /** Whether the member may create skills for the organization; see `PlugboardSkillEditor`. */
  canManageOrg?: boolean;
  /** Called with the new skill, for example to open its page with the editor. */
  onCreated?: (skill: SkillView) => void;
  className?: string;
}

/** A first `SKILL.md`. JSON strings are YAML strings too, whatever the member typed. */
export function newSkillMd(name: string, description: string): string {
  const fields = `name: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}`;
  return `---\n${fields}\n---\n\n# ${name}\n\nWrite the instructions for the agent here.\n`;
}

export function PlugboardNewSkill({
  canManageOrg = false,
  onCreated,
  className,
}: PlugboardNewSkillProps) {
  const { create, isPending, error } = useSkillMutations();
  const [scope, setScope] = useState<SkillScope>("personal");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const id = useId();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreated(null);
    const content = newSkillMd(name.trim(), description.trim());
    try {
      const skill = await create({ scope, files: [{ path: SKILL_MD, content }] });
      setName("");
      setDescription("");
      setCreated(skill.name);
      onCreated?.(skill);
    } catch {
      // Shown from `error`.
    }
  }

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Write a skill</CardTitle>
        <CardDescription>
          The agent reads the description to decide when to load the skill.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor={`${id}-name`}>Name</Label>
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={64}
              placeholder="release-notes"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-description`}>Description</Label>
            <Input
              id={`${id}-description`}
              value={description}
              maxLength={1024}
              placeholder="How we write release notes. Use it when asked for release notes."
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-end gap-3">
            {canManageOrg && (
              <div className="grid gap-2">
                <Label htmlFor={`${id}-scope`}>Create for</Label>
                <select
                  id={`${id}-scope`}
                  value={scope}
                  onChange={(e) => setScope(e.target.value as SkillScope)}
                  className="h-9 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
                >
                  <option value="personal">Only me</option>
                  <option value="org">Everyone in the organization</option>
                </select>
              </div>
            )}
            <Button type="submit" disabled={!name.trim() || !description.trim() || isPending}>
              Create
            </Button>
            <span role="status" className="text-sm">
              {created !== null && `Created ${created}.`}
            </span>
          </div>
          <ErrorText error={error} />
        </form>
      </CardContent>
    </Card>
  );
}
