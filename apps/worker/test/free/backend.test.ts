/** The free setup as a whole: Worker, backend, files and jobs. Only the page of the user is a stand-in. */
import { SELF, runInDurableObject } from "cloudflare:test";
import { ENGINE_PING, ENGINE_PONG, ENGINE_STATUS_HEADER, type EngineTask, type Job, type Project, engineTaskSchema } from "@planform/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Backend } from "../../src/backend";
import type { Env } from "../../src/env";
import { DXF, RESOLUTION, SUMMARY, buildingModel, detection, encodeSummary, errorCode, sha256 } from "../helpers";
import { env } from "./helpers";

const ORIGIN = "https://planform.test";
const backend = () => env.BACKEND.getByName("main");

beforeEach(async () => {
  await runInDurableObject(backend(), (instance) => {
    const { services } = instance as unknown as { services: Env };
    services.WORK_LIMIT = { limit: async () => ({ success: true }) };
  });
});

type Answer = (task: EngineTask, request: { text: string; optionsLength: number }) => Promise<Response> | Response;

class Page {
  cookie = "";
  socket?: WebSocket;
  pongs = 0;
  readonly tasks: EngineTask[] = [];

  static async open(): Promise<Page> {
    const page = new Page();
    const response = await page.request("POST", "/session");
    page.cookie = response.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    return page;
  }

  request(method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}): Promise<Response> {
    const all = new Headers({ Origin: ORIGIN, Cookie: this.cookie, ...headers });
    if (typeof body === "string") all.set("Content-Length", String(new TextEncoder().encode(body).length));
    return SELF.fetch(`${ORIGIN}/api${path}`, { method, body, headers: all });
  }

  async json<T = Project>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.request(method, path, body === undefined ? undefined : JSON.stringify(body));
    expect(response.status, `${method} ${path}`).toBeLessThan(300);
    return response.json<T>();
  }

  /** Works for the user, as the real page does with the CAD engine. */
  async connect(answer?: Answer): Promise<void> {
    const response = await this.request("GET", "/engine", undefined, { Upgrade: "websocket" });
    expect(response.status).toBe(101);
    const socket = response.webSocket!;
    socket.accept();
    socket.addEventListener("message", ({ data }) => {
      if (data === ENGINE_PONG) {
        this.pongs++;
        return;
      }
      const task = engineTaskSchema.parse(JSON.parse(String(data)));
      this.tasks.push(task);
      if (answer) void this.work(task, answer);
    });
    this.socket = socket;
  }

  async work(task: EngineTask, answer: Answer): Promise<Response> {
    const request = await this.request("GET", `/engine/tasks/${task.id}`);
    expect(request.status).toBe(200);
    const optionsLength = Number(request.headers.get("X-Options-Length"));
    const response = await answer(task, { text: await request.text(), optionsLength });
    const headers = new Headers(response.headers);
    headers.set(ENGINE_STATUS_HEADER, String(response.status));
    return this.request("POST", `/engine/tasks/${task.id}`, await response.text(), Object.fromEntries(headers));
  }

  /** The project once its last job has got that far. */
  async until(id: string, type: Job["type"], status: Job["status"]): Promise<Project> {
    return vi.waitFor(async () => {
      const project = await this.json("GET", `/projects/${id}`);
      expect(type === "build" ? project.build : project.job).toMatchObject({ type, status });
      return project;
    }, 3000);
  }

  async upload(): Promise<Project> {
    const { id } = await this.json("POST", "/projects", { name: "House" });
    const response = await this.request("PUT", `/projects/${id}/drawing`, DXF, { "X-Filename": "plan.dxf" });
    expect(response.status).toBe(202);
    return response.json<Project>();
  }
}

const IR = `{"entities":["${"ü".repeat(900_000)}"]}`;

