/**
 * Runs the CAD processor in a container, next to the Worker.
 *
 * The container has no access to the internet: it reads files from strangers, and everything it needs
 * comes with the request. It starts with the first request and stops when it was not used for a while,
 * because it is paid for by time. See D28 in docs/architecture.md.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { logError } from "./errors";

const PORT = 8000;
/** 1 vCPU and 6 GB of memory: two jobs at a time, each with at most 2 GB. */
const INSTANCE = "standard-2";
const IDLE_MS = 5 * 60_000;
const START_TIMEOUT_MS = 60_000;
const POLL_MS = 200;

export class CadProcessor extends DurableObject<Env> {
  private ready = false;
  private starting: Promise<void> | undefined;

  override async fetch(request: Request): Promise<Response> {
    if (!this.ready || !this.container.running) {
      // Requests that arrive during the start wait for the same one.
      this.starting ??= this.start().finally(() => {
        this.starting = undefined;
      });
      await this.starting;
    }
    return this.container.getTcpPort(PORT).fetch(request);
  }

  private get container(): Container {
    if (!this.ctx.container) throw new Error("no container is set up for this class");
    return this.ctx.container;
  }

  private async start(): Promise<void> {
    this.ready = false;
    const image = this.container.images.processor;
    if (!image) throw new Error("the image of the CAD processor is missing");
    // It can run already, because only this object was restarted. That also happens when a new version is
    // deployed, and then the image can be a new one.
    if (this.container.running && this.ctx.storage.kv.get("image") !== image) {
      await this.container.destroy();
    }
    if (!this.container.running) {
      this.ctx.storage.kv.put("image", image);
      this.container.start({
        image,
        instance: INSTANCE,
        env: { CAD_PROCESSOR_SECRET: this.env.CAD_PROCESSOR_SECRET },
        enableInternet: false,
      });
    }
    this.ctx.waitUntil(
      this.container
        .monitor()
        .catch((error: unknown) => logError("the CAD processor stopped", error))
        .finally(() => {
          this.ready = false;
        }),
    );
    await this.container.setInactivityTimeout(IDLE_MS);
    await this.answering();
    this.ready = true;
  }

  private async answering(): Promise<void> {
    const deadline = Date.now() + START_TIMEOUT_MS;
    for (;;) {
      try {
        const response = await this.container
          .getTcpPort(PORT)
          .fetch("http://processor/healthz", { signal: AbortSignal.timeout(2000) });
        await response.body?.cancel();
        if (response.ok) return;
      } catch (error) {
        if (Date.now() > deadline) throw error;
      }
      if (Date.now() > deadline) throw new Error("the CAD processor did not start in time");
      await scheduler.wait(POLL_MS);
    }
  }
}

/** One container for everybody. It has as many slots for jobs as the queue runs at a time. */
export const callProcessor = (env: Env, path: string, init: RequestInit): Promise<Response> =>
  env.CAD_PROCESSOR_URL
    ? fetch(new URL(path, env.CAD_PROCESSOR_URL), init)
    : env.PROCESSOR.getByName("main").fetch(`http://processor${path}`, init);
