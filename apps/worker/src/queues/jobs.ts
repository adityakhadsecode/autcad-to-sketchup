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

export async function consumeJobs(batch: MessageBatch<JobMessage>, env: Env): Promise<void> {
  for (const message of batch.messages) await consumeJob(message, env);
}

async function consumeJob(message: Message<JobMessage>, env: Env): Promise<void> {
  const parsed = jobMessageSchema.safeParse(message.body);
  if (!parsed.success) {
    logError("dropped a malformed job message", parsed.error);
    message.ack();
    return;
  }
  const jobId = parsed.data.job_id;
  const job = await claimJob(env, jobId);
  if (!job) {
    // Deleted, or delivered twice. Queues guarantee at least one delivery, not exactly one.
    message.ack();
    return;
  }

  try {
    await RUN[job.type](env, job);
    message.ack();
  } catch (error) {
    const failure =
      error instanceof ProcessorFailure
        ? error
        : new ProcessorFailure("internal_error", "Something went wrong on our side.", true);
    if (!(error instanceof ProcessorFailure)) logError("job crashed", error, { jobId, type: job.type });

    if (failure.retryable && message.attempts < MAX_DELIVERIES) {
      const delaySeconds = RETRY_DELAYS_SECONDS[message.attempts - 1] ?? 60;
      await requeueJob(env, jobId, `${failure.message} Trying again in ${delaySeconds} seconds.`);
      message.retry({ delaySeconds });
    } else {
      await failJob(env, jobId, failure.code, failure.message);
      message.ack();
    }
  }
}

/** Messages land here only when a consumer crashed repeatedly. Without this, their jobs would hang. */
export async function consumeDeadLetters(batch: MessageBatch<JobMessage>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    const parsed = jobMessageSchema.safeParse(message.body);
    if (parsed.success) {
      logError("job was dead-lettered", "retries used up", { jobId: parsed.data.job_id });
      await failJob(
        env,
        parsed.data.job_id,
        "internal_error",
        "Processing failed repeatedly on our side. Try again later.",
      );
    }
    message.ack();
  }
}
