# Decisions

| # | Decision | Date |
|---|---|---|
| D1 | Name Plugboard, repository `ai-vita/plugboard`, MIT, npm package `plugboard` | 2026-12-23 |
| D2 | v1 supports API-key-header remote MCP servers | 2026-12-23 |
| D3 | General OAuth improvements to `@tanstack/ai-mcp` (CIMD, `state` check, issuer-bound pre-registered clients, race-safe invalidation) are contributed upstream. Plugboard does not depend on a fork: it passes ai-mcp 1.5.0 a ready transport with its own `authProvider` and `fetch`, and names, filters and marks the listed tools itself ([runtime.md](runtime.md) §2) | 2026-12-23 |
| D4 | Milestones 1–4 are built in parallel now; Vita integrates after its workspace v1 core ships | 2026-12-23 |
| D5 | The hosted edition is Vita; a developer cloud service is not planned | 2026-12-23 |
| D6 | Shared and personal connections both exist; Vita enables shared only. Skill file storage is pluggable | 2026-12-23 |
| D7 | The gateway is in v1 with personal access tokens; its OAuth authorization server comes later | 2026-12-23 |
| D8 | Remote Streamable HTTP MCP only; no stdio, OpenAPI or prebuilt actions | 2026-12-23 |
| D9 | The design lives in this repository as the single source of truth | 2026-12-23 |
| D10 | Tool cache on the connector, so tools of unconnected personal connections can be listed ([connections.md](connections.md) §2) | 2026-12-23 |
| D11 | `onToolCall` receives tool arguments; the host decides what to store ([runtime.md](runtime.md) §4) | 2026-12-23 |
| D12 | Hooks have no data-fetching dependency ([client.md](client.md) §1) | 2026-12-23 |
| D13 | The design is split into topic files under `docs/design/`, read progressively from README.md | 2026-12-23 |
| D14 | Skill names follow the Agent Skills spec (lowercase), not Vita's looser rule ([skills.md](skills.md) §1) | 2026-12-23 |
| D15 | Through the gateway, Ask tools are listed with `destructiveHint` by default and the client confirms; admins can hide them ([gateway.md](gateway.md) §4) | 2026-12-23 |
| D16 | Scoped packages use `@ai-vita/plugboard-*`; the `@plugboard` npm scope is owned by another publisher. The main package stays the unscoped `plugboard` | 2026-12-23 |
| D17 | Packages are published only by a GitHub Actions workflow with an npm token in a repository secret ([repository.md](repository.md)) | 2026-12-23 |
| D18 | CI stages releases with a stage-only npm token and a maintainer approves each version with 2FA; trusted publishing may replace the token after the first release | 2026-12-23 |
| D19 | Releases use npm trusted publishing from the Release workflow; the stage-only NPM_TOKEN is retired (supersedes the token part of D17 and D18) | 2026-12-23 |
| D20 | The checked fetch has a fourth purpose, `download`, for archives the caller streams and limits itself; MCP response bodies are streams outside the total timeout ([security.md](security.md) §1) | 2026-12-23 |
| D21 | `SKILL.md` frontmatter is parsed as YAML 1.2 (core schema) with the `yaml` package, strictly typed; skill files are keyed by skill id, and a path cannot also be a directory ([skills.md](skills.md) §1, §4, §6) | 2026-12-23 |
| D22 | Registry items build on the host's shadcn primitives through `registryDependencies` and are tested against the example app's copies of them ([client.md](client.md) §2, [testing.md](testing.md) §1) | 2026-12-23 |
| D23 | Skill search uses skills.sh's keyless `/api/search`, as its CLI does, because the documented API needs a Vercel token; results name a skill, not a folder, so an install can look the folder up by name ([skills.md](skills.md) §3) | 2026-12-24 |
| D24 | Skill archives are read with `modern-tar` and `yauzl`, in memory, under bounds on the archive as well as the skill; the host's GitHub token is never sent with a download ([skills.md](skills.md) §3, §6) | 2026-12-24 |
| D25 | The harness plugin offers its tools through `discoverTools`, so a connector tool that clashes with a host tool is left out instead of failing the turn, and a turn waits at most 15 seconds for one connector ([runtime.md](runtime.md) §2) | 2026-12-24 |
| D26 | The harness plugin also offers `read_skill_resource`, for the files of a skill outside `scripts/`, as text of at most 100,000 characters; a catalog over ai-skills' limit is shortened instead of failing the turn, and is not published to the session ([skills.md](skills.md) §7, [runtime.md](runtime.md) §2) | 2026-12-24 |
| D27 | The example keeps unchanged copies of the registry items it uses, checked by a test, instead of importing them from the registry folder, whose imports would resolve to another copy of `plugboard/react` ([example.md](example.md)) | 2026-12-24 |
| D28 | The API-key and OAuth client forms are part of the connect button, not of the connector detail, and the detail item installs the button's file with itself: an item cannot name another item of this registry without a fixed URL for it ([client.md](client.md) §2) | 2026-12-24 |
| D29 | One content change of a skill at a time: `pb_skill.revision` is odd when settled and even while a change is made, taken with a compare-and-swap and held for at most two minutes without a sign of life. A plain compare-and-swap would let a second change plan on files that the first has not written yet, and a lock column would need a migration to say the same ([skills.md](skills.md) §4) | 2026-12-24 |
| D30 | User documentation is Markdown in the repository (`README.md`, `docs/guides/`), without a documentation site; CI follows the quickstart in a new Next.js app and builds the code of the guides ([testing.md](testing.md) §5). The UI registry is installed from GitHub, without a server of its own ([client.md](client.md) §2) | 2026-12-25 |
| D31 | Plugboard accepts one minor version of the TanStack harness at a time, now 0.10: each release of ai-mcp and ai-skills accepts only one, so a wider range would promise combinations that CI does not test ([repository.md](repository.md)) | 2026-12-25 |
| D32 | Versions and the changelog come from Changesets, in an ordinary pull request, and the Release workflow stays a manual run that publishes what `main` holds, then tags it. The Changesets GitHub action is not used: a pull request opened with the workflow's own token gets no checks, and publishing would share a job with dependency code ([repository.md](repository.md#releases)) | 2026-12-25 |
