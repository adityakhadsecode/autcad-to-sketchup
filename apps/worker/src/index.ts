import type { JobMessage } from "@planform/shared";
import { app } from "./app";
import type { Env } from "./env";
import { consumeDeadLetters, consumeJobs } from "./queues/parse";

export default {
  fetch: app.fetch,
  async queue(batch, env) {
    await (batch.queue.endsWith("-dlq") ? consumeDeadLetters : consumeJobs)(batch, env);
  },
} satisfies ExportedHandler<Env, JobMessage>;
