import type { JobMessage } from "@planform/shared";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  JOBS: Queue<JobMessage>;
  APP_ORIGINS: string;
  CAD_PROCESSOR_URL: string;
  CAD_PROCESSOR_SECRET: string;
  /** Optional. Without a key, unclear layer names are left to the user. */
  AI_API_KEY?: string;
  AI_BASE_URL: string;
  AI_MODEL: string;
  MAX_UPLOAD_BYTES: string;
  ENVIRONMENT: string;
}

export interface AppContext {
  Bindings: Env;
  Variables: { userId: string };
}
