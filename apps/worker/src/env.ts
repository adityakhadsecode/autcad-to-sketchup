import type { JobMessage } from "@planform/shared";
import type { Backend } from "./backend";
import type { CadProcessor } from "./container";
import type { BrowserEngines } from "./services/browser-engines";
import type { FileStore } from "./services/file-store";

/** What Cloudflare provides, as set up in wrangler.jsonc or wrangler.container.jsonc. */
interface Shared {
  DB: D1Database;
  /** A CAD processor that already runs. Used for development, in place of the browser or the container. */
  CAD_PROCESSOR_URL?: string;
  /** Signs the requests to a CAD processor. Not needed when the browser does the work. */
  CAD_PROCESSOR_SECRET?: string;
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
  /** How much all users together may store. See `assertRoomFor`. */
  MAX_STORED_BYTES: string;
  /** "development" drops the Secure flag of the cookie and the limit by address. */
  ENVIRONMENT: string;
}

/** The free setup, wrangler.jsonc. */
export interface FreeBindings extends Shared {
  BACKEND: DurableObjectNamespace<Backend>;
}

/** The setup with a container, wrangler.container.jsonc. */
export interface ContainerBindings extends Shared {
  FILES: R2Bucket;
  JOBS: Queue<JobMessage>;
  CAD_PROCESSOR_SECRET: string;
  /** The CAD processor in a container next to the Worker. */
  PROCESSOR: DurableObjectNamespace<CadProcessor>;
}

/** What the API works with in both setups. */
export interface Env extends Shared {
  FILES: FileStore;
  /** Starts jobs: a queue, or the backend itself. */
  JOBS: { send(message: JobMessage): Promise<unknown> };
  PROCESSOR?: DurableObjectNamespace<CadProcessor>;
  /** The CAD engines in the browsers of the users. */
  ENGINES?: BrowserEngines;
}

export interface AppContext {
  Bindings: Env;
  Variables: { userId: string };
}
