import { applyD1Migrations } from "cloudflare:test";
import {
  type ModelDocument,
  type Project,
  type RoleQuestion,
  configSchema,
  modelDocumentSchema,
  projectSchema,
  signRequest,
} from "@planform/shared";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_DELIVERIES } from "../src/queues/jobs";
import { pickAnswers } from "../src/services/ai-roles";
import {
  Client,
  RESOLUTION,
  SUMMARY,
  buildingModel,
  deliver,
  detection,
  env,
  errorCode,
  lastJobId,
  parsed,
  processorFails,
  send,
  sha256,
} from "./helpers";

const IR = '{"entities":["é"]}';
const AI_KEY = "test-key-of-the-ai";

/** One handler per address, so each test only says what is special about it. */
const answers = {
  parse: vi.fn<() => Promise<Response>>(),
  detect: vi.fn<(options: Record<string, unknown>) => Response | Promise<Response>>(),
  resolve: vi.fn<(model: unknown) => Response>(),
  ai: vi.fn<(request: { body: string; headers: Headers }) => Response>(),
};
const calls: { path: string; body: string; headers: Headers }[] = [];

let client: Client;
let project: Project;
let errorLog: MockInstance<typeof console.error>;
const path = (rest = "") => `/projects/${project.id}${rest}`;
const reload = async () => projectSchema.parse(await client.json("GET", path()));
const getModel = async () =>
  modelDocumentSchema.parse(await client.json<ModelDocument>("GET", path("/model")));
const save = (revision: number, model: unknown = buildingModel(2)) =>
  client.request("PUT", path("/model"), { body: JSON.stringify({ revision, model }) });
const storedFiles = async () =>
  (await env.FILES.list({ prefix: `projects/${project.id}/` })).objects.map((object) =>
    object.key.replace(/^.*\/(\w+)[-.].*$/, "$1"),
  );

const question = (id: string, name: string, kind: RoleQuestion["kind"] = "layer"): RoleQuestion => ({
  id,
  kind,
  name,
  count: 3,
  contents: { line: 3 },
  size_m: null,
});
const completion = (content: unknown, finish_reason = "stop") =>
  Response.json({
    choices: [
      {
        finish_reason,
        message: { content: typeof content === "string" ? content : JSON.stringify(content) },
      },
    ],
  });

beforeEach(async () => {
  send.mockReset().mockResolvedValue(undefined);
  calls.length = 0;
  answers.parse.mockReset().mockImplementation(() => parsed(IR));
  answers.detect.mockReset().mockImplementation(() => Response.json(detection()));
  answers.resolve.mockReset().mockImplementation(() => Response.json(RESOLUTION));
  answers.ai.mockReset().mockImplementation(() => completion({ answers: [] }));
  vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit) => {
    const url = new URL(input);
    const call = {
      path: url.pathname,
      body: await new Response(init.body).text(),
      headers: new Headers(init.headers),
    };
    calls.push(call);
    if (url.host === "api.deepseek.com") return answers.ai(call);
    if (call.path === "/v1/parse") return answers.parse();
    if (call.path === "/v1/resolve") return answers.resolve(JSON.parse(call.body));
    const length = Number(call.headers.get("X-Options-Length"));
    const bytes = new TextEncoder().encode(call.body);
    return answers.detect(JSON.parse(new TextDecoder().decode(bytes.slice(0, length))));
  });
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("scheduler", { wait: async () => {} });
  client = await Client.create();
  project = await client.createProject();
  await client.upload(project.id);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (env as { AI_API_KEY?: string }).AI_API_KEY;
});

/** Reads the drawing and then detects, as the queue does. */
async function runBoth() {
  await deliver(lastJobId());
  return deliver(lastJobId());
}

