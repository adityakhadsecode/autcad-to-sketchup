import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          CAD_PROCESSOR_SECRET: "a-secret-that-is-long-enough-for-tests",
          CAD_PROCESSOR_URL: "http://processor.test",
          MAX_UPLOAD_BYTES: "1048576",
          TEST_MIGRATIONS: await readD1Migrations(
            fileURLToPath(new URL("./migrations", import.meta.url)),
          ),
        },
      },
    })),
  ],
  test: { setupFiles: ["./test/setup.ts"] },
});
