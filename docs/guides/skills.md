# Skills

A skill is a folder with a `SKILL.md`, in the [Agent Skills](https://agentskills.io/specification) format: a name, a description that tells a model when to use it, and instructions. It can have more files that the model reads when it needs them.

- **Organization skills** are managed by admins and used in every run of the organization.
- **Personal skills** belong to one member and are used only in that member's runs. A personal skill replaces an organization skill of the same name.

## Install or write one

| Source | Details |
|---|---|
| GitHub | `owner/name` with an optional folder and ref, or a `https://github.com/…/tree/…` address. In an address, a branch whose name has a `/` is misread, so use the separate fields for it. Public repositories only. |
| Search | Finds skills on [skills.sh](https://skills.sh) and installs them from GitHub. |
| Upload | A zip with the `SKILL.md` at the top or in one folder. |
| Editor | Write the `SKILL.md` and other files in the app. |

A skill is checked before anything is stored: the frontmatter must follow the format, and it may have at most 500 files, 1 MB in one file and 5 MB in all. Links and unsafe paths in an archive are refused.

Skills come from other people, and a model follows what they say. Read one before you install it for an organization.

**Settings:**

- `github: { token }` raises GitHub's limit of 60 requests an hour for a server without a token. The token is used only to look up commits, never to download, so it does not open private repositories.
- `skillSearch: { enabled: false }` turns the search off. It sends what users type to skills.sh, through an endpoint that skills.sh does not document and may change.

## Updates

For a skill from GitHub, the editor can check whether its branch or tag has moved, and then replace the files with the new version. Nothing updates by itself. Editing a file cuts the link to GitHub: the skill becomes one that you wrote, without update checks.

## In a run

The [agent plugin](agent.md) shows the model the name and description of each enabled skill, and gives it two tools: `load_skill`, and `read_skill_resource` for the other files. Files under `scripts/` are stored but not offered to the model, and nothing runs them. The model gets at most 100,000 characters of a file.

The names and descriptions share a budget of 4,000 tokens. Beyond it, descriptions are shortened, and then the last skills are left out of the list; a skill that is left out still loads when the user names it.

Skills are not offered through the MCP gateway.

## Store the files elsewhere

File contents are in your database by default. To keep them in your own storage, pass `skillFiles` with four functions, `list`, `read`, `write` and `delete`. Key the files by `skill.id`, because `skill.name` can change. The interface and its rules are in [design/skills.md](../design/skills.md) §4.

## Known limits

- One change of a skill's files at a time. A second one that arrives during it is refused with `conflict`, and the hooks try again for a moment. If the server stops in the middle of a change, that skill's files cannot be changed for up to two minutes; it still works in runs.
- CI tests the search and the installation against test servers. The real skills.sh and GitHub are not checked by hand yet ([manual verification](../manual-verification.md)).

More: [design/skills.md](../design/skills.md).
