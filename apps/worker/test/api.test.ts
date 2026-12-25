import { type Project, type ProjectListItem, projectListSchema, projectSchema } from "@planform/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { network } from "../src/services/limits";
import { MAX_PROJECTS_PER_USER } from "../src/services/projects";
import { Client, DXF, ORIGIN, env, errorCode, lastJobId, send } from "./helpers";

beforeEach(() => {
  send.mockReset().mockResolvedValue(undefined);
});

describe("sessions", () => {
  it("sets a protected cookie and stores only its hash", async () => {
    const response = await new Client().request("POST", "/session");
    const cookie = response.headers.get("Set-Cookie") ?? "";
    expect(cookie).toMatch(/^planform_session=[0-9a-f]{64};/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    const token = cookie.slice("planform_session=".length, "planform_session=".length + 64);
    const row = await env.DB.prepare("SELECT 1 FROM sessions WHERE token_hash = ?").bind(token).first();
    expect(row).toBeNull();
  });

  it("marks the cookie Secure outside development", async () => {
    const response = await new Client().request("POST", "/session", {
      env: { ...env, ENVIRONMENT: "production" },
    });
    expect(response.headers.get("Set-Cookie")).toContain("Secure");
  });

  it("keeps the same user when renewed", async () => {
    const client = await Client.create();
    const project = await client.createProject();
    await client.request("POST", "/session");
    expect((await client.request("GET", `/projects/${project.id}`)).status).toBe(200);
  });

  it("refuses requests without a valid session", async () => {
    const stranger = new Client();
    expect(await errorCode(await stranger.request("GET", "/projects"))).toBe("unauthenticated");
    stranger.cookie = `planform_session=${"0".repeat(64)}`;
    expect((await stranger.request("GET", "/projects")).status).toBe(401);
  });

  it("refuses expired sessions", async () => {
    const client = await Client.create();
    await env.DB.prepare("UPDATE sessions SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    expect((await client.request("GET", "/projects")).status).toBe(401);
  });

  it("refuses writes from other sites", async () => {
    const client = await Client.create();
    const response = await client.request("POST", "/projects", {
      body: '{"name":"x"}',
      headers: { Origin: "https://evil.example" },
    });
    expect(response.status).toBe(403);
  });

  it("accepts writes from its own address, and from no other in production", async () => {
    const client = await Client.create();
    const create = (Origin: string) =>
      client.request("POST", "/projects", {
        body: '{"name":"x"}',
        headers: { Origin },
        env: { ...env, APP_ORIGINS: undefined, ENVIRONMENT: "production" },
      });
    expect((await create("http://api.test")).status).toBe(201);
    expect((await create(ORIGIN)).status).toBe(403);
  });
});

describe("limits", () => {
  /** Lets each address through a number of times. */
  function limited(times: number) {
    const seen = new Map<string, number>();
    const limit = vi.fn(async ({ key }: RateLimitOptions) => {
      seen.set(key, (seen.get(key) ?? 0) + 1);
      return { success: seen.get(key)! <= times };
    });
    return { limit, env: { ...env, WORK_LIMIT: { limit }, ENVIRONMENT: "production" } };
  }

  it("slows down an address that starts too much work", async () => {
    const client = await Client.create();
    const project = await client.createProject();
    const from = (address: string, method: string, path: string, setup: ReturnType<typeof limited>) =>
      client.request(method, path, {
        body: method === "PUT" ? DXF : '{"user_roles":{"layers":{},"blocks":{}}}',
        headers: { "CF-Connecting-IP": address, "X-Filename": "plan.dxf" },
        env: setup.env,
      });
    for (const [method, path] of [
      ["PUT", "drawing"],
      ["POST", "drawing/parse"],
      ["POST", "detection"],
      ["POST", "solid"],
    ] as const) {
      const setup = limited(1);
      const route = `/projects/${project.id}/${path}`;
      expect((await from("192.0.2.1", method, route, setup)).status, path).not.toBe(429);
      expect((await from("192.0.2.1", method, route, setup)).status, path).toBe(429);
      expect((await from("192.0.2.2", method, route, setup)).status, path).not.toBe(429);
    }
  });

  it("limits new sessions but not the renewal of one", async () => {
    const setup = limited(1);
    const headers = { "CF-Connecting-IP": "192.0.2.1" };
    const client = new Client();
    const response = await client.request("POST", "/session", { headers, env: setup.env });
    client.cookie = response.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    expect((await client.request("POST", "/session", { headers, env: setup.env })).status).toBe(204);
    const other = await new Client().request("POST", "/session", { headers, env: setup.env });
    expect(await errorCode(other)).toBe("too_many_requests");
  });

  it("treats the IPv6 addresses of one connection as one", () => {
    expect(network("192.0.2.1")).toBe("192.0.2.1");
    expect(network("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2");
    expect(network("2001:db8:1:2::9")).toBe("2001:db8:1:2");
    expect(network("2001:db8::9")).toBe("2001:db8:0:0");
    expect(network("::1")).toBe("0:0:0:0");
  });

  it("refuses drawings when the storage for all users is full, and stores nothing", async () => {
    const client = await Client.create();
    const project = await client.createProject();
    const { stored } = (await env.DB.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS stored FROM drawings").first<{ stored: number }>())!;
    const upload = (room: number) =>
      client.request("PUT", `/projects/${project.id}/drawing`, {
        body: DXF,
        headers: { "X-Filename": "plan.dxf" },
        env: { ...env, MAX_STORED_BYTES: String(stored + room) },
      });
    expect(await errorCode(await upload(DXF.length - 1))).toBe("limit_reached");
    expect((await env.FILES.list({ prefix: `projects/${project.id}` })).objects).toHaveLength(0);
    expect((await upload(DXF.length)).status).toBe(202);
  });
});

describe("projects", () => {
  it("creates, lists, renames and deletes", async () => {
    const client = await Client.create();
    const project = projectSchema.parse(await client.createProject("  Beach house "));
    expect(project).toMatchObject({ name: "Beach house", drawing: null, job: null });

    const renamed = await client.json("PATCH", `/projects/${project.id}`, { name: "Lake house" });
    expect(renamed.name).toBe("Lake house");
    const { projects } = projectListSchema.parse(await client.json("GET", "/projects"));
    expect(projects.map((item) => item.name)).toEqual(["Lake house"]);

    expect((await client.request("DELETE", `/projects/${project.id}`)).status).toBe(204);
    expect((await client.request("GET", `/projects/${project.id}`)).status).toBe(404);
  });

  it.each([['{"name":""}'], ['{"name":"   "}'], ["{}"], ["not json"], [`{"name":"${"x".repeat(121)}"}`]])(
    "refuses %s",
    async (body) => {
      const client = await Client.create();
      expect(await errorCode(await client.request("POST", "/projects", { body }))).toBe("bad_request");
    },
  );

  it("refuses an oversized body without reading it", async () => {
    const client = await Client.create();
    const body = JSON.stringify({ name: "x".repeat(20_000) });
    expect((await client.request("POST", "/projects", { body })).status).toBe(400);
  });

  it("limits the number of projects", async () => {
    const client = await Client.create();
    const { id } = await client.createProject();
    const user = await env.DB.prepare("SELECT user_id FROM projects WHERE id = ?").bind(id).first("user_id");
    const insert = env.DB.prepare(
      "INSERT INTO projects (id, user_id, name, created_at, updated_at) VALUES (?, ?, 'x', '', '')",
    );
    await env.DB.batch(
      Array.from({ length: MAX_PROJECTS_PER_USER - 1 }, () => insert.bind(crypto.randomUUID(), user)),
    );
    const response = await client.request("POST", "/projects", { body: '{"name":"one more"}' });
    expect(await errorCode(response)).toBe("limit_reached");
  });

  it("hides every route of a project from other users", async () => {
    const owner = await Client.create();
    const { id } = await owner.createProject();
    await owner.upload(id);
    const other = await Client.create();
    const body = '{"name":"mine now","unit":"mm"}';
    for (const [method, path, init] of [
      ["GET", ""],
      ["PATCH", "", { body }],
      ["DELETE", ""],
      ["PUT", "/drawing", { body: DXF, headers: { "X-Filename": "a.dxf" } }],
      ["POST", "/drawing/parse"],
      ["PUT", "/drawing/unit", { body }],
      ["GET", "/drawing/source"],
      ["GET", "/drawing/ir"],
    ] as const) {
      const response = await other.request(method, `/projects/${id}${path}`, init ?? {});
      expect(response.status, `${method} ${path}`).toBe(404);
    }
    const { projects } = await other.json<{ projects: ProjectListItem[] }>("GET", "/projects");
    expect(projects).toEqual([]);
    expect((await owner.request("GET", `/projects/${id}/drawing/source`)).status).toBe(200);
  });
});

describe("upload", () => {
  let client: Client;
  let project: Project;
  beforeEach(async () => {
    client = await Client.create();
    project = await client.createProject();
  });

  it("stores the file, records its hash and queues a job", async () => {
    const response = await client.upload(project.id, DXF, "Erdgeschoß plan.DXF");
    expect(response.status).toBe(202);
    const { drawing, job } = projectSchema.parse(await response.json());
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(DXF));
    const sha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    expect(drawing).toMatchObject({ filename: "Erdgeschoß plan.DXF", size_bytes: DXF.length, sha256 });
    expect(job).toMatchObject({ status: "queued", attempts: 0 });
    expect(lastJobId()).toBe(job?.id);

    const source = await client.request("GET", `/projects/${project.id}/drawing/source`);
    expect(await source.text()).toBe(DXF);
    expect(source.headers.get("Content-Disposition")).toBe(
      `attachment; filename="Erdgescho_ plan.DXF"; filename*=UTF-8''Erdgescho%C3%9F%20plan.DXF`,
    );
    expect(source.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("does not reveal storage keys", async () => {
    const text = await (await client.upload(project.id)).text();
    expect(text).not.toContain("source.dxf");
    expect(text).not.toContain("_key");
  });

  it("streams a file made of many chunks", async () => {
    const content = `${DXF}${"999\nfiller\n".repeat(60_000)}`;
    const response = await client.upload(project.id, content);
    expect(response.status).toBe(202);
    const source = await client.request("GET", `/projects/${project.id}/drawing/source`);
    expect((await source.text()).length).toBe(content.length);
  });

  it.each([
    ["plan.pdf", DXF, "unsupported_extension"],
    ["plan", DXF, "unsupported_extension"],
    ["plan.dwg", "AC1032\0\0", "dwg_not_supported"],
    ["renamed.dxf", "AC1032\0\0", "dwg_not_supported"],
    ["fake.dxf", "%PDF-1.7", "not_a_dxf"],
    ["empty.dxf", "", "file_empty"],
    ["huge.dxf", DXF + " ".repeat(1_048_576), "file_too_large"],
  ])("refuses %s", async (filename, content, code) => {
    const response = await client.upload(project.id, content, filename);
    expect(await errorCode(response)).toBe(code);
    expect(send).not.toHaveBeenCalled();
    expect((await env.FILES.list({ prefix: `projects/${project.id}` })).objects).toEqual([]);
    expect((await client.json("GET", `/projects/${project.id}`)).drawing).toBeNull();
  });

  it.each([
    ["shorter", 10],
    ["longer", -10],
  ])("leaves nothing behind when the body is %s than announced", async (_, difference) => {
    const response = await client.upload(project.id, DXF, "plan.dxf", {
      "Content-Length": String(DXF.length + difference),
    });
    expect(await errorCode(response)).toBe("upload_incomplete");
    expect((await env.FILES.list({ prefix: `projects/${project.id}` })).objects).toEqual([]);
  });

  it("needs a file name, and strips paths from it", async () => {
    const missing = await client.request("PUT", `/projects/${project.id}/drawing`, { body: DXF });
    expect(await errorCode(missing)).toBe("bad_request");
    const response = await client.upload(project.id, DXF, "..\\..\\clients/secret/plan.dxf");
    expect((await response.json<Project>()).drawing?.filename).toBe("plan.dxf");
  });

  it("fails the job, and allows another try, when the queue is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    send.mockRejectedValueOnce(new Error("queue down"));
    expect(await errorCode(await client.upload(project.id))).toBe("enqueue_failed");
    const failed = await client.json("GET", `/projects/${project.id}`);
    expect(failed.job).toMatchObject({ status: "failed", error: { code: "enqueue_failed" } });
    const retried = await client.json("POST", `/projects/${project.id}/drawing/parse`);
    expect(retried.job?.status).toBe("queued");
  });

  it("does not start a second job while one is active", async () => {
    await client.upload(project.id);
    const response = await client.request("POST", `/projects/${project.id}/drawing/parse`);
    expect(await errorCode(response)).toBe("conflict");
  });

  it("replaces the drawing on a second upload", async () => {
    await client.upload(project.id, DXF, "first.dxf");
    const response = await client.upload(project.id, DXF, "second.dxf");
    expect((await response.json<Project>()).drawing?.filename).toBe("second.dxf");
  });

  it("stores the confirmed unit", async () => {
    await client.upload(project.id);
    const path = `/projects/${project.id}/drawing/unit`;
    expect((await client.json("PUT", path, { unit: "cm" })).drawing?.confirmed_unit).toBe("cm");
    const invalid = await client.request("PUT", path, { body: '{"unit":"parsec"}' });
    expect(invalid.status).toBe(400);
  });

  it("deletes the files with the project", async () => {
    await client.upload(project.id, DXF, "first.dxf");
    await client.upload(project.id, DXF, "second.dxf");
    await client.request("DELETE", `/projects/${project.id}`);
    expect((await env.FILES.list({ prefix: `projects/${project.id}` })).objects).toEqual([]);
    const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM drawings WHERE project_id = ?")
      .bind(project.id)
      .first("n");
    expect(left).toBe(0);
  });
});

it("answers unknown addresses with JSON", async () => {
  expect(await errorCode(await new Client().request("GET", "/nothing"))).toBe("not_found");
});
