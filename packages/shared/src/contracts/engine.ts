/**
 * Contract between the server and the CAD engine in the user's browser. See D29 in docs/architecture.md.
 *
 * The page keeps a WebSocket open at `/api/engine`. Through it the server says that there is a task. The page
 * gets the request with GET `/api/engine/tasks/:id` and sends the answer with POST to the same address. Bodies
 * and headers are those of the CAD processor, see processor.ts, only without a signature.
 */
import { z } from "zod";
import {
  PROCESSOR_BUILD_PATH,
  PROCESSOR_DETECT_PATH,
  PROCESSOR_PARSE_PATH,
  PROCESSOR_RESOLVE_PATH,
} from "./processor";

export const engineTaskSchema = z.object({
  id: z.uuid(),
  path: z.enum([
    PROCESSOR_PARSE_PATH,
    PROCESSOR_DETECT_PATH,
    PROCESSOR_RESOLVE_PATH,
    PROCESSOR_BUILD_PATH,
  ]),
});
export type EngineTask = z.infer<typeof engineTaskSchema>;

/** The status of the answer, as the CAD processor would give it. */
export const ENGINE_STATUS_HEADER = "x-engine-status";

/** Keeps the connection open. The server answers without being woken up. */
export const ENGINE_PING = "ping";
export const ENGINE_PONG = "pong";
/** Sent by the page while it works. It keeps the task in the memory of the server, which a ping does not. */
export const ENGINE_BUSY = "busy";

/**
 * After this time the page stops a task. Two and a half times what the CAD processor allows
 * (services/cad-processor/app/config.py), because Python runs slower in a browser.
 */
export const ENGINE_TIMEOUT_MS: Record<EngineTask["path"], number> = {
  [PROCESSOR_PARSE_PATH]: 300_000,
  [PROCESSOR_DETECT_PATH]: 150_000,
  [PROCESSOR_RESOLVE_PATH]: 50_000,
  [PROCESSOR_BUILD_PATH]: 150_000,
};
