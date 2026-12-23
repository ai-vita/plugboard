// The default SkillFiles (skills.md §4): files in `pb_skill_file` through `store.skillFiles`.
// Written in full by the contracts issue; hosts may pass their own `config.skillFiles`.

import type { Store } from "./store.ts";
import type { SkillFiles } from "./types.ts";

export function dbSkillFiles(store: Store): SkillFiles {
  return {
    list: (skill) => store.skillFiles.list(skill.id),
    read: (skill, path) => store.skillFiles.read(skill.id, path),
    write: (skill, path, content) => store.skillFiles.write(skill.id, path, content),
    delete: (skill, path) => store.skillFiles.delete(skill.id, path),
  };
}
