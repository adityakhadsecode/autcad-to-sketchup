import {
  type Project,
  type SolidSummary,
  projectSchema,
  signRequest,
} from "@planform/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_DELIVERIES } from "../src/queues/jobs";
import {
  Client,
  RESOLUTION,
  buildingModel,
  deliver,
  detection,
  encodeSummary,
  env,
  errorCode,
  lastJobId,
  parsed,
  processorFails,
  send,
  sha256,
} from "./helpers";

const GLB = "glTF and the rest of the file";
const DAE = "<COLLADA>§</COLLADA>";
const OBJ = "PK, a ZIP file";
const FILE = GLB + DAE + OBJ;
const bytes = (text: string) => new TextEncoder().encode(text).byteLength;
const SOLID: SolidSummary = {
  schema_version: "1.1.0",
  groups: [
    { kind: "external_wall", count: 4, volume: 24.5 },
    { kind: "internal_wall", count: 1, volume: 1.1 },
    { kind: "slab", count: 1, volume: 16.2 },
  ],
  openings: 1,
  triangles: 360,
  size: [12, 9, 3.15],
  offset: [0, 0],
  notes: ["Doors and windows are openings, without leaves, frames or glass."],
  files: [
    { format: "glb", size: bytes(GLB) },
    { format: "dae", size: bytes(DAE) },
    { format: "obj", size: bytes(OBJ) },
  ],
  duration_ms: 27,
};

async function built(file = FILE, summary: unknown = SOLID, digest?: string): Promise<Response> {
  return new Response(file, {
    headers: {
      "Content-Length": String(bytes(file)),
      "X-Summary": encodeSummary(summary),
      "X-Content-SHA256": digest ?? (await sha256(file)),
    },
  });
}

const build = vi.fn<(call: { body: string; headers: Headers }) => Promise<Response>>();
let client: Client;
let project: Project;
const path = (rest = "") => `/projects/${project.id}${rest}`;
const reload = async () => projectSchema.parse(await client.json("GET", path()));
const start = () => client.request("POST", path("/solid"));
const save = (revision: number) =>
  client.request("PUT", path("/model"), {
    body: JSON.stringify({ revision, model: buildingModel(2) }),
  });
const solidFiles = async () =>
  (await env.FILES.list({ prefix: `projects/${project.id}/` })).objects.filter(({ key }) =>
    key.includes("/solid-"),
  );

