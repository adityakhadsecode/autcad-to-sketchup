import {
  type ExportFormat,
  confirmUnitSchema,
  createProjectSchema,
  exportFormatSchema,
  saveModelSchema,
  startDetectionSchema,
  suggestEditsSchema,
  updateProjectSchema,
} from "@planform/shared";
import { type Context, Hono } from "hono";
import type { z } from "zod";
import type { AppContext } from "../env";
import { ApiError, notFound } from "../errors";
import { suggestEdits } from "../services/ai-edits";
import type { StoredFile } from "../services/file-store";
import * as jobs from "../services/jobs";
import { limitWork } from "../services/limits";
import { readModel, saveModel } from "../services/models";
import * as projects from "../services/projects";
import { openSolid } from "../services/solids";
import { storeUpload } from "../services/uploads";

const MAX_JSON_BYTES = 10_000;
/** A drawing can have thousands of layers with long names. */
const MAX_ROLES_BYTES = 1_000_000;
/** The IDs of all selected elements. */
const MAX_REQUEST_BYTES = 1_000_000;
/** Enough for the largest model that `MODEL_LIMITS` allows in practice. */
const MAX_MODEL_BYTES = 8_000_000;

async function readJson<T>(
  c: Context<AppContext>,
  schema: z.ZodType<T>,
  limit = MAX_JSON_BYTES,
): Promise<T> {
  // The declared length is checked before reading, so a large body is never buffered.
  const length = Number(c.req.header("Content-Length"));
  if (!length || length > limit) {
    throw new ApiError("bad_request", "The request body is missing or too large.");
  }
  let value: unknown;
  try {
    value = JSON.parse(await c.req.text());
  } catch {
    throw new ApiError("bad_request", "The request body is not valid JSON.");
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError("bad_request", parsed.error.issues[0]?.message ?? "Invalid request.");
  }
  return parsed.data;
}

const EXPORTS: Record<ExportFormat, { contentType: string; ending: string }> = {
  glb: { contentType: "model/gltf-binary", ending: ".glb" },
  dae: { contentType: "model/vnd.collada+xml", ending: ".dae" },
  obj: { contentType: "application/zip", ending: "-obj.zip" },
};

