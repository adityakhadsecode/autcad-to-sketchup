import type { D1Migration } from "cloudflare:test";
import { env as workerEnv } from "cloudflare:workers";
import type { FreeBindings } from "../../src/env";

export const env = workerEnv as unknown as FreeBindings & { TEST_MIGRATIONS: D1Migration[] };