beforeEach(async () => {
  send.mockReset().mockResolvedValue(undefined);
  build.mockReset().mockImplementation(() => built());
  vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit) => {
    const { pathname } = new URL(input);
    const body = await new Response(init.body).text();
    if (pathname === "/v1/build") return build({ body, headers: new Headers(init.headers) });
    if (pathname === "/v1/parse") return parsed();
    return Response.json(pathname === "/v1/resolve" ? RESOLUTION : detection());
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  client = await Client.create();
  project = await client.createProject();
  await client.upload(project.id);
  await deliver(lastJobId());
  await deliver(lastJobId());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("building the 3D model", () => {
  it("runs as a job and stores the file with its summary", async () => {
    expect(await reload()).toMatchObject({ build: null, solid: null });
    const response = await start();
    expect(response.status).toBe(202);
    const started = projectSchema.parse(await response.json());
    expect(started.build).toMatchObject({ type: "build", status: "queued" });
    // The state of the drawing itself does not change.
    expect(started.job).toMatchObject({ type: "detect", status: "succeeded" });

    expect((await deliver(lastJobId())).acked).toBe(true);
    const loaded = await reload();
    expect(loaded.build).toMatchObject({ status: "succeeded", error: null });
    expect(loaded.build?.events.map((event) => event.message)).toEqual([
      "Waiting to be built.",
      "Building the 3D model.",
      "Built 5 walls, 1 opening, 0 columns, 1 floor, 0 stairs, 0 pieces of furniture, 0 roofs.",
    ]);
    expect(loaded.solid).toMatchObject({ revision: 1, summary: SOLID });
    expect(loaded.job).toMatchObject({ type: "detect", status: "succeeded" });
  });

  it("sends the saved plan, signed", async () => {
    await save(1);
    await start();
    await deliver(lastJobId());
    const call = build.mock.lastCall?.[0];
    expect(JSON.parse(call?.body ?? "")).toEqual(buildingModel(2));
    expect(call?.headers.get("X-Signature")).toBe(
      await signRequest(env.CAD_PROCESSOR_SECRET, {
        timestamp: call?.headers.get("X-Timestamp") ?? "",
        method: "POST",
        path: "/v1/build",
        contentSha256: await sha256(call?.body ?? ""),
      }),
    );
    expect((await reload()).solid?.revision).toBe(2);
  });

  it("allows editing meanwhile, and the result says which plan it shows", async () => {
    build.mockImplementation(async () => {
      expect((await save(1)).status).toBe(200);
      return built();
    });
    await start();
    await deliver(lastJobId());
    const { model, solid, build: job } = await reload();
    expect(job?.status).toBe("succeeded");
    expect([model?.revision, solid?.revision]).toEqual([2, 1]);
  });

  it("replaces the last 3D model and its file", async () => {
    await start();
    await deliver(lastJobId());
    build.mockImplementation(() =>
      built("a new file", { ...SOLID, files: [{ format: "glb", size: 10 }] }),
    );
    await start();
    await deliver(lastJobId());
    const files = await solidFiles();
    expect(files.map((file) => file.size)).toEqual([10]);
    expect(await (await client.request("GET", path("/solid"))).text()).toBe("a new file");
  });

  it("starts only once", async () => {
    send.mockClear();
    const statuses = (await Promise.all([start(), start(), start()])).map((r) => r.status);
    expect(statuses.sort()).toEqual([202, 409, 409]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("waits until the drawing has been read", async () => {
    await client.json("POST", path("/detection"), { user_roles: { layers: {}, blocks: {} } });
    expect(await errorCode(await start())).toBe("conflict");

    const other = await client.createProject();
    expect((await client.request("POST", `/projects/${other.id}/solid`)).status).toBe(404);
    await client.upload(other.id);
    await deliver(lastJobId());
    expect((await client.request("POST", `/projects/${other.id}/solid`)).status).toBe(404);
  });

  it("does not stop the plan from being detected again", async () => {
    await start();
    const buildId = lastJobId();
    await client.json("POST", path("/detection"), { user_roles: { layers: {}, blocks: {} } });
    const detectId = lastJobId();
    await deliver(buildId);
    await deliver(detectId);
    const { model, solid, job, build: done } = await reload();
    expect([job?.status, done?.status]).toEqual(["succeeded", "succeeded"]);
    expect([model?.revision, solid?.revision]).toEqual([2, 1]);
  });

  it("fails with the reason of the processor, and keeps the last 3D model", async () => {
    await start();
    await deliver(lastJobId());
    build.mockImplementation(async () => processorFails(422, "model_incomplete", false));
    await start();
    expect((await deliver(lastJobId())).acked).toBe(true);
    const { build: job, solid } = await reload();
    expect(job).toMatchObject({ status: "failed", error: { code: "model_incomplete" } });
    expect(solid?.revision).toBe(1);
    expect(await solidFiles()).toHaveLength(1);
  });

  it.each([
    ["a wrong summary", () => built(FILE, { ...SOLID, groups: "many" })],
    ["formats that do not fill the file", () => built(GLB)],
    ["no summary", async () => new Response(FILE)],
    ["a wrong hash", () => built(FILE, SOLID, "0".repeat(64))],
  ])("stores nothing after %s", async (_, answer) => {
    build.mockImplementation(answer);
    await start();
    expect((await deliver(lastJobId())).retried).toBeDefined();
    await deliver(lastJobId(), MAX_DELIVERIES);
    const { build: job, solid } = await reload();
    expect(job?.status).toBe("failed");
    expect(solid).toBeNull();
    expect(await solidFiles()).toEqual([]);
  });

  it("can be started again when the queue is not available", async () => {
    send.mockRejectedValueOnce(new Error("queue down"));
    expect(await errorCode(await start())).toBe("enqueue_failed");
    expect((await reload()).build?.status).toBe("failed");
    expect((await start()).status).toBe(202);
  });

  it("leaves nothing behind when the project is deleted meanwhile", async () => {
    build.mockImplementation(async () => {
      await client.request("DELETE", path());
      return built();
    });
    await start();
    expect((await deliver(lastJobId())).acked).toBe(true);
    expect(await solidFiles()).toEqual([]);
  });

  it("belongs to one drawing", async () => {
    await start();
    await deliver(lastJobId());
    await client.upload(project.id);
    expect(await reload()).toMatchObject({ build: null, solid: null });
    expect((await client.request("GET", path("/solid"))).status).toBe(404);
  });
});

describe("the 3D file", () => {
  it("is sent as it was stored, and only again when it changed", async () => {
    expect((await client.request("GET", path("/solid"))).status).toBe(404);
    await start();
    await deliver(lastJobId());
    const response = await client.request("GET", path("/solid"));
    expect(await response.text()).toBe(GLB);
    expect(response.headers.get("Content-Type")).toBe("model/gltf-binary");
    expect(response.headers.get("Cache-Control")).toBe("private, no-cache");
    expect(response.headers.get("Content-Disposition")).toBeNull();
    const again = await client.request("GET", path("/solid"), {
      headers: { "If-None-Match": response.headers.get("ETag") ?? "" },
    });
    expect(again.status).toBe(304);
    const download = await client.request("GET", path("/solid?download"));
    expect(download.headers.get("Content-Disposition")).toContain('filename="plan.glb"');
    await download.body?.cancel();
  });

  it.each([
    ["glb", GLB, "model/gltf-binary", "plan.glb"],
    ["dae", DAE, "model/vnd.collada+xml", "plan.dae"],
    ["obj", OBJ, "application/zip", "plan-obj.zip"],
  ])("can be downloaded as %s", async (format, content, type, name) => {
    await start();
    await deliver(lastJobId());
    const response = await client.request("GET", path(`/solid?format=${format}&download`));
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(type);
    expect(response.headers.get("Content-Length")).toBe(String(bytes(content)));
    expect(response.headers.get("Content-Disposition")).toContain(`filename="${name}"`);
    expect(await response.text()).toBe(content);
    const again = await client.request("GET", path(`/solid?format=${format}`), {
      headers: { "If-None-Match": response.headers.get("ETag") ?? "" },
    });
    expect(again.status).toBe(304);
  });

  it("is only there in the formats it was stored in", async () => {
    build.mockImplementation(() =>
      built(GLB, { ...SOLID, files: [{ format: "glb", size: bytes(GLB) }] }),
    );
    await start();
    await deliver(lastJobId());
    const missing = await client.request("GET", path("/solid?format=dae"));
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain("Create the 3D model again");
    const unknown = await client.request("GET", path("/solid?format=skp"));
    expect(unknown.status).toBe(400);
    expect(await errorCode(unknown)).toBe("bad_request");
  });

  it("of an earlier version stays available as GLB", async () => {
    build.mockImplementation(() =>
      built(GLB, { ...SOLID, files: [{ format: "glb", size: bytes(GLB) }] }),
    );
    await start();
    await deliver(lastJobId());
    const { files: _, ...before } = { ...SOLID, schema_version: "1.0.0" };
    await env.DB.prepare("UPDATE solids SET summary = ?").bind(JSON.stringify(before)).run();
    const migration = env.TEST_MIGRATIONS.find(({ name }) => name.startsWith("0004"));
    for (const query of migration?.queries ?? []) await env.DB.prepare(query).run();
    expect((await reload()).solid?.summary).toEqual({
      ...SOLID,
      files: [{ format: "glb", size: bytes(GLB) }],
    });
    expect(await (await client.request("GET", path("/solid"))).text()).toBe(GLB);
  });

  it("is private", async () => {
    await start();
    await deliver(lastJobId());
    const stranger = await Client.create();
    expect((await stranger.request("GET", path("/solid"))).status).toBe(404);
    expect((await stranger.request("POST", path("/solid"))).status).toBe(404);
    expect((await new Client().request("GET", path("/solid"))).status).toBe(401);
  });
});
