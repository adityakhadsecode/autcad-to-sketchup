/** Prepares local development: creates .dev.vars and applies D1 migrations to the local database. */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

if (!existsSync(`${root}.dev.vars`)) {
  copyFileSync(`${root}.dev.vars.example`, `${root}.dev.vars`);
  console.log("Created apps/worker/.dev.vars");
}

const args = ["d1", "migrations", "apply", "DB", "--local", ...process.argv.slice(2)];
const result = spawnSync("wrangler", args, {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, CI: "1" }, // answers the confirmation prompt
});
process.exit(result.status ?? 1);
