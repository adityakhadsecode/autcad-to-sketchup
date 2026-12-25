import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { CadProcessor, callProcessor } from "../src/container";
import type { Env } from "../src/env";
import { env } from "./helpers";

describe("the way to the CAD processor", () => {
  it("is the container, unless an address is set", async () => {
    const inside = vi.fn(async (..._: Parameters<typeof fetch>) => new Response("container"));
    const getByName = vi.fn(() => ({ fetch: inside }));
    const PROCESSOR = { getByName } as unknown as Env["PROCESSOR"];
    const outside = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("address"));

    for (const CAD_PROCESSOR_URL of [undefined, ""]) {
      const response = await callProcessor({ ...env, PROCESSOR, CAD_PROCESSOR_URL }, "/v1/parse", { method: "POST" });
      expect(await response.text()).toBe("container");
    }
    expect(outside).not.toHaveBeenCalled();
    expect(getByName).toHaveBeenCalledWith("main");
    expect(inside).toHaveBeenCalledWith("http://processor/v1/parse", { method: "POST" });

    const response = await callProcessor({ ...env, PROCESSOR, CAD_PROCESSOR_URL: "http://localhost:8000" }, "/v1/parse", {});
    expect(await response.text()).toBe("address");
    outside.mockRestore();
  });
});

describe("the container", () => {
  /** Stands in for the container. It goes on when the object that controls it is restarted. */
  function machine() {
    let stopped = () => {};
    const container = {
      running: false,
      images: { processor: "image-1" } as Record<string, string>,
      start: vi.fn((_: unknown) => {
        container.running = true;
      }),
      destroy: vi.fn(async () => {
        container.running = false;
        stopped();
      }),
      monitor: () => new Promise<void>((resolve) => (stopped = resolve)),
      setInactivityTimeout: vi.fn(async () => {}),
      getTcpPort: () => ({ fetch: answer }),
    };
    let refusals = 2;
    const answer = vi.fn(async (input: Request | string) => {
      // As long as the program in it starts, nothing listens.
      if (refusals-- > 0) throw new Error("connection refused");
      return new Response(typeof input === "string" ? "ok" : "done");
    });
    /** Runs with the real state of an object, as there are no containers in tests. */
    const run = (test: (processor: () => CadProcessor) => Promise<void>) =>
      runInDurableObject(env.PROCESSOR.get(env.PROCESSOR.newUniqueId()), (_, state) =>
        test(() => Object.defineProperty(new CadProcessor(state, env), "container", { value: container })),
      );
    return { container, run };
  }
  const work = () => new Request("http://processor/v1/parse", { method: "POST" });

  it("starts once for requests that arrive together, without internet, and waits until it answers", async () => {
    const { container, run } = machine();
    await run(async (processor) => {
      const one = processor();
      const answers = await Promise.all([one.fetch(work()), one.fetch(work())]);
      expect(await Promise.all(answers.map((response) => response.text()))).toEqual(["done", "done"]);
    });
    expect(container.start).toHaveBeenCalledTimes(1);
    expect(container.start.mock.calls[0]![0]).toMatchObject({
      image: "image-1",
      enableInternet: false,
      env: { CAD_PROCESSOR_SECRET: env.CAD_PROCESSOR_SECRET },
    });
    expect(container.setInactivityTimeout).toHaveBeenCalled();
  });

  it("starts again after it stopped", async () => {
    const { container, run } = machine();
    await run(async (processor) => {
      const one = processor();
      await one.fetch(work());
      await container.destroy();
      expect((await one.fetch(work())).status).toBe(200);
    });
    expect(container.start).toHaveBeenCalledTimes(2);
  });

  it("goes on after a new version of the Worker, and is replaced only if its image is a new one", async () => {
    const { container, run } = machine();
    await run(async (processor) => {
      await processor().fetch(work());
      await processor().fetch(work());
      expect(container.start).toHaveBeenCalledTimes(1);
      expect(container.destroy).not.toHaveBeenCalled();

      container.images.processor = "image-2";
      await processor().fetch(work());
    });
    expect(container.destroy).toHaveBeenCalledTimes(1);
    expect(container.start).toHaveBeenLastCalledWith(expect.objectContaining({ image: "image-2" }));
  });
});
