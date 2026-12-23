import { defineConfig, devices } from "@playwright/test";

/**
 * Runs all three services for real: CAD processor, Worker (local D1, R2 and queue) and a production build
 * of the web app. They use their own ports, database and secret, so a running `pnpm dev` is not affected.
 */
const PORTS = { cad: 8001, api: 8788, web: 3100 };
const SECRET = "end-to-end-test-secret-not-for-production";
const url = (port: number) => `http://localhost:${port}`;

export default defineConfig({
  testDir: "e2e",
  timeout: 45_000,
  // Every test starts its own guest session, so they cannot see each other's projects.
  fullyParallel: true,
  workers: 3,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: {
    baseURL: url(PORTS.web),
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 860 },
    actionTimeout: 10_000,
  },
  webServer: [
    {
      name: "cad",
      command: `uv run uvicorn app.main:app --port ${PORTS.cad}`,
      cwd: "../../services/cad-processor",
      env: { CAD_PROCESSOR_SECRET: SECRET },
      url: `${url(PORTS.cad)}/healthz`,
    },
    {
      name: "api",
      command: [
        "npx wrangler d1 migrations apply DB --local --persist-to .wrangler/e2e",
        [
          `npx wrangler dev --port ${PORTS.api} --inspector-port 0 --persist-to .wrangler/e2e`,
          `--var CAD_PROCESSOR_URL:${url(PORTS.cad)}`,
          `--var CAD_PROCESSOR_SECRET:${SECRET}`,
          `--var APP_ORIGINS:${url(PORTS.web)}`,
        ].join(" "),
      ].join(" && "),
      cwd: "../worker",
      env: { CI: "1" },
      url: `${url(PORTS.api)}/api/health`,
    },
    {
      name: "web",
      command: `pnpm build && npx next start --port ${PORTS.web}`,
      env: { API_ORIGIN: url(PORTS.api) },
      url: url(PORTS.web),
      timeout: 180_000,
    },
  ],
});
