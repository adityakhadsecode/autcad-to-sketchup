/**
 * Runs the CAD engine (services/cad-processor) with Python as WebAssembly, in a Web Worker. It knows nothing about
 * the server: the page gives it requests and gets answers, see src/features/engine/python.ts.
 *
 * scripts/build-engine.mts puts this file next to those it loads. It is not part of the bundle of the web app.
 */
import type { PyodideAPI } from "pyodide";

export interface EngineRequest {
  path: string;
  /** Options, if there are any, and then the document. */
  body: ArrayBuffer;
  optionsLength: number;
}

export interface EngineAnswer {
  status: number;
  headers: Record<string, string>;
  body: ArrayBuffer;
}

/** `memory` is what Python occupies. It never gives anything back, so the page starts over when it is much. */
export type EngineMessage =
  | { type: "ready" }
  | { type: "answer"; answer: EngineAnswer; memory: number }
  | { type: "failed"; message: string };

interface Contents {
  packages: string[];
  wheels: string[];
  code: Record<string, string>;
}

const FOLDER = "/tmp/engine";
const near = (name: string) => new URL(name, import.meta.url).href;
const say = (message: EngineMessage, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

async function start(): Promise<(request: EngineRequest) => void> {
  const [{ loadPyodide }, contents] = await Promise.all([
    import(near("pyodide.mjs")) as Promise<typeof import("pyodide")>,
    fetch(near("contents.json")).then((response) => response.json() as Promise<Contents>),
  ]);
  const python: PyodideAPI = await loadPyodide({ indexURL: near("."), packages: contents.packages });
  await python.loadPackage(contents.wheels.map(near));
  for (const [name, code] of Object.entries(contents.code)) {
    const path = `/engine/${name}`;
    python.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
    python.FS.writeFile(path, code);
  }
  python.FS.mkdirTree(FOLDER);
  python.runPython("import sys; sys.path.insert(0, '/engine')");
  const engine = python.pyimport("app.browser") as {
    warm_up(): void;
    answer(path: string, folder: string, optionsLength: number): string;
  };
  engine.warm_up();

  return ({ path, body, optionsLength }) => {
    python.FS.writeFile(`${FOLDER}/request`, new Uint8Array(body));
    const told = JSON.parse(engine.answer(path, FOLDER, optionsLength)) as Omit<EngineAnswer, "body">;
    const content = python.FS.readFile(`${FOLDER}/answer`) as Uint8Array<ArrayBuffer>;
    python.FS.unlink(`${FOLDER}/answer`);
    const memory = (python as unknown as { _module: { HEAP8: Int8Array } })._module.HEAP8.byteLength;
    say({ type: "answer", answer: { ...told, body: content.buffer }, memory }, [content.buffer]);
  };
}

// A failure while it works, such as a lack of memory, leaves Python unusable. The page then starts a new one.
const fail = (error: unknown) => say({ type: "failed", message: String(error).slice(0, 1000) });

start().then((work) => {
  self.onmessage = ({ data }: MessageEvent<EngineRequest>) => {
    try {
      work(data);
    } catch (error) {
      fail(error);
    }
  };
  say({ type: "ready" });
}, fail);
