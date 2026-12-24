"use client";

// `plugboard-skill-list` (client.md §2): the organization's skills and the member's personal
// ones, each with its source, a switch to turn it off and on, and delete. Data comes only
// through `useSkills` and `useSkillMutations`.

import { describeError, type SkillView, useSkillMutations, useSkills } from "plugboard/react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export interface PlugboardSkillListProps {
  /**
   * Whether the member may change the organization's skills (`skill.org.manage`, an admin by
   * default). It only hides controls; the server decides.
   */
  canManageOrg?: boolean;
  /** The page of a skill, with the editor. Without it, names are not links. */
  skillHref?: (skill: SkillView) => string;
  className?: string;
}

function sourceOf({ source }: SkillView): string {
  if (source.type === "github") return `From GitHub: ${source.repo}`;
  return source.type === "upload" ? "Uploaded" : "Written here";
}

function SkillRow({
  skill,
  canManage,
  href,
  onDeleted,
}: {
  skill: SkillView;
  canManage: boolean;
  href: string | undefined;
  onDeleted(): void;
}) {
  const { update, delete: remove, isPending, error, reset } = useSkillMutations();
  const [confirming, setConfirming] = useState(false);
  // Stays set after a successful delete, until the reloaded list drops the row.
  const [deleting, setDeleting] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  // Keep focus on the row when the buttons swap, instead of losing it to the page.
  useEffect(() => {
    if (!moved.current) return;
    (confirming ? cancelButton : deleteButton).current?.focus();
  }, [confirming]);

  function confirm(next: boolean) {
    moved.current = true;
    setConfirming(next);
  }

  // The scope is part of the label because both scopes can have a skill of the same name.
  const label = `${skill.name} (${skill.scope === "org" ? "organization" : "personal"})`;
  return (
    <li className="grid gap-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 flex-1 gap-1">
          <div className="flex flex-wrap items-center gap-2">
            {href === undefined ? (
              <span className="font-medium">{skill.name}</span>
            ) : (
              <a href={href} className="font-medium underline">
                {skill.name}
              </a>
            )}
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
              {skill.scope === "org" ? "Organization" : "Personal"}
            </span>
            {!skill.enabled && (
              <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                Off
              </span>
            )}
          </div>
          <p className="line-clamp-2 text-sm text-muted-foreground">{skill.description}</p>
          <p className="text-xs text-muted-foreground">{sourceOf(skill)}</p>
        </div>
        {canManage &&
          (confirming ? (
            <div className="flex gap-2">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={deleting}
                aria-label={`Confirm delete ${label}`}
                onClick={() => {
                  setDeleting(true);
                  remove(skill.id).then(onDeleted, () => {
                    setDeleting(false);
                    confirm(false);
                  });
                }}
              >
                Delete
              </Button>
              <Button
                ref={cancelButton}
                type="button"
                variant="ghost"
                size="sm"
                disabled={deleting}
                aria-label={`Cancel deleting ${label}`}
                onClick={() => confirm(false)}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isPending}
                aria-label={`Turn ${skill.enabled ? "off" : "on"} ${label}`}
                onClick={() => {
                  update(skill.id, { enabled: !skill.enabled }).catch(() => {}); // shown below
                }}
              >
                Turn {skill.enabled ? "off" : "on"}
              </Button>
              <Button
                ref={deleteButton}
                type="button"
                variant="outline"
                size="sm"
                disabled={isPending}
                aria-label={`Delete ${label}`}
                onClick={() => {
                  reset();
                  confirm(true);
                }}
              >
                Delete
              </Button>
            </div>
          ))}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {describeError(error)}
        </p>
      )}
    </li>
  );
}

export function PlugboardSkillList({
  canManageOrg = false,
  skillHref,
  className,
}: PlugboardSkillListProps) {
  const skills = useSkills();
  const content = useRef<HTMLDivElement>(null);
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Skills</CardTitle>
        <CardDescription>
          Instructions that the agent loads when a task needs them. Your personal skills are used
          only in your own chats, and replace an organization skill of the same name there.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {skills.error && (
          <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
            Could not load the skills: {describeError(skills.error)}
            <Button type="button" variant="outline" size="sm" onClick={() => skills.refetch()}>
              Try again
            </Button>
          </div>
        )}
        <div ref={content} tabIndex={-1} className="outline-none">
          {skills.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading skills…</p>
          ) : skills.data?.length === 0 ? (
            <p className="text-sm text-muted-foreground">There are no skills yet.</p>
          ) : (
            <ul aria-label="Skills" className="divide-y">
              {skills.data?.map((skill) => (
                <SkillRow
                  key={skill.id}
                  skill={skill}
                  canManage={skill.scope === "personal" || canManageOrg}
                  href={skillHref?.(skill)}
                  // The row and its buttons go away, so keep focus in the list.
                  onDeleted={() => content.current?.focus()}
                />
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
