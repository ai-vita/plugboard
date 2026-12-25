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

- **GitHub:** input `{ repo: "owner/name", path?, ref? }`, where owner and name match `^[A-Za-z0-9_.-]{1,100}$` and are not `.` or `..`; `{ repo, skill, ref? }`, where `skill` is the name of a skill in the repository, as search returns it; or `{ url }` with `https://github.com/<owner>/<name>[/tree/<ref>[/<path>]]` (a `.git` suffix, query and fragment are ignored). In the URL form the ref is the first segment after `tree/`, so refs that contain `/` need the `repo`/`ref`/`path` form. `path` follows the rules of §6. A ref has at most 255 characters and none that git forbids in a ref name (white space, `~^:?*[\`, `..`).
  1. Resolve `ref` (default: `HEAD`, the default branch, which is also what is stored, so updates follow it) to a commit with one request: `GET ${github.apiUrl}/repos/<owner>/<name>/commits/<ref>` with `Accept: application/vnd.github.sha`, adding `config.github.token` when set. The token is only for this request: sent with the download, it would let any member install files of the host's private repositories. A repository or ref that is missing, or that only the token can see, is `not_found` with the same message, which names no commit (an update check of a skill whose repository became private still answers its latest commit, never its files); any other failure is `upstream_error`.
  2. Download one tarball: `${github.codeloadUrl}/<owner>/<name>/tar.gz/<commit>`, through the checked fetch with purpose `download` ([security.md](security.md) §1). Do not call the contents API per file: anonymous calls are limited to 60 per hour per server.
  3. Stream-extract with the limits of §6, strip the top-level directory, keep only entries under `path`, and require `SKILL.md` at the root of `path`. With `skill` instead of `path`, a first pass over the same tarball URL finds the folder: the one whose `SKILL.md` has that `name` (compared as a slug, because skills.sh lists slugs), else the one with that folder name; the shallowest wins, then the first in path order. It is a second download, not an API call, and keeps the extraction to one folder in memory.
  4. Store `source = { type: "github", repo, path, ref, commit }`, with the folder that was found as `path`.
- **Search:** skills.sh is used for search only (`GET /skills/search?q=`); a result is installed through GitHub. The request is `GET ${skillSearch.url}/api/search?q=&limit=30`, the endpoint the official `skills` CLI calls without a key (read in the source of its version 1.12.2, 2026-12-24; the live answer is checked by hand, #34); skills.sh's documented `/api/v1` needs a Vercel OIDC token, which a self-hosted app does not have. The answer is `{ skills: { id, skillId?, name, source, installs }[] }` and more fields. A result becomes `{ name, repo, skill, installs? }`, where `skill` is `skillId`, or the last segment of `id`; it has no description or folder, so installing it uses `{ repo, skill }`. Entries whose `source` is not `owner/name` are left out. The endpoint is not documented and may change: a failure is `upstream_error` and touches nothing but search, and `skillSearch: { enabled: false }` turns search off (`not_found`). Queries go to a third party; one shorter than two characters answers an empty list without a request.
- **Upload:** a zip (multipart field `file`), same limits; a single top-level directory is stripped. Entries that Finder and Explorer add (`__MACOSX/`, `.DS_Store`, `Thumbs.db`) are ignored.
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

Files belong to the skill's `id`. `name` is the skill's current name when the call is made: rewriting `SKILL.md` renames the skill, and later calls carry the new name, so an implementation must key files by `id` and may use `name` only as a label. Plugboard deletes a missing file only while undoing a failed change, where it ignores the error, so `delete` may refuse one. Writes go through `SkillFiles` after the `pb_skill` row: a new skill's row is created first (so a name conflict writes nothing) and removed again with its files if a write fails; a file `PUT` or `DELETE` updates the row (`size_bytes`, and for `SKILL.md` the name and description) and puts the row and the file back if a later step fails. Deleting a skill deletes the row, then `SkillFiles.delete(ref)`; a change that was going on finds the row gone and deletes what it wrote since. Deleting a file that does not exist is `not_found`.

**One change at a time.** No transaction can cover the row and a host's `SkillFiles`, so `revision` guards a skill's content. It is odd when the skill is settled and even while a change is made:

1. A change loads the row, refuses an even revision (`conflict`, "being changed"), reads the files and checks the limits.
2. It takes the skill: `skills.update` with `expectedRevision` moves the row from the revision it loaded to the next even one, together with the new name, description and size, and `authored` for an edited GitHub skill (§5). If the content changed since step 1, this is `conflict` and nothing was written.
3. It changes the files, and settles the skill under the next odd revision. A failed change puts the files and the row back first, as far as the storage lets it, and settles too.

So a file `PUT`, a file `DELETE`, an update from GitHub and the writing of a new skill (revision 0, then 1, or a later odd one when it took long) do not overlap, the limits of §6 hold for parallel requests, and a refused caller tries again. Turning a skill on or off and deleting it need no hold. A reader may cache by `revision`, because a change always ends under a new one.

**Holds.** A change whose process died leaves an even revision. A hold therefore ends two minutes after the row's `updated_at`; then the next change takes over. A long change renews its hold between files, by moving to the next even revision, so that nobody who found the hold expired just before can still take the skill. Turning a skill on or off also sets `updated_at`, so it restarts the two minutes. What this leaves:

- The change that takes over counts sizes from the files, but a name that the dead change set stays until `SKILL.md` is written again or an update completes. The same holds when the answer to step 2 is lost.
- A single file operation of more than about 90 seconds can cost a change its hold. The change then ends as `conflict` and undoes nothing, a new skill included. If that operation still happens after another change took over, it replaces what that one wrote; only `SkillFiles` itself could prevent this.
- If a file cannot be put back, or another skill took the old name while a rename is undone, the row and the files disagree until the file is written again.
- When only the answer to the last step of a creation is lost, the caller gets the error and the skill stays.
- When the store fails while a hold is renewed, or while a failed change starts to undo, the change can no longer tell whether the skill is its own and undoes nothing. The files are then half changed, or a new skill incomplete, until someone writes them again or deletes the skill. This takes a change of more than 30 seconds, or two failures in a row.

`src/core/skill-change.ts` implements this.

## 5. Updates

For a GitHub skill, `GET /skills/:id/update` resolves the stored `ref` to its current commit and answers `{ current, latest, updateAvailable }`. `POST /skills/:id/update` installs that commit in place: files are replaced, `revision` moves on, `source.commit` changes, and the new `SKILL.md` sets the name and description (a name that is taken is `conflict`). When the skill already has that commit, nothing changes. The new files are checked before anything is written; then the update takes the skill (§4) with its new name and description, files that are gone are deleted, files that differ are written, and `source.commit` changes last, so an update that is cut off is still offered and the next one completes it (unless the ref has moved back to the old commit; the next new commit repairs it then). If a step fails, the old files and the row are put back (§4). An edit made while the archive downloads makes the update fail with `conflict`; one made while the files are written is itself refused. A skill that is not from GitHub answers `validation`. Editing files of a GitHub skill turns it into `source: { type: "authored" }`.

## 6. Limits and archive safety

- At most 5 MB per skill (sum of uncompressed sizes), 1 MB per file, 500 files. Exceeding any → `too_large`. Limits are enforced while extracting, not after.
- The archive has bounds of its own (`too_large`): a GitHub tarball, which holds the whole repository, at most 100 MB compressed, 512 MB uncompressed and 100,000 entries; a zip at most 6 MB. A tarball is read as a stream and never held in memory whole.
- Paths: relative, `/` separators, at most 512 characters, no `..`, `.` or empty segment (so no leading or trailing `/` and no `//`), no backslash, no NUL or control characters (C0, DEL, C1), no lone surrogates, no segment that ends with a space (MySQL's `PAD SPACE` collation would treat `SKILL.md ` as `SKILL.md`). A path cannot also be a directory of another path of the same skill (`a` beside `a/b.md`), because archives and drives cannot hold both.
- Archive entries that are symlinks, hard links or devices are rejected, in both tar and zip. In a GitHub tarball this holds for entries under `path` and on the way to it: a link elsewhere in the repository is never read, and rejecting it would refuse many good repositories. An absolute path, a `..` segment or an entry outside the single top directory fails the archive wherever it is, because GitHub never writes one. A zip fails for any unsafe entry, for an encrypted one, for a wrong size or checksum, and for entries that share so much data that together they are larger than the archive. A name without the UTF-8 flag that is valid UTF-8 is read as UTF-8, as macOS writes them.

## 7. Runtime

`skillSource(caps, { orgId, userId, logger? })`, exported by `plugboard/tanstack-ai`, builds an `@tanstack/ai-skills` `SkillSource` (`list`, `load`, `listResources`, `readResource`): enabled organization skills plus the user's enabled personal skills, where a personal skill overrides an organization skill of the same name. It is one source and not two joined with `aggregate` and `dedupe`, because those list every scope again for each call, while one `Store.skills.list` returns both. Without a user there are only organization skills, and a personal skill that is turned off overrides nothing. `list` reads `pb_skill` only; `load` and resources read file contents through `SkillFiles` when the model asks for them. Nothing is kept between calls: each finds the skill by name again, so a skill disabled since the last `list` no longer loads, and an edit shows at once.

Resources are every file except `SKILL.md` and `scripts/`, not only `references/` and `assets/`, because many published skills keep files beside `SKILL.md`. Scripts are not offered in v1. The model gets text of at most 100,000 characters per file, `SKILL.md` included; a longer one is cut and says so, because the conversation keeps what the model read, and one file of 1 MB would make every later turn of it fail. A file that is not UTF-8, or has a NUL, is an error, because ai-skills would give it to the model as base64. Descriptions are listed on one line. `compatibility` and the other optional frontmatter are not in `pb_skill`, so the model does not see them.

A personal skill that a member's turn loads becomes part of that conversation: in a session that several members share, the others can read it.

A store or `SkillFiles` failure is a `ServerFault`: its message, which the model reads, is a general one, and the cause goes to `logger` (default `console`).

The harness plugin builds the source per turn ([runtime.md](runtime.md) §2).