describe("detection", () => {
  it("is never missed by someone who asks for the project at the moment the parse ends", async () => {
    const parse = lastJobId();
    let ended = false;
    const DB = new Proxy(env.DB, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        if (key !== "batch") return value.bind(target);
        return async (statements: D1PreparedStatement[]) => {
          if (!ended) {
            ended = true;
            await deliver(parse);
          }
          return target.batch(statements);
        };
      },
    });
    const response = await client.request("GET", path(), { env: { ...env, DB } });
    const { job } = projectSchema.parse(await response.json());
    expect(ended).toBe(true);
    // A parse that has ended, and nothing after it, would mean that there is nothing to wait for.
    expect(job).toMatchObject({ type: "detect", status: "queued" });
  });

  it("follows the parse and stores the model", async () => {
    await runBoth();
    const loaded = await reload();
    expect(loaded.job).toMatchObject({ type: "detect", status: "succeeded", error: null });
    expect(loaded.job?.events.at(-1)?.message).toBe("Found 1 wall, 1 door, 0 windows, 0 room names.");
    expect(loaded.model).toMatchObject({ revision: 1, edited: false });
    expect(await getModel()).toEqual({
      revision: 1,
      edited: false,
      ...detection(),
      ai: { status: "not_needed", asked: 0, answered: 0 },
    });
  });

  it("sends signed options followed by the drawing", async () => {
    await runBoth();
    const call = calls.find((item) => item.path === "/v1/detect");
    const options = '{"unit":"mm","user_roles":{"layers":{},"blocks":{}},"ai_roles":{"layers":{},"blocks":{}}}';
    expect(call?.body).toBe(options + IR);
    expect(call?.headers.get("X-Signature")).toBe(
      await signRequest(env.CAD_PROCESSOR_SECRET, {
        timestamp: call?.headers.get("X-Timestamp") ?? "",
        method: "POST",
        path: "/v1/detect",
        contentSha256: await sha256(IR),
        optionsSha256: await sha256(options),
      }),
    );
  });

  it("waits until an uncertain unit is confirmed", async () => {
    const units = { ...SUMMARY.units, value: "mm" as const, needs_confirmation: true };
    answers.parse.mockImplementation(() => parsed(IR, { ...SUMMARY, units }));
    await deliver(lastJobId());
    expect((await reload()).job).toMatchObject({ type: "parse", status: "succeeded" });
    expect(await errorCode(await client.request("GET", path("/model")))).toBe("not_found");
    const roles = { user_roles: { layers: {}, blocks: {} } };
    const early = await client.request("POST", path("/detection"), { body: JSON.stringify(roles) });
    expect(await errorCode(early)).toBe("conflict");

    const { job } = await client.json("PUT", path("/drawing/unit"), { unit: "cm" });
    expect(job).toMatchObject({ type: "detect", status: "queued" });
    await deliver(lastJobId());
    expect(answers.detect).toHaveBeenCalledWith(expect.objectContaining({ unit: "cm" }));
  });

  it("uses a unit that was confirmed while the file was still being read", async () => {
    await client.json("PUT", path("/drawing/unit"), { unit: "in" });
    await runBoth();
    expect(answers.detect).toHaveBeenCalledWith(expect.objectContaining({ unit: "in" }));
  });

  it("starts again when the unit changes, but not when it is only confirmed", async () => {
    await runBoth();
    send.mockClear();
    await client.json("PUT", path("/drawing/unit"), { unit: "mm" });
    expect(send).not.toHaveBeenCalled();
    await client.json("PUT", path("/drawing/unit"), { unit: "m" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("starts again with what the user says about layers", async () => {
    await runBoth();
    const user_roles = { layers: { "X-17": "wall" }, blocks: { B1: "other" } };
    const { drawing } = await client.json("POST", path("/detection"), { user_roles });
    expect(drawing?.user_roles).toEqual(user_roles);
    const twice = await client.request("POST", path("/detection"), {
      body: JSON.stringify({ user_roles }),
    });
    expect(await errorCode(twice)).toBe("conflict");
    await deliver(lastJobId());
    expect(answers.detect).toHaveBeenLastCalledWith(expect.objectContaining({ user_roles }));
    expect((await reload()).model).toMatchObject({ revision: 2, edited: false });
    expect((await storedFiles()).sort()).toEqual(["ir", "model", "report", "source"]);

    const wrong = await client.request("POST", path("/detection"), {
      body: '{"user_roles":{"layers":{"A":"castle"},"blocks":{}}}',
    });
    expect(await errorCode(wrong)).toBe("bad_request");
  });

  it("fails with the reason, and keeps the drawing", async () => {
    answers.detect.mockImplementation(() => processorFails(422, "too_complex", false));
    await runBoth();
    const { job, drawing, model } = await reload();
    expect(job).toMatchObject({ type: "detect", status: "failed", error: { code: "too_complex" } });
    expect(drawing?.summary).toEqual(SUMMARY);
    expect(model).toBeNull();
  });

  it("does not store an answer that breaks the contract", async () => {
    const broken = detection();
    broken.model.openings = broken.model.openings.map((item) => ({ ...item, wall_id: "gone" }));
    answers.detect.mockImplementation(() => Response.json(broken));
    expect((await runBoth()).retried).toBeDefined();
    await deliver(lastJobId(), MAX_DELIVERIES);
    expect((await reload()).job?.error?.code).toBe("processor_error");
  });

  it("stores nothing when the project is deleted meanwhile", async () => {
    answers.detect.mockImplementation(async () => {
      await client.request("DELETE", path());
      return Response.json(detection());
    });
    expect((await runBoth()).acked).toBe(true);
    expect(await storedFiles()).toEqual([]);
  });
});

describe("saving", () => {
  beforeEach(async () => {
    await runBoth();
  });

  it("stores the change with a new resolution", async () => {
    const issue = {
      code: "wall_end_loose",
      severity: "warning",
      message: "A wall ends in the open.",
      element_ids: ["w1"],
      location: null,
    } as const;
    answers.resolve.mockImplementation(() => Response.json({ ...RESOLUTION, issues: [issue] }));
    const response = await save(1);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      revision: 2,
      resolution: { ...RESOLUTION, issues: [issue] },
    });
    expect(answers.resolve).toHaveBeenCalledWith(buildingModel(2));
    const stored = await getModel();
    expect(stored).toMatchObject({ revision: 2, edited: true });
    expect(stored.model).toEqual(buildingModel(2));
    expect((await reload()).model).toMatchObject({ revision: 2, edited: true });
    expect((await storedFiles()).sort()).toEqual(["ir", "model", "report", "source"]);
  });

  it("refuses to overwrite a newer revision", async () => {
    expect((await save(1)).status).toBe(200);
    const late = await save(1, buildingModel(3));
    expect(late.status).toBe(409);
    expect((await getModel()).model.walls).toHaveLength(2);
  });

  it("lets only one of two simultaneous saves win", async () => {
    const statuses = (await Promise.all([save(1), save(1, buildingModel(3))])).map((r) => r.status);
    expect(statuses.sort()).toEqual([200, 409]);
    expect((await storedFiles()).sort()).toEqual(["ir", "model", "report", "source"]);
  });

  it("waits for a busy processor, but not forever", async () => {
    answers.resolve.mockImplementationOnce(() => processorFails(503, "processor_busy", true));
    expect((await save(1)).status).toBe(200);
    answers.resolve.mockImplementation(() => processorFails(503, "processor_busy", true));
    expect(await errorCode(await save(2))).toBe("processor_busy");
    expect((await getModel()).revision).toBe(2);
  });

  it("refuses models that make no sense", async () => {
    const door = buildingModel().openings[0];
    const wall = buildingModel().walls[0];
    for (const model of [
      { ...buildingModel(), openings: [{ ...door, wall_id: "w9" }] },
      { ...buildingModel(2), walls: [wall, wall] },
      { ...buildingModel(), walls: [{ ...wall, end: wall?.start }] },
      { ...buildingModel(), walls: [{ ...wall, thickness: -1 }] },
      { ...buildingModel(), walls: [{ ...wall, start: [null, 0] }] },
      { ...buildingModel(), unit: "m" },
      {},
    ]) {
      expect(await errorCode(await save(1, model))).toBe("bad_request");
    }
    expect(answers.resolve).not.toHaveBeenCalled();
  });

  it("is refused while the drawing is being processed", async () => {
    await client.json("POST", path("/detection"), { user_roles: { layers: {}, blocks: {} } });
    expect(await errorCode(await save(1))).toBe("conflict");
  });

  it("keeps models private", async () => {
    const stranger = await Client.create();
    expect((await stranger.request("GET", path("/model"))).status).toBe(404);
    const body = JSON.stringify({ revision: 1, model: buildingModel() });
    expect((await stranger.request("PUT", path("/model"), { body })).status).toBe(404);
    expect((await new Client().request("GET", path("/model"))).status).toBe(401);
  });
});

