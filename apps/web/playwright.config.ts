import { defineConfig, devices } from "@playwright/test";

/**
 * Runs what is deployed: the Worker with its local database and queue, the exported web app, and the CAD engine in
 * the browser of the test. Only the AI is a stand-in, see e2e/ai-server.mjs. It uses its own ports, database and
 * secret, so a running `pnpm dev` is not affected.
 *
 * With CONTAINER=1 it runs the other setup, where the Worker starts the CAD processor in a container. This needs
 * Docker.
 */
const CONTAINER = process.env.CONTAINER === "1";
const PORTS = { ai: 8002, app: 8788 };
const CONFIG = CONTAINER ? "wrangler.container.jsonc" : "wrangler.jsonc";
const STATE = CONTAINER ? ".wrangler/e2e-container" : ".wrangler/e2e";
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
    baseURL: url(PORTS.app),
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 860 },
    actionTimeout: 10_000,
  },
  webServer: [
    { name: "ai", command: `node e2e/ai-server.mjs ${PORTS.ai}`, url: url(PORTS.ai) },
    {
      name: "app",
      command: [
        "pnpm --filter @planform/web build",
        `npx wrangler d1 migrations apply DB --local --config ${CONFIG} --persist-to ${STATE}`,
        [
          `npx wrangler dev --config ${CONFIG} --port ${PORTS.app} --inspector-port 0 --persist-to ${STATE}`,
          // Not what .dev.vars says.
          "--var CAD_PROCESSOR_URL:",
          "--var CAD_PROCESSOR_SECRET:end-to-end-test-secret-not-for-production",
          "--var ENVIRONMENT:development",
          `--var AI_BASE_URL:${url(PORTS.ai)}`,
          "--var AI_API_KEY:stand-in-key",
        ].join(" "),
      ].join(" && "),
      cwd: "../worker",
      env: { CI: "1" },
      url: `${url(PORTS.app)}/api/health`,
      timeout: 240_000,
    },
  ],
});
