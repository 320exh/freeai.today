import { defineConfig, devices } from "@playwright/test";
import { LOCAL_PREVIEW_PASSCODE } from "./e2e/test-credentials";

const baseURL = "http://127.0.0.1:3000";
const databasePath = process.env.FREEAI_DB_PATH;

if (!databasePath || !databasePath.split(/[\\/]/).at(-1)?.startsWith("freeai-e2e-")) {
  throw new Error(
    "Set FREEAI_DB_PATH to a disposable freeai-e2e-*.sqlite file before running browser tests.",
  );
}

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 2,
  reporter: "list",
  outputDir: "./test-results",
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npm run start -- --hostname 127.0.0.1 --port 3000",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      FREEAI_DB_PATH: databasePath,
      // A configured passcode must not gate public routes now that preview
      // mode has been archived.
      PREVIEW_PASSCODE: LOCAL_PREVIEW_PASSCODE,
    },
  },
});