describe("AI", () => {
  const questions = [question("q1", "X-17"), question("q2", "B-9", "block")];
  const reply = {
    answers: [
      { id: "q1", role: "wall", confidence: 0.9 },
      { id: "q2", role: "furniture", confidence: 0.8 },
    ],
  };
  const roles = { layers: { "X-17": "wall" }, blocks: { "B-9": "furniture" } };

  beforeEach(() => {
    (env as { AI_API_KEY?: string }).AI_API_KEY = AI_KEY;
    answers.detect.mockImplementation((options) => {
      const known = Object.keys((options.ai_roles as typeof roles).layers).length > 0;
      return Response.json(detection({ questions: known ? [] : questions }));
    });
    answers.ai.mockImplementation(() => completion(reply));
  });

  it("is asked for names only, and its answers are used", async () => {
    await runBoth();
    const request = calls.find((call) => call.path === "/chat/completions");
    expect(request?.headers.get("Authorization")).toBe(`Bearer ${AI_KEY}`);
    const body = JSON.parse(request?.body ?? "{}");
    expect(body).toMatchObject({
      model: "deepseek-flash",
      response_format: { type: "json_object" },
      thinking: { type: "disabled" },
    });
    expect(JSON.parse(body.messages[1].content)).toEqual(questions);
    expect(answers.detect).toHaveBeenLastCalledWith(expect.objectContaining({ ai_roles: roles }));
    expect((await getModel()).ai).toEqual({ status: "used", asked: 2, answered: 2 });

    // The answers are kept, so the next detection does not ask again.
    await client.json("POST", path("/detection"), { user_roles: { layers: {}, blocks: {} } });
    await deliver(lastJobId());
    expect(answers.ai).toHaveBeenCalledTimes(1);
    expect((await getModel()).ai.status).toBe("used");
  });

  it("is not asked without a key", async () => {
    delete (env as { AI_API_KEY?: string }).AI_API_KEY;
    await runBoth();
    expect(answers.ai).not.toHaveBeenCalled();
    const stored = await getModel();
    expect(stored.ai.status).toBe("not_configured");
    expect(stored.questions).toEqual(questions);
  });

  it.each([
    ["an error", () => new Response("no", { status: 500 }), 3],
    ["too many requests", () => new Response("no", { status: 429 }), 3],
    ["a refused key", () => new Response("no", { status: 401 }), 1],
    ["blanks", () => completion("   \n"), 3],
    ["prose", () => completion("X-17 holds walls."), 3],
    ["a cut-off answer", () => completion('{"answers":[', "length"), 1],
  ])("does without it after %s", async (_, answer, tries) => {
    answers.ai.mockImplementation(answer);
    await runBoth();
    expect(answers.ai).toHaveBeenCalledTimes(tries);
    const { job } = await reload();
    expect(job?.status).toBe("succeeded");
    expect(job?.events.map((event) => event.message)).toContain(
      "The AI could not be reached. The result is based on rules only.",
    );
    const stored = await getModel();
    expect(stored.ai).toEqual({ status: "failed", asked: 2, answered: 0 });
    expect(stored.questions).toEqual(questions);
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain(AI_KEY);
  });

  it("is overruled when its names make the walls disappear", async () => {
    answers.detect.mockImplementation((options) => {
      const known = Object.keys((options.ai_roles as typeof roles).layers).length > 0;
      return Response.json(detection({ questions, model: buildingModel(known ? 0 : 4) }));
    });
    await runBoth();
    const stored = await getModel();
    expect(stored.model.walls).toHaveLength(4);
    expect(stored.ai.status).toBe("rejected");
  });

  it("tells the browser where names are sent", async () => {
    const config = configSchema.parse(await client.json("GET", "/config"));
    expect(config.ai_host).toBe("api.deepseek.com");
    expect(JSON.stringify(config)).not.toContain(AI_KEY);
  });

  it("can only answer what was asked", () => {
    const picked = pickAnswers(questions, [
      { id: "q1", role: "wall", confidence: 0.9 },
      { id: "q1", role: "door", confidence: 1 }, // twice
      { id: "q2", role: "castle", confidence: 1 }, // no such role
      { id: "q3", role: "wall", confidence: 1 }, // never asked
      { id: "q2", role: "wall", confidence: 0.3 }, // not sure
      { id: "q2", role: "wall", confidence: 7 },
      { id: "q2", role: "unknown", confidence: 1 },
      { id: "q2", role: "wall", start: [0, 0] },
      null,
      "q2",
    ]);
    expect(picked).toEqual({ layers: { "X-17": "wall" }, blocks: {} });
  });
});

