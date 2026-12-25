import { defineConfig, devices } from "@playwright/test";

import { githubFixturePort, registryFixturePort } from "./e2e/ports";

const port = 3100;
const baseURL = `http://localhost:${port}`;

// E2E runs against a production build (testing.md §3) with the scripted model, so it needs no
// model key and no other service.
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  use: { baseURL, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `pnpm build && pnpm start --port ${port}`,
    url: `${baseURL}/sign-in`,
    timeout: 300_000,
    reuseExistingServer: !process.env.CI,
    env: {
      PLUGBOARD_E2E: "1",
      PLUGBOARD_FAKE_MODEL: "1",
      PLUGBOARD_DATA_DIR: ".data/e2e",
      // skills.spec.ts and connectors.spec.ts start the fixtures on these ports.
      PLUGBOARD_E2E_GITHUB_URL: `http://127.0.0.1:${githubFixturePort}`,
      PLUGBOARD_E2E_REGISTRY_URL: `http://127.0.0.1:${registryFixturePort}`,
      BETTER_AUTH_URL: baseURL,
      // Test-only secrets; a real deployment sets its own.
      BETTER_AUTH_SECRET: "plugboard-e2e-secret-not-for-production-use",
      PLUGBOARD_SECRET: "plugboard-e2e-credentials-secret-not-for-production-use",
    },
  },
});
