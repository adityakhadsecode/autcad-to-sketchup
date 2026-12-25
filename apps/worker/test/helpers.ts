import { type D1Migration, createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env as workerEnv } from "cloudflare:workers";
import type {
  BuildingModel,
  DetectionResult,
  DrawingSummary,
  JobMessage,
  Project,
} from "@planform/shared";
import { NO_FINISHES, NO_FURNITURE_HEIGHTS } from "@planform/shared";
import { expect, vi } from "vitest";
import { app } from "../src/app";
import type { ContainerBindings, Env } from "../src/env";
import worker from "../src/container-worker";

interface TestEnv extends ContainerBindings {
  TEST_MIGRATIONS: D1Migration[];
}

/** Messages are captured instead of delivered, so each test decides when a job runs. */
export const send = vi.fn<(message: JobMessage) => Promise<void>>(async () => {});

export const env = {
  ...(workerEnv as unknown as TestEnv),
  JOBS: { send } as unknown as Queue<JobMessage>,
  // Tests send everything from one address. The limit has its own tests.
  WORK_LIMIT: { limit: async () => ({ success: true }) },
} satisfies TestEnv;

export const ORIGIN = "http://localhost:3000";

export const DXF = "0\nSECTION\n2\nENTITIES\n0\nLINE\n8\nWALL\n10\n0\n20\n0\n11\n5000\n21\n0\n0\nENDSEC\n0\nEOF\n";

/** A browser with its own cookie. */
export class Client {
  cookie = "";

  static async create(): Promise<Client> {
    const client = new Client();
    const response = await client.request("POST", "/session");
    expect(response.status).toBe(204);
    client.cookie = response.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    return client;
  }

  async request(
    method: string,
    path: string,
    init: { body?: BodyInit; headers?: Record<string, string>; env?: Env } = {},
  ): Promise<Response> {
    const headers = new Headers({ Origin: ORIGIN, ...init.headers });
    if (this.cookie) headers.set("Cookie", this.cookie);
    if (typeof init.body === "string" && !headers.has("Content-Length")) {
      headers.set("Content-Length", String(new TextEncoder().encode(init.body).byteLength));
    }
    const request = new Request(`http://api.test/api${path}`, { method, headers, body: init.body });
    return app.fetch(request, init.env ?? env);
  }

  async json<T = Project>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await this.request(method, path, body === undefined ? {} : { body: JSON.stringify(body) });
    expect(response.status, `${method} ${path}`).toBeLessThan(300);
    return response.json<T>();
  }

  createProject = (name = "House") => this.json("POST", "/projects", { name });

  upload = (projectId: string, content: string = DXF, filename = "plan.dxf", headers = {}) =>
    this.request("PUT", `/projects/${projectId}/drawing`, {
      body: content,
      headers: { "X-Filename": encodeURIComponent(filename), ...headers },
    });
}

export async function errorCode(response: Response): Promise<string> {
  const { error } = await response.json<{ error: { code: string; message: string } }>();
  expect(error.message).toBeTruthy();
  return error.code;
}

export const lastJobId = () => send.mock.lastCall?.[0].job_id ?? "";

export async function deliver(jobId: string, attempts = 1, queue = "cad-jobs") {
  const batch = createMessageBatch<JobMessage>(queue, [
    { id: "m1", timestamp: new Date(), attempts, body: { job_id: jobId } },
  ]);
  const context = createExecutionContext();
  await worker.queue(batch, env);
  const result = await getQueueResult(batch, context);
  return { acked: result.explicitAcks.includes("m1"), retried: result.retryMessages[0] };
}

export const SUMMARY: DrawingSummary = {
  schema_version: "1.0.0",
  release: "R2018",
  units: {
    value: "mm",
    source: "header",
    insunits: 4,
    to_mm: 1,
    needs_confirmation: false,
    reason: "The file says millimetres. The drawing is 5 × 3 m.",
    candidates: [],
  },
  extents: { min: [0, 0], max: [5000, 3000] },
  entity_count: 1,
  layer_count: 2,
  issue_counts: { info: 0, warning: 0, error: 0 },
  duration_ms: 12,
};

/** Base64url of UTF-8 JSON, as the processor sends it. */
export function encodeSummary(summary: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(summary));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_");
}

export const sha256 = async (text: string): Promise<string> =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");

/** The answer to a parse request. */
export async function parsed(ir = '{"entities":[]}', summary: unknown = SUMMARY): Promise<Response> {
  return new Response(ir, {
    headers: {
      "Content-Length": String(new TextEncoder().encode(ir).byteLength),
      "X-Summary": encodeSummary(summary),
      "X-Content-SHA256": await sha256(ir),
    },
  });
}

const source = { method: "rules" as const, confidence: 0.95, entity_ids: ["1"], evidence: ["Lines"] };

/** One wall of five metres for each entry, with a door in the first. */
export function buildingModel(walls = 1): BuildingModel {
  return {
    schema_version: "1.0.0",
    unit: "mm",
    heights: { wall: null, door: null, window_sill: null, window_head: null, opening: null, slab: null, stair: null, stair_slab: null, furniture: NO_FURNITURE_HEIGHTS },
    walls: Array.from({ length: walls }, (_, index) => ({
      id: `w${index + 1}`,
      start: [0, index * 1000],
      end: [5000, index * 1000],
      bulge: 0,
      thickness: 200,
      height: null,
      classification: null,
      roof_side: null,
      material: null,
      source,
    })),
    openings: walls
      ? [
          {
            id: "o1",
            kind: "door",
            wall_id: "w1",
            position: 2500,
            width: 900,
            height: null,
            sill: null,
            swing: null,
            source,
          },
        ]
      : [],
    columns: [],
    stairs: [],
    furniture: [],
    rooms: [],
    roof: null,
    materials: [],
    finishes: NO_FINISHES,
  };
}

export const RESOLUTION = { walls: [], rooms: [], roofs: [], issues: [], missing: [] };

export function detection(overrides: Partial<DetectionResult> = {}): DetectionResult {
  return {
    model: buildingModel(),
    resolution: RESOLUTION,
    report: {
      roles: [],
      wall_layers: ["WALL"],
      guessed_wall_layers: false,
      issues: [],
      duration_ms: 5,
    },
    questions: [],
    ...overrides,
  };
}

export const processorFails = (status: number, code: string, retryable: boolean) =>
  Response.json({ error: { code, message: `Failed: ${code}`, retryable } }, { status });
