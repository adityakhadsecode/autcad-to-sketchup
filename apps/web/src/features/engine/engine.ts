/** Answers tasks of the server with the CAD engine. Never fails: what goes wrong becomes an answer, too. */
import { ENGINE_TIMEOUT_MS, type EngineTask, type ErrorCode } from "@planform/shared";
import { type EngineAnswer, type EngineRequest, EngineStopped, Python } from "./python";

/** The second one checks changes of a plan while the first one is busy with a drawing. */
const MAX_PYTHONS = 2;

const TOO_SLOW: Record<EngineTask["path"], string> = {
  "/v1/parse": "Reading the drawing took too long. Remove unused blocks and layers, run PURGE, and try again.",
  "/v1/detect": "Looking for walls took too long. Try a file that holds only one floor plan.",
  "/v1/resolve": "Checking the plan took too long.",
  "/v1/build": "Building the 3D model took too long. Try a plan with fewer elements.",
};

const failure = (status: number, code: ErrorCode, message: string, retryable: boolean): EngineAnswer => ({
  status,
  headers: {},
  body: new TextEncoder().encode(JSON.stringify({ error: { code, message, retryable } })).buffer,
});

export class Engine {
  private readonly idle: Python[] = [];
  private readonly queue: (() => void)[] = [];
  private running = 0;

  constructor(private readonly create: () => Python) {}

  /** Starts to load, so that the first task does not have to wait for it. */
  async prepare(): Promise<void> {
    if (this.running === 0 && this.idle.length === 0) this.idle.push(this.create());
    await this.idle[0]?.ready;
  }

  async run(path: EngineTask["path"], request: Omit<EngineRequest, "path">): Promise<EngineAnswer> {
    if (this.running >= MAX_PYTHONS) await new Promise<void>((resolve) => this.queue.push(resolve));
    else this.running++;
    let python = this.idle.pop();
    if (!python?.usable) python = this.create();
    try {
      return await python.run({ path, ...request }, ENGINE_TIMEOUT_MS[path]);
    } catch (error) {
      if (!(error instanceof EngineStopped)) throw error;
      console.error("The CAD engine stopped", error.message);
      if (error.message === "timeout") return failure(422, "processing_timeout", TOO_SLOW[path], false);
      return /memory/i.test(error.message)
        ? failure(422, "resource_exhausted", "The drawing needs more memory than the browser has. Remove unused content and try again.", false)
        : failure(500, "processor_error", "The CAD engine stopped working in this browser.", true);
    } finally {
      if (python.usable) this.idle.push(python);
      const next = this.queue.shift();
      // The place goes to the next one, so the count stays the same.
      if (next) next();
      else this.running--;
      // Ready for the next task, also after one that used it up.
      if (this.running === 0) void this.prepare().catch(() => undefined);
    }
  }
}
