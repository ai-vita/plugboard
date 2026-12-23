import { createMemoryStore } from "../memory-store.ts";
import { runSkillsModuleTests } from "./skills-tests.ts";

runSkillsModuleTests(async () => createMemoryStore());
