import { ENGINE_STATUS_HEADER, processorErrorSchema } from "@planform/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect } from "@/features/engine/connection";
import { Engine } from "@/features/engine/engine";
import { type EngineAnswer, type EngineRequest, EngineStopped, type Python } from "@/features/engine/python";

const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const read = ({ body }: EngineAnswer) => new TextDecoder().decode(body);
const request = (text = "") => ({ body: bytes(text), optionsLength: 0 });

/** Stands in for Python in a Web Worker. Each request is answered when the test says so. */
class FakePython {
  usable = true;
  ready = Promise.resolve();
  readonly requests: { text: string; answer: (text: string) => void; stop: (reason: string) => void }[] = [];

  run({ body }: EngineRequest): Promise<EngineAnswer> {
    return new Promise((resolve, reject) => {
      this.requests.push({
        text: new TextDecoder().decode(body),
        answer: (text) => resolve({ status: 200, headers: {}, body: bytes(text) }),
        stop: (reason) => {
          this.usable = false;
          reject(new EngineStopped(reason));
        },
      });
    });
  }
}

function setUp() {
  const pythons: FakePython[] = [];
  const engine = new Engine(() => {
    const python = new FakePython();
    pythons.push(python);
    return python as unknown as Python;
  });
  return { engine, pythons };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the engine", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));

  it("uses the Python that was prepared, again and again", async () => {
    const { engine, pythons } = setUp();
    await engine.prepare();
    await engine.prepare();
    for (const text of ["one", "two"]) {
      const answer = engine.run("/v1/parse", request(text));
      await settle();
      pythons[0]!.requests.at(-1)!.answer(`${text}!`);
      expect(read(await answer)).toBe(`${text}!`);
    }
    expect(pythons).toHaveLength(1);
  });

  it("does two things at a time, and the rest in order", async () => {
    const { engine, pythons } = setUp();
    const answers = ["a", "b", "c", "d"].map((text) => engine.run("/v1/resolve", request(text)));
    await settle();
    expect(pythons.map(({ requests }) => requests.map(({ text }) => text))).toEqual([["a"], ["b"]]);
    pythons[1]!.requests[0]!.answer("B");
    await settle();
    expect(pythons[1]!.requests.at(-1)!.text).toBe("c");
    pythons[0]!.requests[0]!.answer("A");
    pythons[1]!.requests[1]!.answer("C");
    await settle();
    [...pythons[0]!.requests, ...pythons[1]!.requests].at(-1)!.answer("D");
    pythons[0]!.requests.at(-1)!.answer("D");
    expect((await Promise.all(answers)).map(read)).toEqual(["A", "B", "C", "D"]);
    expect(pythons).toHaveLength(2);
  });

  it("explains a failure like the CAD processor, and goes on with a new Python", async () => {
    const { engine, pythons } = setUp();
    for (const [reason, status, code, retryable] of [
      ["timeout", 422, "processing_timeout", false],
      ["RangeError: Out of memory", 422, "resource_exhausted", false],
      ["RuntimeError: unreachable", 500, "processor_error", true],
    ] as const) {
      const answer = engine.run("/v1/build", request());
      await settle();
      pythons.at(-1)!.requests[0]!.stop(reason);
      const { status: told, ...rest } = await answer;
      expect(told).toBe(status);
      const { error } = processorErrorSchema.parse(JSON.parse(read({ status: told, ...rest })));
      expect(error).toMatchObject({ code, retryable });
      expect(error.message).not.toContain(reason);
      await settle();
    }
    // The next one is loaded before it is needed.
    expect(pythons).toHaveLength(4);
  });
});

describe("the connection to the server", () => {
  class FakeSocket {
    static all: FakeSocket[] = [];
    static readonly OPEN = 1;
    readyState = 1;
    sent: string[] = [];
    onopen?: () => void;
    onmessage?: (event: { data: string }) => void;
    onclose?: () => void;
    constructor(readonly address: URL) {
      FakeSocket.all.push(this);
    }
    send = (text: string) => void this.sent.push(text);
    close = () => this.onclose?.();
  }
  const ID = "3b241101-e2bb-4255-8caf-4136c566a962";
  let answers: { address: string; init?: RequestInit }[];
  let task: () => Response;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    FakeSocket.all = [];
    answers = [];
    task = () => new Response("drawing", { headers: { "X-Options-Length": "3" } });
    vi.stubGlobal("window", { location: { href: "https://planform.test/project?id=1" } });
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.stubGlobal("fetch", async (address: string, init?: RequestInit) => {
      if (address === "/api/session") return new Response(null, { status: 204 });
      if (!init) return task();
      answers.push({ address, init });
      return new Response(null, { status: 204 });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const give = async (path = "/v1/parse") => {
    FakeSocket.all.at(-1)!.onmessage!({ data: JSON.stringify({ id: ID, path }) });
    await vi.advanceTimersByTimeAsync(1);
  };

  it("fetches a task, works on it, and sends the answer", async () => {
    const run = vi.fn(async (_path: string, { body, optionsLength }: Omit<EngineRequest, "path">) => ({
      status: 422,
      headers: { "X-Summary": "abc" },
      body: bytes(`${new TextDecoder().decode(body)} ${optionsLength}`),
    }));
    const end = connect({ run });
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.all[0]!.address.href).toBe("wss://planform.test/api/engine");
    await give();
    expect(run).toHaveBeenCalledWith("/v1/parse", expect.anything());
    const [{ address, init }] = answers as [{ address: string; init: RequestInit }];
    expect(address).toBe(`/api/engine/tasks/${ID}`);
    expect(new Headers(init.headers).get(ENGINE_STATUS_HEADER)).toBe("422");
    expect(new Headers(init.headers).get("X-Summary")).toBe("abc");
    expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe("drawing 3");
    end();
  });

  it("tells the server when a task cannot be fetched, unless the server gave it up", async () => {
    const run = vi.fn();
    const end = connect({ run });
    await vi.advanceTimersByTimeAsync(1);
    task = () => new Response("gone", { status: 404 });
    await give();
    expect(answers).toEqual([]);
    task = () => new Response("broken", { status: 502 });
    await give();
    expect(run).not.toHaveBeenCalled();
    expect(new Headers(answers[0]!.init!.headers).get(ENGINE_STATUS_HEADER)).toBe("500");
    const { error } = processorErrorSchema.parse(JSON.parse(new TextDecoder().decode(answers[0]!.init!.body as ArrayBuffer)));
    expect(error.retryable).toBe(true);
    end();
  });

  it("connects again when the connection is lost, or does not answer any more", async () => {
    const end = connect({ run: vi.fn() });
    await vi.advanceTimersByTimeAsync(1);
    const [first] = FakeSocket.all;
    first!.onopen!();
    first!.close();
    await vi.advanceTimersByTimeAsync(1001);
    expect(FakeSocket.all).toHaveLength(2);

    const second = FakeSocket.all[1]!;
    second.onopen!();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(second.sent).toEqual(["ping"]);
    second.onmessage!({ data: "pong" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(second.sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(31_001);
    expect(FakeSocket.all).toHaveLength(3);

    end();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(3);
  });
});