it("keeps old jobs and their log when the database is upgraded", async () => {
  const [first, ...later] = env.TEST_MIGRATIONS;
  const tables = [
    "solids",
    "models",
    "job_events",
    "jobs",
    "drawings",
    "projects",
    "sessions",
    "users",
  ];
  await env.DB.batch(
    [...tables, "d1_migrations"].map((name) => env.DB.prepare(`DROP TABLE IF EXISTS ${name}`)),
  );
  await applyD1Migrations(env.DB, first ? [first] : []);
  await env.DB.batch(
    [
      "INSERT INTO users VALUES ('u', 'now')",
      "INSERT INTO projects VALUES ('p', 'u', 'Old', 'd', 'j', 'now', 'now')",
      `INSERT INTO drawings (id, project_id, filename, format, size_bytes, sha256, source_key, uploaded_at)
       VALUES ('d', 'p', 'a.dxf', 'dxf', 1, 'x', 'k', 'now')`,
      "INSERT INTO jobs (id, drawing_id, type, status, created_at) VALUES ('j', 'd', 'parse', 'succeeded', 'now')",
      "INSERT INTO job_events (job_id, at, level, message) VALUES ('j', 'now', 'info', 'Read.')",
    ].map((sql) => env.DB.prepare(sql)),
  );
  await applyD1Migrations(env.DB, [...(first ? [first] : []), ...later]);
  const { results } = await env.DB.prepare(
    "SELECT j.type, e.message, d.user_roles FROM jobs j JOIN job_events e ON e.job_id = j.id JOIN drawings d ON d.id = j.drawing_id",
  ).all();
  expect(results).toEqual([
    { type: "parse", message: "Read.", user_roles: '{"layers":{},"blocks":{}}' },
  ]);
  // Deleting a project still deletes its jobs and their log.
  await env.DB.prepare("DELETE FROM projects WHERE id = 'p'").run();
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM job_events").first("n")).toBe(0);
});