/** Does what the CAD engine does, with fixed results. */
const engine: Answer = async ({ path }, { text, optionsLength }) => {
  if (path === "/v1/parse") {
    expect(text).toBe(DXF);
    return new Response(IR, {
      headers: { "X-Summary": encodeSummary(SUMMARY), "X-Content-SHA256": await sha256(IR) },
    });
  }
  if (path === "/v1/detect") {
    expect(JSON.parse(text.slice(0, optionsLength))).toMatchObject({ unit: "mm" });
    expect(text.slice(optionsLength)).toBe(IR);
    return Response.json(detection());
  }
  if (path === "/v1/resolve") return Response.json(RESOLUTION);
  return Response.json({ error: { code: "model_incomplete", message: "Heights are missing.", retryable: false } }, { status: 422 });
};

describe("the free setup", () => {
  it("says that the browser does the work", async () => {
    const page = await Page.open();
    expect(await page.json("GET", "/config")).toMatchObject({ engine: "browser" });
  });

  it("reads a drawing, finds its walls, and checks changes in the browser of the user", async () => {
    const page = await Page.open();
    await page.connect(engine);
    const { id } = await page.upload();
    const project = await page.until(id, "detect", "succeeded");
    expect(project.drawing?.summary).toEqual(SUMMARY);
    const ir = await page.request("GET", `/projects/${id}/drawing/ir`);
    expect(ir.headers.get("ETag")).toBe(`"${await sha256(IR)}"`);
    expect(ir.headers.get("Content-Length")).toBe(String(new TextEncoder().encode(IR).length));
    expect(await ir.text()).toBe(IR);

    const { revision } = await page.json<{ revision: number }>("GET", `/projects/${id}/model`);
    const saved = await page.json("PUT", `/projects/${id}/model`, { revision, model: buildingModel(2) });
    expect(saved).toEqual({ revision: revision + 1, resolution: RESOLUTION });

    // What the engine refuses is shown to the user, and not tried again.
    await page.json("POST", `/projects/${id}/solid`);
    const { build } = await page.until(id, "build", "failed");
    expect(build?.error).toEqual({ code: "model_incomplete", message: "Heights are missing." });
    expect(page.tasks.map(({ path }) => path)).toEqual(["/v1/parse", "/v1/detect", "/v1/resolve", "/v1/build"]);

    expect((await page.request("DELETE", `/projects/${id}`)).status).toBe(204);
    await runInDurableObject(backend(), async (instance: Backend) => {
      const { FILES } = (instance as unknown as { services: Env }).services;
      expect((await FILES.list({ prefix: `projects/${id}` })).objects).toEqual([]);
    });
  });

  it("lets a job wait until the user has a page open", async () => {
    const page = await Page.open();
    const { id } = await page.upload();
    await page.until(id, "parse", "processing");
    await page.connect(engine);
    await page.until(id, "detect", "succeeded");
  });

  it("starts again when the page is closed, but not forever", async () => {
    const page = await Page.open();
    const { id } = await page.upload();
    for (let tries = 1; tries <= 4; tries++) {
      await page.connect();
      await vi.waitFor(() => expect(page.tasks).toHaveLength(tries));
      page.socket?.close(1000, "closed");
      if (tries === 1) {
        await vi.waitFor(async () => {
          const messages = (await page.json("GET", `/projects/${id}`)).job?.events.map(({ message }) => message);
          expect(messages).toContain("Planform was closed or reloaded in the meantime. Trying again now.");
        });
      }
    }
    const { job } = await page.until(id, "parse", "failed");
    expect(job?.error?.code).toBe("processor_unavailable");
  });

  it("goes on with the jobs of a user after a restart", async () => {
    const page = await Page.open();
    const { id } = await page.upload();
    await page.until(id, "parse", "processing");
    await runInDurableObject(backend(), (instance) => {
      // As if this object had just been started: it knows nothing of the job.
      const { running, engines } = instance as unknown as { running: Set<string>; engines: { tasks: Map<string, unknown> } };
      running.clear();
      engines.tasks.clear();
    });
    await page.connect(engine);
    await page.until(id, "detect", "succeeded");
  });

  it("tries again later when an answer breaks the contract", async () => {
    for (const answer of [
      new Response("{}"),
      new Response("{}", { headers: { "X-Summary": encodeSummary({ entity_count: 1 }), "X-Content-SHA256": await sha256("{}") } }),
      new Response("{}", { headers: { "X-Summary": encodeSummary(SUMMARY), "X-Content-SHA256": await sha256("other") } }),
    ]) {
      const page = await Page.open();
      await page.connect(() => answer);
      const { id } = await page.upload();
      await vi.waitFor(async () => {
        const { job } = await page.json("GET", `/projects/${id}`);
        expect(job?.events.at(-1)?.message).toMatch(/Trying again in 5 seconds/);
      });
      expect((await page.request("GET", `/projects/${id}/drawing/ir`)).status).toBe(404);
    }
  });

  it("gives nobody the tasks of someone else", async () => {
    const [owner, other] = [await Page.open(), await Page.open()];
    await other.connect(engine);
    await owner.connect();
    const { id } = await owner.upload();
    await vi.waitFor(() => expect(owner.tasks).toHaveLength(1));
    expect(other.tasks).toEqual([]);
    const [task] = owner.tasks;
    const address = `/engine/tasks/${task!.id}`;
    expect((await other.request("GET", address)).status).toBe(404);
    const forged = await other.request("POST", address, "{}", { [ENGINE_STATUS_HEADER]: "200" });
    expect(forged.status).toBe(404);

    expect((await owner.work(task!, engine)).status).toBe(204);
    await owner.until(id, "detect", "processing");
    // Each task is given out and answered once.
    expect((await owner.request("GET", address)).status).toBe(404);
    expect((await owner.request("POST", address, "{}", { [ENGINE_STATUS_HEADER]: "200" })).status).toBe(404);
  });

  it("refuses connections without a session, from other sites, and by other means", async () => {
    const page = await Page.open();
    const upgrade = { Upgrade: "websocket" };
    expect((await new Page().request("GET", "/engine", undefined, upgrade)).status).toBe(401);
    const foreign = await page.request("GET", "/engine", undefined, { ...upgrade, Origin: "https://evil.example" });
    expect(await errorCode(foreign)).toBe("forbidden_origin");
    expect((await page.request("GET", "/engine")).status).toBe(400);
  });

  it("answers pings, and closes the oldest tab when there are too many", async () => {
    const page = await Page.open();
    await page.connect();
    const first = page.socket!;
    first.send(ENGINE_PING);
    await vi.waitFor(() => expect(page.pongs).toBe(1));

    const closed = new Promise<string>((resolve) => first.addEventListener("close", ({ reason }) => resolve(reason)));
    for (let tab = 0; tab < 8; tab++) await page.connect();
    expect(await closed).toBe("too many tabs");
  });

  it("stores no more than there is room for", async () => {
    const page = await Page.open();
    await page.connect();
    const setLimit = (limit: (used: number) => number) =>
      runInDurableObject(backend(), (instance) => {
        const { services } = instance as unknown as { services: Env };
        services.MAX_STORED_BYTES = String(limit(services.FILES.used!()));
      });
    await setLimit((used) => used + 100_000);
    const { id } = await page.json("POST", "/projects", { name: "House" });
    const refused = await page.request("PUT", `/projects/${id}/drawing`, "0\nSECTION\n".padEnd(200_000), { "X-Filename": "a.dxf" });
    expect(await errorCode(refused)).toBe("limit_reached");

    // What is made from a drawing needs room, too.
    const small = await page.upload();
    await vi.waitFor(() => expect(page.tasks).toHaveLength(1));
    expect(await errorCode(await page.work(page.tasks[0]!, engine))).toBe("limit_reached");
    expect((await page.until(small.id, "parse", "failed")).job?.error?.code).toBe("limit_reached");
    await setLimit(() => 838_860_800);
  });
});
