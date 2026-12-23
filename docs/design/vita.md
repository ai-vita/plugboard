# Hosted edition: Vita

Vita embeds Plugboard after its workspace v1 core ships, behind its per-organization flag. Connectors and skills are not in Vita's workspace v1 build plan, and integrating earlier would compete with v1 for people. Steps, done in the Vita repository:

1. Add the Drizzle MySQL tables to `@vita/database` through its migrations; call `caps.api.purge` when an organization or member is deleted.
2. Mount the handler. `getContext`: the user from the Auth.js session; the current organization by Vita's existing rule (cookie, else the first membership); role Admin → `admin`, Developer, Billing and Viewer → `member`.
3. Add `plugboardPlugin` to the engine's harness; a run's `tenantId` is the organization id.
4. Copy the registry components into settings, hidden behind the organization flag.
5. Configure `connectionModes: { personal: false }`.
6. Skills: when Vita builds team skills, implement `SkillFiles` on the team drive (team skills are `SKILL.md` files under `/Skills/` on the drive). Members' existing skill volumes stay frozen (Vita decision M4); nothing is migrated.