/** RFC 6266, with an ASCII fallback for the file name. */
function attachment(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** A generated file, which the browser may keep as long as it asks whether it is still current. */
function generatedFile(
  c: Context<AppContext>,
  object: StoredFile,
  contentType: string,
  filename: string,
  size = object.size,
): Response {
  const headers = new Headers({
    "Content-Type": contentType,
    "Cache-Control": "private, no-cache",
    ETag: object.httpEtag,
  });
  if (!object.body) return new Response(null, { status: 304, headers });
  headers.set("Content-Length", String(size));
  if (c.req.query("download") !== undefined) headers.set("Content-Disposition", attachment(filename));
  return new Response(object.body, { headers });
}

const withExtension = (filename: string, extension: string) =>
  filename.replace(/\.[^.]+$/, "") + extension;

export const projectRoutes = new Hono<AppContext>()
  .get("/", async (c) => c.json({ projects: await projects.listProjects(c.env, c.var.userId) }))

  .post("/", async (c) => {
    const { name } = await readJson(c, createProjectSchema);
    const id = await projects.createProject(c.env, c.var.userId, name);
    return c.json(await projects.getProject(c.env, c.var.userId, id), 201);
  })

  .get("/:id", async (c) =>
    c.json(await projects.getProject(c.env, c.var.userId, c.req.param("id"))),
  )

  .patch("/:id", async (c) => {
    const { name } = await readJson(c, updateProjectSchema);
    const id = c.req.param("id");
    await projects.renameProject(c.env, c.var.userId, id, name);
    return c.json(await projects.getProject(c.env, c.var.userId, id));
  })

  .delete("/:id", async (c) => {
    await projects.deleteProject(c.env, c.var.userId, c.req.param("id"));
    return c.body(null, 204);
  })

  .put("/:id/drawing", async (c) => {
    const projectId = c.req.param("id");
    await projects.assertOwned(c.env, c.var.userId, projectId);
    await limitWork(c);
    const drawingId = crypto.randomUUID();
    const key = `${projects.drawingFolder(projectId, drawingId)}/source.dxf`;
    const upload = await storeUpload(c.env, key, {
      body: c.req.raw.body,
      filename: c.req.header("X-Filename"),
      contentLength: c.req.header("Content-Length"),
    });
    await jobs.addDrawing(c.env, projectId, {
      id: drawingId,
      filename: upload.filename,
      size_bytes: upload.size,
      sha256: upload.sha256,
      source_key: key,
    });
    return c.json(await projects.getProject(c.env, c.var.userId, projectId), 202);
  })

  .post("/:id/drawing/parse", async (c) => {
    const id = c.req.param("id");
    await limitWork(c);
    await jobs.restartParse(c.env, c.var.userId, id);
    return c.json(await projects.getProject(c.env, c.var.userId, id), 202);
  })

  .put("/:id/drawing/unit", async (c) => {
    const { unit } = await readJson(c, confirmUnitSchema);
    const id = c.req.param("id");
    await jobs.confirmUnit(c.env, c.var.userId, id, unit);
    return c.json(await projects.getProject(c.env, c.var.userId, id));
  })

  .post("/:id/detection", async (c) => {
    const { user_roles } = await readJson(c, startDetectionSchema, MAX_ROLES_BYTES);
    const id = c.req.param("id");
    await limitWork(c);
    await jobs.restartDetection(c.env, c.var.userId, id, user_roles);
    return c.json(await projects.getProject(c.env, c.var.userId, id), 202);
  })

  .get("/:id/model", async (c) => c.json(await readModel(c.env, c.var.userId, c.req.param("id"))))

  .put("/:id/model", async (c) => {
    const { revision, model } = await readJson(c, saveModelSchema, MAX_MODEL_BYTES);
    return c.json(await saveModel(c.env, c.var.userId, c.req.param("id"), revision, model));
  })

  .post("/:id/suggestions", async (c) => {
    const request = await readJson(c, suggestEditsSchema, MAX_REQUEST_BYTES);
    return c.json(await suggestEdits(c.env, c.var.userId, c.req.param("id"), request));
  })

  .get("/:id/drawing/source", async (c) => {
    const drawing = await projects.currentDrawing(c.env, c.var.userId, c.req.param("id"));
    const object = await c.env.FILES.get(drawing.source_key);
    if (!object) throw notFound("The uploaded file");
    return new Response(object.body, {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(object.size),
        "Content-Disposition": attachment(drawing.filename),
        "Cache-Control": "private, no-store",
      },
    });
  })

  .get("/:id/drawing/ir", async (c) => {
    const drawing = await projects.currentDrawing(c.env, c.var.userId, c.req.param("id"));
    if (!drawing.ir_key) throw notFound("The parsed drawing");
    const object = await c.env.FILES.get(drawing.ir_key, { onlyIf: c.req.raw.headers });
    if (!object) throw notFound("The parsed drawing");
    return generatedFile(c, object, "application/json", withExtension(drawing.filename, ".ir.json"));
  })

  .post("/:id/solid", async (c) => {
    const id = c.req.param("id");
    await limitWork(c);
    await jobs.startBuild(c.env, c.var.userId, id);
    return c.json(await projects.getProject(c.env, c.var.userId, id), 202);
  })

  .get("/:id/solid", async (c) => {
    const format = exportFormatSchema.safeParse(c.req.query("format") ?? "glb");
    if (!format.success) throw new ApiError("bad_request", "This file format is not available.");
    const { object, size, filename } = await openSolid(
      c.env,
      c.var.userId,
      c.req.param("id"),
      format.data,
      c.req.raw.headers,
    );
    const { contentType, ending } = EXPORTS[format.data];
    return generatedFile(c, object, contentType, withExtension(filename, ending), size);
  });
