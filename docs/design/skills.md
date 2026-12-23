# Skills

## 1. Format and validation

[Agent Skills](https://agentskills.io/specification): a directory with `SKILL.md` (YAML frontmatter plus Markdown) and optional `references/`, `assets/`, `scripts/`. Frontmatter rules, following the spec:

| Field | Rule |
|---|---|
| `name` | required, 1–64 characters, `^[a-z0-9]+(-[a-z0-9]+)*$` (lowercase letters, digits and single inner hyphens, as in the Agent Skills spec and `@tanstack/ai-skills`) |
| `description` | required, 1–1024 characters |
| `license` | optional string |
| `compatibility` | optional string, at most 500 characters |
| `metadata` | optional map of string to string |
| `allowed-tools` | optional string |

Unknown fields fail validation. `name` and `description` are copied to `pb_skill`.

`SKILL.md` must be UTF-8 text that starts with the `---` frontmatter block (a byte-order mark is allowed) closed by a `---` line. The block is at most 64 KB, checked before parsing. It is parsed as YAML 1.2 with the core schema (the `yaml` package), so `name: yes` stays a string, dates are not parsed and duplicate keys fail; a value of the wrong type (`name: 123`, a number in `metadata`) fails instead of being converted. Map keys (top level and `metadata`) must be plain, unique strings other than `__proto__`; Plugboard checks duplicates itself because the parser's own check is quadratic. Strings may not contain NUL, other control characters than tab, line feed and carriage return, or lone surrogates; `description` may not be blank. Validation errors are `validation` issues whose path names the input field and then the frontmatter key, for example `["files", 0, "content", "name"]`. `src/core/skill-package.ts` implements this and §6 for every source ([contracts.md](contracts.md) §5).

## 2. Scopes

- **Organization skills** are installed and managed by admins and available to every run in the organization. An admin can disable one (`enabled: false`).
- **Personal skills** are installed by a member and available only in that member's runs.
- A skill name is unique within its scope (`conflict` otherwise). When a personal skill and an organization skill share a name, the personal one wins in that member's runs.
- A member turning off an organization skill for themselves is later work ([later.md](later.md) §1).

## 3. Sources

- **GitHub:** input `{ repo: "owner/name", path?, ref? }`, where owner and name match `^[A-Za-z0-9_.-]{1,100}$`, or `{ url }` with `https://github.com/<owner>/<name>[/tree/<ref>[/<path>]]`. In the URL form the ref is the first segment after `tree/`, so refs that contain `/` need the `repo`/`ref`/`path` form.
  1. Resolve `ref` (default: the default branch) to a commit with one request: `GET ${github.apiUrl}/repos/<owner>/<name>/commits/<ref>` with `Accept: application/vnd.github.sha`, adding `config.github.token` when set.
  2. Download one tarball: `${github.codeloadUrl}/<owner>/<name>/tar.gz/<commit>`, through the checked fetch with purpose `download` ([security.md](security.md) §1). Do not call the contents API per file: anonymous calls are limited to 60 per hour per server.
  3. Stream-extract with the limits of §6, strip the top-level directory, keep only entries under `path`, and require `SKILL.md` at the root of `path`.
  4. Store `source = { type: "github", repo, path, ref, commit }`.
- **Search:** skills.sh is used for search only (`GET /skills/search?q=`); a result is installed through GitHub. The implementer must confirm skills.sh's public search endpoint and its response shape first; if there is none, drop search and say so in the PR.
- **Upload:** a zip (multipart field `file`), same limits; a single top-level directory is stripped.
- **Authored:** created and edited in the UI. `POST /skills` takes `{ scope, files: { path, content }[] }` with a `SKILL.md`. Its JSON body is capped at 1 MB ([security.md](security.md) §3), so larger authored skills grow with file `PUT`s.

Every install validates first and writes after, so a failed install leaves nothing behind. Installing a name that exists in the same scope fails with `conflict`; updating is a separate action.

## 4. Storage

Metadata lives in `pb_skill`. File contents go through a small interface so hosts can use their own storage:

```ts
interface SkillRef { id: string; orgId: string; ownerUserId: string | null; name: string }
interface SkillFiles {
  list(skill: SkillRef): Promise<{ path: string; size: number }[]>;
  read(skill: SkillRef, path: string): Promise<Uint8Array | null>;
  write(skill: SkillRef, path: string, content: Uint8Array): Promise<void>;
  delete(skill: SkillRef, path?: string): Promise<void>;   // no path = every file of the skill
}
```

The default implementation stores files in `pb_skill_file` through `store.skillFiles`; the example uses it. Vita will implement `SkillFiles` on its team drive ([vita.md](vita.md)).

Files belong to the skill's `id`. `name` is the skill's current name when the call is made: rewriting `SKILL.md` renames the skill, and later calls carry the new name, so an implementation must key files by `id` and may use `name` only as a label. Writes go through `SkillFiles` after the `pb_skill` row: a new skill's row is created first (so a name conflict writes nothing) and removed again with its files if a write fails; a file `PUT` or `DELETE` updates the row (`revision`, `size_bytes`, and for `SKILL.md` the name and description) and restores name, description, size and source if the file change then fails. Deleting a skill deletes the row, then `SkillFiles.delete(ref)`. Deleting a file that does not exist is `not_found`. `Store.skills.update` has no compare-and-swap yet, so two edits of one skill at the same moment can both pass the size checks and write the same next `revision`; #56 adds an expected-revision check.

## 5. Updates

For a GitHub skill, `GET /skills/:id/update` resolves the stored `ref` to its current commit and answers `{ current, latest, updateAvailable }`. `POST /skills/:id/update` installs that commit in place: files are replaced, `revision` increments, `source.commit` changes. Editing files of a GitHub skill turns it into `source: { type: "authored" }`.

## 6. Limits and archive safety

- At most 5 MB per skill (sum of uncompressed sizes), 1 MB per file, 500 files. Exceeding any → `too_large`. Limits are enforced while extracting, not after.
- Paths: relative, `/` separators, at most 512 characters, no `..`, `.` or empty segment (so no leading or trailing `/` and no `//`), no backslash, no NUL or control characters (C0, DEL, C1), no lone surrogates, no segment that ends with a space (MySQL's `PAD SPACE` collation would treat `SKILL.md ` as `SKILL.md`). A path cannot also be a directory of another path of the same skill (`a` beside `a/b.md`), because archives and drives cannot hold both.
- Archive entries that are symlinks, hard links or devices are rejected, in both tar and zip.

## 7. Runtime

`skillSource(caps, { orgId, userId })` builds an `@tanstack/ai-skills` `SkillSource` (`list`, `load`, `listResources`, `readResource`): enabled organization skills plus the user's enabled personal skills, merged with `aggregate` and `dedupe` (personal source first, so a personal skill overrides an organization skill of the same name). `list` reads `pb_skill` only; `load` and resources read file contents through `SkillFiles` when the model loads a skill. Scripts are not offered in v1. The harness plugin builds it per turn ([runtime.md](runtime.md) §2).
