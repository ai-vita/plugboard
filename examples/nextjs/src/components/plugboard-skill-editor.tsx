"use client";

// `plugboard-skill-editor` (client.md §2): the files of a skill as a tree with a text editor, the
// update check of a GitHub skill, and `PlugboardNewSkill`, the form that writes a new skill. Data
// comes only through the skill hooks.

import {
  describeError,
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

/** For calls whose error a hook keeps and the component shows. */
const ignore = () => {};

function ErrorText({ error }: { error: PlugboardClientError | undefined }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {describeError(error)}
    </p>
  );
}

export function PlugboardSkillEditor({
  skillId,
  canManageOrg = false,
  className,
}: PlugboardSkillEditorProps) {
  const { data: skill, error, refetch } = useSkill(skillId);
  const loadError = error && (
    <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
      Could not load the skill: {describeError(error)}
      <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>
        Try again
      </Button>
    </div>
  );
  if (!skill) {
    return loadError || <p className="text-sm text-muted-foreground">Loading the skill…</p>;
  }
  const canManage = skill.scope === "personal" || canManageOrg;
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>{skill.name}</CardTitle>
        <CardDescription>{skill.description}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        {/* The skill may be deleted by now; the files below keep unsaved text. */}
        {loadError}
        {skill.source.type === "github" && (
          <GitHubSource skillId={skill.id} source={skill.source} canManage={canManage} />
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
  const [updated, setUpdated] = useState(false);
  // A check answers for the commit that the skill had then.
  const available = check?.current === source.commit && check.updateAvailable;

  function press() {
    setUpdated(false);
    setCheck(null);
    if (available) applyUpdate(skillId).then(() => setUpdated(true), ignore);
    else checkUpdate(skillId).then(setCheck, ignore);
  }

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
            {/* One button for both steps, so that it keeps focus between them. */}
            <Button
              type="button"
              variant={available ? "default" : "outline"}
              size="sm"
              disabled={isPending}
              onClick={press}
            >
              {available ? "Update" : "Check for updates"}
            </Button>
            <span role="status">
              {available
                ? `Version ${check.latest.slice(0, 7)} is available.`
                : updated
                  ? "Updated."
                  : check && "Up to date."}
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

/** What the editor knows of one file; kept above the open file, so switching files loses nothing. */
interface FileState {
  draft?: Draft;
  /** One change at a time, so that a save cannot bring back a file that is being deleted. */
  busy?: "saving" | "deleting";
  /** Also set for a file just created, which the skill's file list may not have yet. */
  saved?: boolean;
  /** Why the last save or delete failed. */
  error?: PlugboardClientError;
}

/** A textarea holds `\n` only, so files with other line ends are edited with it. */
const toLf = (text: string) => text.replace(/\r\n?/g, "\n");

/** Edited text with the line ends of the file: CRLF when all of them were, `\n` otherwise. */
function withLineEndsOf(original: string, text: string): string {
  const crlf = original.includes("\r\n") && !/(^|[^\r])\n/.test(original);
  return crlf ? text.replaceAll("\n", "\r\n") : text;
}

function Files({ skill, canManage }: { skill: SkillDetail; canManage: boolean }) {
  const { writeFile, deleteFile } = useSkillMutations();
  const [selected, setSelected] = useState(SKILL_MD);
  const [states, setStates] = useState<ReadonlyMap<string, FileState>>(new Map());
  const panel = useRef<HTMLElement>(null);

  const existing = skill.files.map((file) => file.path);
  // An update or another member can delete a file that has unsaved text; it stays reachable.
  const deleted = [...states]
    .filter(([path, state]) => state.draft && !existing.includes(path))
    .map(([path]) => path);
  const paths = [...existing, ...deleted];
  const path = paths.includes(selected) || states.get(selected)?.saved ? selected : SKILL_MD;

  const shown = useRef(path);
  shown.current = path;

  const patch = (file: string, change: (state: FileState) => FileState) =>
    setStates((all) => new Map(all).set(file, change(all.get(file) ?? {})));

  const unsaved = [...states.values()].some((state) => state.draft);
  useEffect(() => {
    if (!unsaved) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [unsaved]);

  const failed = (file: string, cause: unknown) =>
    patch(file, (state) => ({ ...state, busy: undefined, error: cause as PlugboardClientError }));

  function discard(file: string) {
    patch(file, () => ({}));
    panel.current?.focus(); // the button that had it is gone
  }

  function open(file: string) {
    if (!paths.includes(file)) patch(file, () => ({ saved: true })); // just created
    setSelected(file);
  }

  async function remove(file: string) {
    patch(file, (state) => ({ ...state, busy: "deleting", saved: false, error: undefined }));
    try {
      await deleteFile(skill.id, file);
    } catch (cause) {
      failed(file, cause);
      return;
    }
    patch(file, () => ({}));
    if (shown.current !== file) return; // the member went on to another file
    setSelected(SKILL_MD);
    panel.current?.focus();
  }

  /** `original` is the version that the save replaces; null when the file does not exist. */
  async function save(file: string, text: string, original: string | null) {
    const lineEnds = original ?? states.get(file)?.draft?.base ?? "";
    const content = withLineEndsOf(lineEnds, text);
    patch(file, (state) => ({ ...state, busy: "saving", saved: false, error: undefined }));
    try {
      await writeFile(skill.id, file, content, { base: original });
    } catch (cause) {
      failed(file, cause);
      return;
    }
    patch(file, ({ draft }) =>
      // What was typed while the save ran is newer than what was saved.
      draft && draft.text !== text
        ? { draft: { text: draft.text, base: content } }
        : { saved: true },
    );
  }

  return (
    <div className="grid gap-6 md:grid-cols-[16rem_1fr]">
      <div className="grid content-start gap-4">
        <ul aria-label="Files" className="grid gap-0.5 text-sm">
          {treeRows(paths).map((row) => (
            <li key={`${row.type} ${row.path}`} style={{ paddingLeft: `${row.depth}rem` }}>
              {row.type === "folder" ? (
                <span className="block truncate px-2 py-1 text-muted-foreground">{row.name}/</span>
              ) : (
                <button
                  type="button"
                  title={row.path}
                  aria-label={states.get(row.path)?.draft ? `${row.path} (unsaved)` : row.path}
                  aria-current={row.path === path}
                  onClick={() => setSelected(row.path)}
                  className="w-full truncate rounded-md px-2 py-1 text-left hover:bg-accent aria-[current=true]:bg-accent aria-[current=true]:font-medium"
                >
                  {row.name}
                  {states.get(row.path)?.draft && " •"}
                </button>
              )}
            </li>
          ))}
        </ul>
        {canManage && <NewFile skillId={skill.id} paths={paths} onOpen={open} />}
      </div>
      <section
        ref={panel}
        tabIndex={-1}
        aria-label={path}
        className="grid min-w-0 content-start gap-3 outline-none"
      >
        {deleted.includes(path) ? (
          <DeletedFile
            path={path}
            state={states.get(path) ?? {}}
            onEdit={(text) =>
              patch(path, (state) => ({ ...state, draft: { text, base: state.draft?.base ?? "" } }))
            }
            onSave={(text) => save(path, text, null)}
            onDiscard={() => discard(path)}
          />
        ) : (
          <FileEditor
            key={path}
            skillId={skill.id}
            path={path}
            canManage={canManage}
            state={states.get(path) ?? {}}
            patch={(change) => patch(path, change)}
            onSave={(text, original) => save(path, text, original)}
            onDiscard={() => discard(path)}
            onDelete={() => void remove(path)}
          />
        )}
      </section>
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
    if (!paths.includes(path)) {
      try {
        // Only when there is no such file: an empty file must not replace someone else's new one.
        await writeFile(skillId, path, "", { base: null });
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

function SaveBar({
  state,
  onSave,
  onDiscard,
}: {
  state: FileState;
  /** Null when the text cannot be saved. */
  onSave: ((text: string) => void) | null;
  onDiscard(): void;
}) {
  const { draft, busy, saved, error } = state;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        disabled={!draft || !onSave || busy !== undefined}
        onClick={() => {
          if (draft) onSave?.(draft.text);
        }}
      >
        Save
      </Button>
      {draft && (
        <Button type="button" variant="ghost" disabled={busy !== undefined} onClick={onDiscard}>
          Discard changes
        </Button>
      )}
      <span role="status" className="text-sm text-muted-foreground">
        {busy === "saving"
          ? "Saving…"
          : draft
            ? error
              ? "Not saved"
              : "Unsaved changes"
            : saved && "Saved"}
      </span>
    </div>
  );
}

/** Unsaved text of a file that no longer exists. */
function DeletedFile({
  path,
  state,
  onEdit,
  onSave,
  onDiscard,
}: {
  path: string;
  state: FileState;
  onEdit(text: string): void;
  onSave(text: string): void;
  onDiscard(): void;
}) {
  return (
    <>
      <code className="text-sm break-all">{path}</code>
      <Textarea
        aria-label={`Text of ${path}`}
        value={state.draft?.text ?? ""}
        spellCheck={false}
        className="min-h-96 font-mono text-xs"
        onChange={(e) => onEdit(e.target.value)}
      />
      <p role="alert" className="text-sm text-destructive">
        This file was deleted while you had unsaved changes. Saving creates it again.
      </p>
      <SaveBar state={state} onSave={onSave} onDiscard={onDiscard} />
      <ErrorText error={state.error} />
    </>
  );
}

function FileEditor({
  skillId,
  path,
  canManage,
  state,
  patch,
  onSave,
  onDiscard,
  onDelete,
}: {
  skillId: string;
  path: string;
  canManage: boolean;
  state: FileState;
  patch(change: (state: FileState) => FileState): void;
  onSave(text: string, original: string): void;
  onDiscard(): void;
  onDelete(): void;
}) {
  const file = useSkillFile(skillId, path);
  const [confirming, setConfirming] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  // Keep focus here when the buttons swap, instead of losing it to the page.
  useEffect(() => {
    if (!moved.current) return;
    (confirming ? cancelButton : deleteButton).current?.focus();
  }, [confirming]);

  const loadError = file.error && (
    <div role="alert" className="flex items-start gap-3 text-sm text-destructive">
      Could not load {path}: {describeError(file.error)}
      <Button type="button" variant="outline" size="sm" onClick={() => file.refetch()}>
        Try again
      </Button>
    </div>
  );
  if (!file.data) {
    return loadError || <p className="text-sm text-muted-foreground">Loading {path}…</p>;
  }

  const { draft, busy } = state;
  const original = file.data.text;
  const changed = draft !== undefined && draft.base !== original;
  // The refusal of `writeFile` itself (status 0), which the warning below explains better.
  const stale = changed && state.error?.code === "conflict" && state.error.status === 0;

  function confirm(next: boolean) {
    moved.current = true;
    setConfirming(next);
  }

  function edit(text: string, loaded: string) {
    patch((current) =>
      // While a save runs, the old text is a change to what is being saved.
      text === toLf(loaded) && !current.busy
        ? {}
        : { ...current, saved: false, draft: { text, base: current.draft?.base ?? loaded } },
    );
  }

  return (
    <>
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
                  disabled={busy !== undefined}
                  aria-label={`Confirm delete ${path}`}
                  onClick={onDelete}
                >
                  Delete
                </Button>
                <Button
                  ref={cancelButton}
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy === "deleting"}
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
                disabled={busy !== undefined}
                aria-label={`Delete ${path}`}
                onClick={() => confirm(true)}
              >
                Delete
              </Button>
            )}
          </span>
        )}
      </div>
      {/* The text below is then from an earlier load. */}
      {loadError}
      {original === null && !draft ? (
        <p className="text-sm text-muted-foreground">
          This file is not text ({file.data.size.toLocaleString()} bytes), so it cannot be shown
          here.
        </p>
      ) : (
        <>
          <Textarea
            aria-label={`Text of ${path}`}
            value={draft?.text ?? toLf(original ?? "")}
            readOnly={!canManage || busy === "deleting"}
            spellCheck={false}
            className="min-h-96 font-mono text-xs"
            onChange={(e) => edit(e.target.value, original ?? "")}
          />
          {changed && busy !== "saving" && (
            <p role="alert" className="text-sm text-destructive">
              {original === null
                ? "This file was replaced by one that is not text, so your changes cannot be saved. Copy what you need, then discard them."
                : "This file changed since you started to edit it. Saving replaces the new version; discard your changes to see it."}
            </p>
          )}
          {canManage && (
            <SaveBar
              state={state}
              onSave={original === null ? null : (text) => onSave(text, original)}
              onDiscard={onDiscard}
            />
          )}
        </>
      )}
      <ErrorText error={stale ? undefined : state.error} />
    </>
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
    let skill: SkillView;
    try {
      skill = await create({ scope, files: [{ path: SKILL_MD, content }] });
    } catch {
      return; // shown from `error`
    }
    setName("");
    setDescription("");
    setCreated(skill.name);
    onCreated?.(skill);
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
              aria-describedby={`${id}-name-rule`}
              onChange={(e) => setName(e.target.value)}
            />
            <p id={`${id}-name-rule`} className="text-xs text-muted-foreground">
              Lowercase letters, digits and single hyphens.
            </p>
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
