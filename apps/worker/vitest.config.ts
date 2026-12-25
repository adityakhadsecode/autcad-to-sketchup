import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

/** The Worker as one of its two configurations sets it up. */
const setup = (name: string, config: string, include: string, bindings: Record<string, string>) => ({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: config },
      miniflare: {
        bindings: {
          ...bindings,
          MAX_UPLOAD_BYTES: "1048576",
          TEST_MIGRATIONS: await readD1Migrations(
            fileURLToPath(new URL("./migrations", import.meta.url)),
          ),
        },
      },
    })),
  ],
  test: { name, include: [include], setupFiles: ["./test/setup.ts"] },
});

export default defineConfig({
  test: {
    projects: [
      setup("container", "./wrangler.container.jsonc", "test/*.test.ts", {
        CAD_PROCESSOR_SECRET: "a-secret-that-is-long-enough-for-tests",
        CAD_PROCESSOR_URL: "http://processor.test",
      }),
      setup("free", "./wrangler.jsonc", "test/free/*.test.ts", {
        // Not what .dev.vars says.
        CAD_PROCESSOR_URL: "",
      }),
    ],
  },
});
