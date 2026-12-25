/** The Worker of the setup with a container, wrangler.container.jsonc. */
import type { JobMessage } from "@planform/shared";
import { app } from "./app";
import type { ContainerBindings } from "./env";
import { buryJob, handleBatch, runJob } from "./queues/jobs";

export { CadProcessor } from "./container";

export default {
  fetch: app.fetch,
  queue: (batch, env) =>
    handleBatch(batch, {
      run: (message, attempts) => runJob(message, attempts, env),
      bury: (message) => buryJob(message, env),
    }),
} satisfies ExportedHandler<ContainerBindings, JobMessage>;
