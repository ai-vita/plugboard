"use client";

// `plugboard-skill-upload` (client.md §2): uploads a skill as a zip (skills.md §3). Data comes
// only through `useSkillMutations`.

import { describeError, type SkillScope, type SkillView, useSkillMutations } from "plugboard/react";
import { type FormEvent, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface PlugboardSkillUploadProps {
  /**
   * Whether the member may upload skills for the organization (`skill.org.manage`, an admin by
   * default). It only hides the choice; the server decides.
   */
  canManageOrg?: boolean;
  onUploaded?: (skill: SkillView) => void;
  className?: string;
}

/**
 * The server's limit for the request, less some room for the form around the zip (security.md
 * §3). Checked here too, because a server that refuses a
 * body before it has read it can look like a lost connection to the browser.
 */
const MAX_ZIP_BYTES = 6 * 1024 * 1024 - 1024;

export function PlugboardSkillUpload({
  canManageOrg = false,
  onUploaded,
  className,
}: PlugboardSkillUploadProps) {
  const { upload, isPending, error, reset } = useSkillMutations();
  const [scope, setScope] = useState<SkillScope>("personal");
  const [file, setFile] = useState<File | null>(null);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const tooLarge = file !== null && file.size > MAX_ZIP_BYTES;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) return;
    setUploaded(null);
    let skill: SkillView;
    try {
      skill = await upload({ scope, file });
    } catch {
      return; // shown from `error`
    }
    if (input.current) input.current.value = "";
    setFile(null);
    setUploaded(skill.name);
    onUploaded?.(skill);
  }

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Upload a skill</CardTitle>
        <CardDescription>
          A zip with a SKILL.md, alone or in one folder, and the files it uses.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
          <div className="grid min-w-64 flex-1 gap-2">
            <Label htmlFor={`${id}-file`}>Zip file</Label>
            <Input
              ref={input}
              id={`${id}-file`}
              type="file"
              accept=".zip,application/zip"
              disabled={isPending}
              onChange={(e) => {
                reset();
                setUploaded(null);
                setFile(e.target.files?.[0] ?? null);
              }}
            />
          </div>
          {canManageOrg && (
            <div className="grid gap-2">
              <Label htmlFor={`${id}-scope`}>Upload for</Label>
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
          <Button type="submit" disabled={!file || tooLarge || isPending}>
            Upload
          </Button>
        </form>
        {tooLarge ? (
          <p role="alert" className="text-sm text-destructive">
            The zip is larger than 6 MB.
          </p>
        ) : (
          error && (
            <p role="alert" className="text-sm text-destructive">
              {describeError(error)}
            </p>
          )
        )}
        <p role="status" className="min-h-5 text-sm">
          {isPending ? "Uploading…" : uploaded !== null && `Uploaded ${uploaded}.`}
        </p>
      </CardContent>
    </Card>
  );
}
