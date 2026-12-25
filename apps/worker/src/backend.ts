/**
 * Runs the whole API in one Durable Object, for the free plan of Cloudflare: it may compute for 30 seconds per
 * request, where a Worker gets 10 milliseconds, and it has a database that holds the files. One object is enough
 * for a few users. See D29 in docs/architecture.md.
 *
 * It also runs the jobs, without a queue: they need the browser of their user, who may close it at any time. They
 * go on when that user is back.
 */
import { DurableObject } from "cloudflare:workers";
import { app } from "./app";
import type { Env, FreeBindings } from "./env";
import { logError } from "./errors";
import { runJob } from "./queues/jobs";
import { BrowserEngines } from "./services/browser-engines";
import { unfinishedJobs } from "./services/jobs";
import { SqliteFiles } from "./services/sqlite-files";

export class Backend extends DurableObject<FreeBindings> {
  private readonly engines: BrowserEngines;
  private readonly services: Env;
  private readonly running = new Set<string>();

  constructor(ctx: DurableObjectState, env: FreeBindings) {
    super(ctx, env);
    this.engines = new BrowserEngines(ctx, (userId) => void this.resume(userId));
    this.services = {
      ...env,
      FILES: new SqliteFiles(ctx.storage),
      ENGINES: this.engines,
      JOBS: { send: async ({ job_id }) => void this.run(job_id) },
    };
    // This object was away, and with it the jobs of those who are still connected.
    for (const userId of this.engines.users()) void this.resume(userId);
  }

  override async fetch(request: Request): Promise<Response> {
    return app.fetch(request, this.services);
  }

  override webSocketMessage(): void {
    // ENGINE_BUSY. That it arrives is enough: an object that hears nothing for a minute is removed.
  }

  override webSocketClose(socket: WebSocket): void {
    this.engines.disconnected(socket);
  }

  override webSocketError(socket: WebSocket): void {
    this.engines.disconnected(socket);
  }

  private async resume(userId: string): Promise<void> {
    try {
      for (const jobId of await unfinishedJobs(this.services, userId)) void this.run(jobId);
    } catch (error) {
      logError("jobs could not be resumed", error);
    }
  }

  private async run(jobId: string): Promise<void> {
    if (this.running.has(jobId)) return;
    this.running.add(jobId);
    try {
      for (let attempt = 1; ; attempt++) {
        const delay = await runJob({ job_id: jobId }, attempt, this.services);
        if (delay === null) return;
        await scheduler.wait(delay * 1000);
      }
    } catch (error) {
      logError("a job could not be run", error, { jobId });
    } finally {
      this.running.delete(jobId);
    }
  }
}
