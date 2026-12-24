"use client";

// `plugboard-skill-install` (client.md §2): installs a skill from GitHub, by repository or URL,
// or from a search of skills.sh, whose results are installed from GitHub too (skills.md §3). Data
// comes only through `useSkillSearch` and `useSkillMutations`.

import {
  type InstallSkillInput,
  type PlugboardClientError,
  type SkillScope,
  type SkillSearchResult,
  type SkillView,
  useSkillMutations,
  useSkillSearch,
} from "plugboard/react";
import { type FormEvent, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface PlugboardSkillInstallProps {
  /**
   * Whether the member may install skills for the organization (`skill.org.manage`, an admin by
   * default). It only hides the choice; the server decides.
   */
  canManageOrg?: boolean;
  onInstalled?: (skill: SkillView) => void;
  className?: string;
}

/** What the repository field names; null when it is neither `owner/name` nor a GitHub URL. */
export function parseRepository(input: string): { repo: string } | { url: string } | null {
  const value = input.trim();
  // As copied from the address bar, where browsers hide the scheme.
  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/(.+)$/i.exec(value);
  if (url) return { url: `https://github.com/${url[1]}` };
  return /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(value) ? { repo: value } : null;
}

/** GitHub's and skills.sh's failures say what went wrong only in their details. */
function messageOf(error: PlugboardClientError): string {
  const reason =
    error.code === "upstream_error"
      ? (error.details as { message?: string } | undefined)?.message
      : undefined;
  return reason ? `${error.message}: ${reason}` : error.message;
}

export function PlugboardSkillInstall({
  canManageOrg = false,
  onInstalled,
  className,
}: PlugboardSkillInstallProps) {
  const { install, isPending, error, reset } = useSkillMutations();
  const [scope, setScope] = useState<SkillScope>("personal");
  const [repository, setRepository] = useState("");
  const [folder, setFolder] = useState("");
  const [ref, setRef] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [installed, setInstalled] = useState<string | null>(null);
  const id = useId();

  const target = parseRepository(repository);
  const isUrl = target !== null && "url" in target;

  async function run(input: InstallSkillInput): Promise<boolean> {
    setInstalled(null);
    setInvalid(false);
    try {
      const skill = await install(input);
      setInstalled(skill.name);
      onInstalled?.(skill);
      return true;
    } catch {
      return false; // shown from `error`
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target) {
      reset();
      setInstalled(null);
      setInvalid(true);
      return;
    }
    const path = folder.trim().replace(/^\/+|\/+$/g, "");
    const input: InstallSkillInput =
      "url" in target
        ? { scope, url: target.url }
        : {
            scope,
            repo: target.repo,
            ...(path && { path }),
            ...(ref.trim() && { ref: ref.trim() }),
          };
    if (await run(input)) {
      setRepository("");
      setFolder("");
      setRef("");
    }
  }

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Install a skill</CardTitle>
        <CardDescription>
          From a public GitHub repository. A skill tells the agent what to do, so install only
          skills that you trust.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        {canManageOrg && (
          <div className="grid justify-start gap-2">
            <Label htmlFor={`${id}-scope`}>Install for</Label>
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

        <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
          <div className="grid min-w-64 flex-2 gap-2">
            <Label htmlFor={`${id}-repository`}>GitHub repository</Label>
            <Input
              id={`${id}-repository`}
              value={repository}
              placeholder="owner/name or https://github.com/…"
              aria-invalid={invalid}
              onChange={(e) => {
                setRepository(e.target.value);
                setInvalid(false);
              }}
            />
          </div>
          <div className="grid min-w-32 flex-1 gap-2">
            <Label htmlFor={`${id}-folder`}>Folder</Label>
            {/* A URL names its own folder and ref. */}
            <Input
              id={`${id}-folder`}
              value={isUrl ? "" : folder}
              disabled={isUrl}
              placeholder="skills/pdf"
              onChange={(e) => setFolder(e.target.value)}
            />
          </div>
          <div className="grid min-w-32 flex-1 gap-2">
            <Label htmlFor={`${id}-ref`}>Branch, tag or commit</Label>
            <Input
              id={`${id}-ref`}
              value={isUrl ? "" : ref}
              disabled={isUrl}
              placeholder="default branch"
              onChange={(e) => setRef(e.target.value)}
            />
          </div>
          <Button type="submit" disabled={isPending || !repository.trim()}>
            Install
          </Button>
        </form>

        {invalid && (
          <p role="alert" className="text-sm text-destructive">
            Enter a repository as owner/name, or its https://github.com/ address.
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {messageOf(error)}
          </p>
        )}
        <p role="status" className="min-h-5 text-sm">
          {isPending ? "Installing…" : installed !== null && `Installed ${installed}.`}
        </p>

        <SkillSearch
          disabled={isPending}
          onInstall={({ repo, skill }) => void run({ scope, repo, skill })}
        />
      </CardContent>
    </Card>
  );
}

function SkillSearch({
  disabled,
  onInstall,
}: {
  disabled: boolean;
  onInstall(result: SkillSearchResult): void;
}) {
  const [text, setText] = useState("");
  // Searched on submit only: the query goes to skills.sh.
  const [query, setQuery] = useState<string | null>(null);
  const results = useSkillSearch(query);
  const id = useId();

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (text.trim() === query) void results.refetch();
    else setQuery(text.trim());
  }

  return (
    <div className="grid gap-4">
      <form onSubmit={search} className="flex flex-wrap items-end gap-3">
        <div className="grid min-w-64 flex-1 gap-2">
          <Label htmlFor={id}>Search skills.sh</Label>
          <Input id={id} type="search" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <Button type="submit" variant="outline" disabled={text.trim().length < 2}>
          Search
        </Button>
      </form>
      {results.error ? (
        <p role="alert" className="text-sm text-destructive">
          {results.error.code === "not_found"
            ? "Skill search is turned off."
            : messageOf(results.error)}
        </p>
      ) : results.isLoading ? (
        <p className="text-sm text-muted-foreground">Searching…</p>
      ) : results.data?.length === 0 ? (
        <p className="text-sm text-muted-foreground">No skills found.</p>
      ) : (
        results.data && (
          <ul aria-label="Search results" className="divide-y">
            {results.data.map((result) => (
              <li
                key={`${result.repo}/${result.skill}`}
                className="flex items-center justify-between gap-3 py-2 text-sm"
              >
                <span className="min-w-0">
                  <span className="font-medium">{result.name}</span>{" "}
                  <span className="text-muted-foreground">
                    {result.repo}
                    {result.installs !== undefined &&
                      ` · ${result.installs.toLocaleString()} installs`}
                  </span>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  aria-label={`Install ${result.name} from ${result.repo}`}
                  onClick={() => onInstall(result)}
                >
                  Install
                </Button>
              </li>
            ))}
          </ul>
        )
      )}
    </div>
  );
}
