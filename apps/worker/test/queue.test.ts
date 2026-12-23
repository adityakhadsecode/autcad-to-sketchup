import { type Project, signRequest } from "@planform/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MAX_DELIVERIES } from "../src/queues/jobs";
import {
  Client,
  DXF,
  SUMMARY,
  deliver,
  env,
  lastJobId,
  parsed,
  processorFails,
  send,
  sha256,
} from "./helpers";

const processor = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>();
let client: Client;
let project: Project;

/** With an uncertain unit nothing follows the parse, so its job stays the current one. */
const parsedOnly = () =>
  parsed(undefined, {
    ...SUMMARY,
    units: { ...SUMMARY.units, value: null, source: "unknown", needs_confirmation: true },
  });

const reload = () => client.json("GET", `/projects/${project.id}`);
const storedFiles = async () =>
  (await env.FILES.list({ prefix: `projects/${project.id}` })).objects.map((object) => object.key);

beforeEach(async () => {
  send.mockReset().mockResolvedValue(undefined);
  processor.mockReset();
  vi.stubGlobal("fetch", processor);
  vi.spyOn(console, "error").mockImplementation(() => {});
  client = await Client.create();
  project = await client.createProject();
  await client.upload(project.id);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("sends the signed file and stores the answer", async () => {
  let received = "";
  processor.mockImplementation(async (_url, init) => {
    received = await new Response(init.body).text();
    return parsed('{"entities":["é"]}');
  });
  expect(await deliver(lastJobId())).toMatchObject({ acked: true, retried: undefined });
  expect(received).toBe(DXF);

  const [url, init] = processor.mock.lastCall ?? [];
  const headers = new Headers(init?.headers);
  const { drawing, job } = await reload();
  // The unit is certain, so detection is already waiting.
  expect(job).toMatchObject({ type: "detect", status: "queued" });
  expect(url?.href).toBe("http://processor.test/v1/parse");
  expect(headers.get("X-Content-SHA256")).toBe(drawing?.sha256);
  expect(headers.get("X-Signature")).toBe(
    await signRequest(env.CAD_PROCESSOR_SECRET, {
      timestamp: headers.get("X-Timestamp") ?? "",
      method: "POST",
      path: "/v1/parse",
      contentSha256: drawing?.sha256 ?? "",
    }),
  );
  expect(drawing?.summary).toEqual(SUMMARY);

  const ir = await client.request("GET", `/projects/${project.id}/drawing/ir?download`);
  expect(await ir.text()).toBe('{"entities":["é"]}');
  expect(ir.headers.get("Content-Disposition")).toContain('filename="plan.ir.json"');
  const cached = await client.request("GET", `/projects/${project.id}/drawing/ir`, {
    headers: { "If-None-Match": ir.headers.get("ETag") ?? "" },
  });
  expect(cached.status).toBe(304);
});

it("does not retry a file that can never be read", async () => {
  processor.mockResolvedValue(processorFails(422, "invalid_dxf", false));
  expect(await deliver(lastJobId())).toMatchObject({ acked: true, retried: undefined });
  const { job } = await reload();
  expect(job).toMatchObject({ status: "failed", error: { code: "invalid_dxf" } });
  expect(job?.events.at(-1)).toMatchObject({ level: "error", message: "Failed: invalid_dxf" });
});

it("retries while the processor is unreachable, then gives up", async () => {
  processor.mockRejectedValue(new TypeError("connection refused"));
  const jobId = lastJobId();
  for (let attempt = 1; attempt < MAX_DELIVERIES; attempt++) {
    const result = await deliver(jobId, attempt);
    expect(result.acked).toBe(false);
    expect(result.retried).toBeDefined();
    const { job } = await reload();
    expect(job).toMatchObject({ status: "queued", attempts: attempt, error: null });
    expect(job?.events.at(-1)?.message).toMatch(/Trying again in \d+ seconds/);
  }
  expect((await deliver(jobId, MAX_DELIVERIES)).acked).toBe(true);
  expect((await reload()).job).toMatchObject({
    status: "failed",
    attempts: MAX_DELIVERIES,
    error: { code: "processor_unavailable" },
  });
});

it("recovers when a retry succeeds", async () => {
  processor.mockResolvedValueOnce(processorFails(503, "processor_busy", true));
  await deliver(lastJobId(), 1);
  processor.mockResolvedValueOnce(await parsedOnly());
  await deliver(lastJobId(), 2);
  expect((await reload()).job).toMatchObject({ status: "succeeded", attempts: 2, error: null });
});

it.each([
  ["no summary", () => new Response("{}", { headers: { "Content-Length": "2" } })],
  ["an invalid summary", () => parsed("{}", { entity_count: "many" })],
  [
    "an answer without its hash",
    async () => {
      const response = await parsed();
      response.headers.delete("X-Content-SHA256");
      return response;
    },
  ],
  ["an error page", () => new Response("<h1>Bad gateway</h1>", { status: 502 })],
  ["a refused signature", () => processorFails(401, "unauthenticated", false)],
])("treats %s as a temporary fault of the service", async (_, answer) => {
  processor.mockResolvedValue(await answer());
  expect((await deliver(lastJobId())).retried).toBeDefined();
  await deliver(lastJobId(), MAX_DELIVERIES);
  expect((await reload()).job?.error?.code).toBe("processor_error");
});

it("ignores a message that is delivered twice", async () => {
  processor.mockResolvedValue(await parsedOnly());
  await deliver(lastJobId());
  expect((await deliver(lastJobId())).acked).toBe(true);
  expect(processor).toHaveBeenCalledTimes(1);
  expect((await reload()).job).toMatchObject({ status: "succeeded", attempts: 1 });
});

it("stores nothing when the project is deleted while it is being processed", async () => {
  processor.mockImplementation(async () => {
    await client.request("DELETE", `/projects/${project.id}`);
    return parsedOnly();
  });
  expect((await deliver(lastJobId())).acked).toBe(true);
  expect(await storedFiles()).toEqual([]);
});

it("replaces the old result when a drawing is parsed again", async () => {
  processor.mockImplementation(() => parsedOnly());
  await deliver(lastJobId());
  await client.json("POST", `/projects/${project.id}/drawing/parse`);
  await deliver(lastJobId());
  expect(await storedFiles()).toHaveLength(2); // the source and one result
  expect((await client.request("GET", `/projects/${project.id}/drawing/ir`)).status).toBe(200);
});

it("fails jobs whose messages were dead-lettered", async () => {
  expect((await deliver(lastJobId(), 1, "cad-jobs-dlq")).acked).toBe(true);
  expect((await reload()).job).toMatchObject({ status: "failed", error: { code: "internal_error" } });
});
