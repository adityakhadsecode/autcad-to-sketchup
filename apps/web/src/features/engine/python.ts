/** One Python that runs in a Web Worker and does one thing at a time. See engine/worker.mts for the other side. */
import type { EngineAnswer, EngineMessage, EngineRequest } from "../../../engine/worker.mts";

export type { EngineAnswer, EngineRequest };

/** Python keeps the memory it once had. After a large drawing it is better to start again. */
const MAX_MEMORY_BYTES = 400_000_000;

export class EngineStopped extends Error {}

export class Python {
  /** Settles when it can work. Loading it for the first time takes several seconds. */
  readonly ready: Promise<void>;
  /** After a failure or a timeout it must not be used again. */
  usable = true;
  private readonly worker: Worker;
  private waiting?: { resolve: (answer: EngineAnswer) => void; reject: (error: Error) => void };

  constructor(address: string) {
    this.worker = new Worker(address, { type: "module" });
    this.ready = new Promise((resolve, reject) => {
      this.worker.onmessage = ({ data }: MessageEvent<EngineMessage>) => {
        if (data.type === "ready") {
          resolve();
        } else if (data.type === "failed") {
          reject(new EngineStopped(data.message));
          this.stop(data.message);
        } else {
          if (data.memory > MAX_MEMORY_BYTES) this.usable = false;
          this.waiting?.resolve(data.answer);
          this.waiting = undefined;
        }
      };
      this.worker.onerror = (event) => {
        const message = event.message || "The CAD engine could not be loaded.";
        reject(new EngineStopped(message));
        this.stop(message);
      };
    });
    // Whoever needs it finds out by `ready`. Nobody may be waiting yet.
    this.ready.catch(() => undefined);
  }

  async run(request: EngineRequest, timeout: number): Promise<EngineAnswer> {
    await this.ready;
    const timer = setTimeout(() => this.stop("timeout"), timeout);
    try {
      return await new Promise<EngineAnswer>((resolve, reject) => {
        this.waiting = { resolve, reject };
        this.worker.postMessage(request, [request.body]);
      });
    } finally {
      clearTimeout(timer);
      if (!this.usable) this.worker.terminate();
    }
  }

  private stop(reason: string): void {
    this.usable = false;
    this.worker.terminate();
    this.waiting?.reject(new EngineStopped(reason));
    this.waiting = undefined;
  }
}
