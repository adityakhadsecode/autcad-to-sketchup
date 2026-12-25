/** Prepares local development: settings in .dev.vars, and D1 migrations for the local database. */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));

const example = readFileSync(`${root}.dev.vars.example`, "utf8");
if (!existsSync(`${root}.dev.vars`)) {
  writeFileSync(`${root}.dev.vars`, example);
  console.log("Created apps/worker/.dev.vars");
} else {
  // Settings that were added to the example since the file was created. Existing ones stay as they are.
  const own = parseEnv(readFileSync(`${root}.dev.vars`, "utf8"));
  const missing = Object.entries(parseEnv(example)).filter(([name]) => !(name in own));
  if (missing.length) {
    appendFileSync(`${root}.dev.vars`, `\n${missing.map(([name, value]) => `${name}=${value}`).join("\n")}\n`);
    console.log(`Added to apps/worker/.dev.vars: ${missing.map(([name]) => name).join(", ")}`);
  }
}

// Wrangler wants the folder of the exported web app to exist. Development does not use it.
mkdirSync(`${root}../web/out`, { recursive: true });

const args = ["d1", "migrations", "apply", "DB", "--local", ...process.argv.slice(2)];
const result = spawnSync("wrangler", args, {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, CI: "1" }, // answers the confirmation prompt
});
process.exit(result.status ?? 1);
