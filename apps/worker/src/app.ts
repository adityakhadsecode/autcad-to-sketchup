import { Hono } from "hono";
import type { AppContext } from "./env";
import { ApiError, logError, notFound } from "./errors";
import { engineRoutes } from "./routes/engine";
import { projectRoutes } from "./routes/projects";
import { aiHost } from "./services/ai";
import { usesBrowser } from "./services/processor";
import { ensureSession, requireSameOrigin, requireSession } from "./services/sessions";
import { ACCEPTED_EXTENSIONS, maxUploadBytes } from "./services/uploads";

export const app = new Hono<AppContext>().basePath("/api");

app.use(async (c, next) => {
  await next();
  c.res.headers.set("X-Content-Type-Options", "nosniff");
  if (!c.res.headers.has("Cache-Control")) c.res.headers.set("Cache-Control", "no-store");
});
app.use(requireSameOrigin);

app.get("/health", (c) => c.json({ status: "ok" }));
app.get("/config", (c) =>
  c.json({
    max_upload_bytes: maxUploadBytes(c.env),
    accepted_extensions: ACCEPTED_EXTENSIONS,
    ai_host: aiHost(c.env),
    engine: usesBrowser(c.env) ? "browser" : "server",
  }),
);
app.post("/session", async (c) => {
  await ensureSession(c);
  return c.body(null, 204);
});

app.use("/projects/*", requireSession);
app.use("/projects", requireSession);
app.route("/projects", projectRoutes);
app.use("/engine/*", requireSession);
app.use("/engine", requireSession);
app.route("/engine", engineRoutes);

app.notFound(() => notFound("This address").toResponse());
app.onError((error) => {
  if (error instanceof ApiError) return error.toResponse();
  logError("unhandled API error", error);
  return new ApiError("internal_error", "Something went wrong on our side. Try again.").toResponse();
});
