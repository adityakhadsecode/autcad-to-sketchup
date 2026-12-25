/** Queue consumers: run jobs, and clean up after messages that could not be handled. */
import { type JobMessage, jobMessageSchema } from "@planform/shared";
import type { Env } from "../env";
import { logError } from "../errors";
import { claimJob, failJob, requeueJob } from "../services/jobs";
import { ProcessorFailure } from "../services/processor";
import { runBuild } from "./build";
import { runDetect } from "./detect";
import { runParse } from "./parse";

/** First delivery plus `max_retries` in wrangler.jsonc. */
export const MAX_DELIVERIES = 4;
const RETRY_DELAYS_SECONDS = [5, 20, 60];
const RUN = { parse: runParse, detect: runDetect, build: runBuild };

interface Consumer {
  run: (message: unknown, attempts: number) => Promise<number | null>;
  bury: (message: unknown) => Promise<void>;
}

export async function handleBatch(batch: MessageBatch<JobMessage>, consumer: Consumer): Promise<void> {
  // Messages land in the second queue only when a consumer crashed repeatedly.
  const isDead = batch.queue.endsWith("-dlq");
  for (const message of batch.messages) {
    if (isDead) {
      await consumer.bury(message.body);
      message.ack();
      continue;
    }
    const delaySeconds = await consumer.run(message.body, message.attempts);
    if (delaySeconds === null) message.ack();
    else message.retry({ delaySeconds });
  }
}

/** Runs the job of a message. Returns after how many seconds to try it again, or null when it is done. */
export async function runJob(message: unknown, attempts: number, env: Env): Promise<number | null> {
  const parsed = jobMessageSchema.safeParse(message);
  if (!parsed.success) {
    logError("dropped a malformed job message", parsed.error);
    return null;
  }
  const jobId = parsed.data.job_id;
  const job = await claimJob(env, jobId);
  // Without a job, it was deleted, or delivered twice: queues guarantee at least one delivery, not exactly one.
  if (!job) return null;

  try {
    await RUN[job.type](env, job);
    return null;
  } catch (error) {
    const failure =
      error instanceof ProcessorFailure
        ? error
        : new ProcessorFailure("internal_error", "Something went wrong on our side.", true);
    if (!(error instanceof ProcessorFailure)) logError("job crashed", error, { jobId, type: job.type });

    // Without a queue, only the database remembers the tries from before a restart.
    const tries = Math.max(attempts, job.attempts);
    if (failure.retryable && tries < MAX_DELIVERIES) {
      const delaySeconds = failure.retryAtOnce ? 0 : (RETRY_DELAYS_SECONDS[tries - 1] ?? 60);
      const when = delaySeconds ? `in ${delaySeconds} seconds` : "now";
      await requeueJob(env, jobId, `${failure.message} Trying again ${when}.`);
      return delaySeconds;
    }
    await failJob(env, jobId, failure.code, failure.message);
    return null;
  }
}

/** Ends the job of a message that could not be handled. Without this, it would hang. */
export async function buryJob(message: unknown, env: Env): Promise<void> {
  const parsed = jobMessageSchema.safeParse(message);
  if (!parsed.success) return;
  logError("job was dead-lettered", "retries used up", { jobId: parsed.data.job_id });
  await failJob(
    env,
    parsed.data.job_id,
    "internal_error",
    "Processing failed repeatedly on our side. Try again later.",
  );
}
