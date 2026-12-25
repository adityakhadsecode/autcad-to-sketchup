import type { JobMessage } from "@planform/shared";
import type { CadProcessor } from "./container";

export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  JOBS: Queue<JobMessage>;
  /** The CAD processor in a container next to the Worker. */
  PROCESSOR: DurableObjectNamespace<CadProcessor>;
  /** Development only: a CAD processor that already runs, instead of the container. */
  CAD_PROCESSOR_URL?: string;
  CAD_PROCESSOR_SECRET: string;
  /** Development only: comma-separated origins of the web app, if it does not come from this Worker. */
  APP_ORIGINS?: string;
  /** Optional. Without a key, unclear layer names are left to the user, and the AI suggests no changes. */
  AI_API_KEY?: string;
  AI_BASE_URL: string;
  AI_MODEL: string;
  /** How often one user can ask the AI for changes. */
  AI_LIMIT: RateLimit;
  /** How often one address can start something that costs processing time or storage. */
  WORK_LIMIT: RateLimit;
  MAX_UPLOAD_BYTES: string;
  /** All uploaded drawings of all users together. */
  MAX_STORED_BYTES: string;
  /** "development" drops the Secure flag of the cookie and the limit by address. */
  ENVIRONMENT: string;
}

export interface AppContext {
  Bindings: Env;
  Variables: { userId: string };
}
