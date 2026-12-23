/** Queue consumers: parse a drawing, and clean up after messages that could not be handled. */
import { type JobMessage, jobMessageSchema } from "@planform/shared";
import type { Env } from "../env";
import { logError } from "../errors";
import { ProcessorFailure, parseDrawing } from "../services/processor";
import { type ClaimedJob, claimJob, completeJob, failJob, requeueJob } from "../services/projects";

/** First delivery plus `max_retries` in wrangler.jsonc. */
export const MAX_DELIVERIES = 4;
const RETRY_DELAYS_SECONDS = [5, 20, 60];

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
    await runParse(env, job);
    message.ack();
  } catch (error) {
    const failure =
      error instanceof ProcessorFailure
        ? error
        : new ProcessorFailure("internal_error", "Something went wrong on our side.", true);
    if (!(error instanceof ProcessorFailure)) logError("parse job crashed", error, { jobId });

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

async function runParse(env: Env, job: ClaimedJob): Promise<void> {
  const source = await env.FILES.get(job.source_key);
  if (!source) {
    throw new ProcessorFailure(
      "source_missing",
      "The uploaded file is no longer available. Upload it again.",
      false,
    );
  }
  const result = await parseDrawing(env, source.body, job.sha256);

  const irKey = job.source_key.replace(/[^/]+$/, `ir-${job.id}.json`);
  const fixed = new FixedLengthStream(result.size);
  await Promise.all([
    env.FILES.put(irKey, fixed.readable, { httpMetadata: { contentType: "application/json" } }),
    result.body.pipeTo(fixed.writable),
  ]);

  const { entity_count: entities, layer_count: layers } = result.summary;
  const message = `Read ${entities.toLocaleString("en")} objects on ${layers.toLocaleString("en")} layers.`;
  const stored = await completeJob(env, job, irKey, JSON.stringify(result.summary), message);
  if (!stored) await env.FILES.delete(irKey);
  else if (job.ir_key && job.ir_key !== irKey) await env.FILES.delete(job.ir_key);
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
