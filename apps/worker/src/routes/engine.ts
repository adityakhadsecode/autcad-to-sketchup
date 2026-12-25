/** The way to the CAD engine in the browser. See packages/shared/src/contracts/engine.ts. */
import { Hono } from "hono";
import type { AppContext, Env } from "../env";
import { ApiError, notFound } from "../errors";
import { assertRoomFor, limitWork } from "../services/limits";
import { isOwnOrigin } from "../services/sessions";

/** The largest body that Cloudflare accepts on the free plan. */
const MAX_ANSWER_BYTES = 100_000_000;

function engines(env: Env) {
  if (!env.ENGINES) throw notFound("This address");
  return env.ENGINES;
}

export const engineRoutes = new Hono<AppContext>()
  .get("/", async (c) => {
    if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
      throw new ApiError("bad_request", "This address is for WebSockets.");
    }
    // Browsers let other sites open WebSockets, and always say who asks.
    const origin = c.req.header("Origin");
    if (!origin || !isOwnOrigin(c, origin)) {
      throw new ApiError("forbidden_origin", "This request came from another site.");
    }
    await limitWork(c);
    return engines(c.env).connect(c.var.userId);
  })

  .get("/tasks/:id", (c) => engines(c.env).open(c.var.userId, c.req.param("id")))

  .post("/tasks/:id", async (c) => {
    const size = Number(c.req.header("Content-Length"));
    if (!Number.isSafeInteger(size) || size <= 0) {
      throw new ApiError("length_required", "The size is missing from the request.");
    }
    const id = c.req.param("id");
    try {
      if (size > MAX_ANSWER_BYTES) throw new ApiError("file_too_large", "The drawing is too large.");
      await assertRoomFor(c.env, size);
    } catch (error) {
      if (error instanceof ApiError) engines(c.env).refuse(c.var.userId, id, error);
      throw error;
    }
    await engines(c.env).answer(c.var.userId, id, size, c.req.raw);
    return c.body(null, 204);
  });
