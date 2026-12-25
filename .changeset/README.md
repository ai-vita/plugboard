# Changesets

One file here per change that users of the `plugboard` package will notice. [Changesets](https://changesets.dev) turns them into the next version number and its entry in `packages/plugboard/CHANGELOG.md`.

Add one in the pull request that makes the change, with `pnpm changeset` or by hand as `.changeset/<any-name>.md`:

```md
---
"plugboard": minor
---

Say what changed for someone who uses the package, and what they have to do, if anything.
```

The name is always `"plugboard"`, also for a registry item.

- `patch`: a fix, with nothing to do for the user.
- `minor`: a new feature. Before 1.0 also a breaking change; start its text with **Breaking:**.
- `major`: only the owner decides on 1.0.

A change to tests, CI, the example app or the design needs none. A change to a registry item does: hosts copy the items from a release's tag.

How a release is made: [repository.md](../docs/design/repository.md#releases).
