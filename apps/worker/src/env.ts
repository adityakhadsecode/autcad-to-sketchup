import type { JobMessage } from "@planform/shared";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  JOBS: Queue<JobMessage>;
  APP_ORIGINS: string;
  CAD_PROCESSOR_URL: string;
  CAD_PROCESSOR_SECRET: string;
  MAX_UPLOAD_BYTES: string;
  ENVIRONMENT: string;
}

export interface AppContext {
  Bindings: Env;
  Variables: { userId: string };
}
