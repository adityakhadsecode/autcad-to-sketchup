/** The Worker of the free setup, wrangler.jsonc. It passes everything on to the backend. */
import type { FreeBindings } from "./env";

export { Backend } from "./backend";

export default {
  fetch: (request, env) => env.BACKEND.getByName("main").fetch(request),
} satisfies ExportedHandler<FreeBindings>;
