/**
 * Puts the CAD engine together for the browser: Python as WebAssembly (Pyodide), the packages, and our own code
 * from services/cad-processor. See D29 in docs/architecture.md.
 *
 * Everything ends up in public/engine/<hash of the content>, so that browsers can keep it. Downloads are checked
 * against the hashes of the lock files and kept in node_modules/.cache.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("..", import.meta.url));
const service = join(web, "../../services/cad-processor");
const target = join(web, "public/engine");
const cache = join(web, "node_modules/.cache/engine");
const pyodide = dirname(createRequire(import.meta.url).resolve("pyodide/package.json"));

/** What the engine imports, and what that needs. FastAPI and the like only serve the HTTP service. */
const FROM_PYODIDE = [
  "annotated-types",
  "fonttools",
  "numpy",
  "pydantic",
  "pydantic-core",
  "pyparsing",
  "shapely",
  "typing-extensions",
  "typing-inspection",
];
const FROM_PYPI = ["ezdxf", "trimesh"];
const RUNTIME = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"];
/** Our own modules that only the HTTP service needs. */
const NOT_NEEDED = ["main.py", "runner.py", "security.py", "config.py"];

const sha256 = (content: Uint8Array | string) => createHash("sha256").update(content).digest("hex");

interface PyodideLock {
  packages: Record<string, { version: string; file_name: string; sha256: string }>;
}
const pyodideVersion = (JSON.parse(readFileSync(join(pyodide, "package.json"), "utf8")) as { version: string }).version;
const pyodideLock = JSON.parse(readFileSync(join(pyodide, "pyodide-lock.json"), "utf8")) as PyodideLock;

/** The entry of a package in uv.lock. */
function locked(name: string): { version: string; text: string } {
  const lock = readFileSync(join(service, "uv.lock"), "utf8");
  const text = lock.split("[[package]]").find((entry) => entry.includes(`\nname = "${name}"\n`));
  const version = text && /\nversion = "([^"]+)"/.exec(text)?.[1];
  if (!version) throw new Error(`${name} is not in uv.lock`);
  return { version, text };
}

async function download(url: string, name: string, hash: string): Promise<Uint8Array> {
  const kept = join(cache, name);
  if (existsSync(kept)) {
    const content = readFileSync(kept);
    if (sha256(content) === hash) return content;
  }
  const response = await fetch(url).catch((cause) => {
    throw new Error(`${url} could not be reached. Behind a proxy, set NODE_USE_ENV_PROXY=1.`, { cause });
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const content = new Uint8Array(await response.arrayBuffer());
  if (sha256(content) !== hash) throw new Error(`${name} does not have the expected content`);
  mkdirSync(cache, { recursive: true });
  writeFileSync(kept, content);
  return content;
}

const fromPyodide = FROM_PYODIDE.map(async (name) => {
  const entry = pyodideLock.packages[name];
  if (!entry) throw new Error(`Pyodide ${pyodideVersion} has no ${name}`);
  // Tests run with uv.lock, so they only say something about the browser if the versions are the same.
  const { version } = locked(name);
  if (version !== entry.version) {
    throw new Error(
      `${name} is ${version} in uv.lock and ${entry.version} in Pyodide. ` +
        "Change constraint-dependencies in services/cad-processor/pyproject.toml and run `uv lock`.",
    );
  }
  const url = `https://cdn.jsdelivr.net/pyodide/v${pyodideVersion}/full/${entry.file_name}`;
  return [entry.file_name, await download(url, entry.file_name, entry.sha256)] as const;
});

const fromPypi = FROM_PYPI.map(async (name) => {
  const wheel = /url = "([^"]+-py3-none-any\.whl)", hash = "sha256:([0-9a-f]{64})"/.exec(locked(name).text);
  if (!wheel) throw new Error(`uv.lock has no wheel of ${name} for every platform`);
  const [, url = "", hash = ""] = wheel;
  const file = url.slice(url.lastIndexOf("/") + 1);
  return [file, await download(url, file, hash)] as const;
});

function ownCode(folder = join(service, "app")): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of readdirSync(folder, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(service, path);
    if (entry.isFile() && name.endsWith(".py") && !NOT_NEEDED.includes(relative(folder, path))) {
      files[name] = readFileSync(path, "utf8");
    }
  }
  return files;
}

const text = (content: string) => new TextEncoder().encode(content);
const pypi = await Promise.all(fromPypi);
const files = new Map<string, Uint8Array>([
  ...RUNTIME.map((name) => [name, new Uint8Array(readFileSync(join(pyodide, name)))] as const),
  ...(await Promise.all(fromPyodide)),
  ...pypi,
  ["worker.mjs", text(stripTypeScriptTypes(readFileSync(join(web, "engine/worker.mts"), "utf8")))],
  // What worker.mts loads.
  [
    "contents.json",
    text(JSON.stringify({ packages: FROM_PYODIDE, wheels: pypi.map(([name]) => name), code: ownCode() })),
  ],
]);

const names = [...files.keys()].sort();
const version = sha256(names.map((name) => `${name} ${sha256(files.get(name)!)}`).join("\n")).slice(0, 16);
if (existsSync(join(target, version, "contents.json"))) {
  console.log(`The CAD engine is up to date (${version}).`);
} else {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(join(target, version), { recursive: true });
  for (const [name, content] of files) writeFileSync(join(target, version, name), content);
  const megabytes = [...files.values()].reduce((sum, { byteLength }) => sum + byteLength, 0) / 1e6;
  console.log(`Built the CAD engine ${version}: ${files.size} files, ${megabytes.toFixed(1)} MB.`);
}
writeFileSync(join(target, "current.json"), JSON.stringify({ version }));
