import type { Job, ModelIssue, Project, Resolution, SolidInfo } from "@planform/shared";
import { describe, expect, it } from "vitest";
import type { SaveStatus } from "@/features/plan/editor";
import { buildStatus, obstacle } from "@/features/solid/build";
import { house, model } from "./plan";

const issue = (severity: ModelIssue["severity"]): ModelIssue => ({
  code: "opening_height",
  severity,
  message: "A door is higher than its wall.",
  element_ids: ["door"],
  location: null,
});
const saved: SaveStatus = { state: "saved" };
const state = (change: Partial<Resolution> = {}, save: SaveStatus = saved, plan = house()) => ({
  model: plan,
  resolution: { walls: [], rooms: [], roofs: [], issues: [], missing: [], ...change },
  save,
});
const missing: Resolution["missing"] = [{ height: "wall", element_ids: ["south"] }];

describe("what keeps the 3D model from being made", () => {
  it("is nothing for a complete plan, also with warnings", () => {
    expect(obstacle(state())).toBeNull();
    expect(obstacle(state({ issues: [issue("warning"), issue("info")] }))).toBeNull();
  });

  it("is what a person still has to enter or solve", () => {
    expect(obstacle(state({ missing }))).toMatch(/^Enter the missing heights first/);
    expect(obstacle(state({ issues: [issue("error")] }))).toMatch(/^Solve the problems/);
    expect(obstacle(state({ missing, issues: [issue("error")] }))).toMatch(/heights and solve/);
    expect(obstacle(state({}, saved, model([])))).toMatch(/no walls or columns/);
  });

  it("is a change that could not be saved, because the saved plan is built", () => {
    expect(obstacle(state({}, { state: "conflict", message: "" }))).toMatch(/has to be saved/);
    expect(obstacle(state({}, { state: "failed", message: "", retry: true }))).toMatch(/has to be saved/);
  });
});

describe("the state of the 3D model", () => {
  const solid = (revision: number) => ({ revision }) as SolidInfo;
  const job = (status: Job["status"], message = "") =>
    ({ status, error: status === "failed" ? { code: "geometry_failed", message } : null }) as Job;
  const idle = { isPending: false, error: null };
  const plan = (revision: number, save: SaveStatus = saved) => ({ ...state({}, save), revision });
  const status = (project: Pick<Project, "build" | "solid">, now = plan(3), request: Parameters<typeof buildStatus>[2] = idle) =>
    buildStatus(project, now, request);

  it("is out of date as soon as the plan changes, not only once it is saved", () => {
    expect(status({ build: job("succeeded"), solid: solid(3) })).toMatchObject({ outdated: false, saving: false });
    expect(status({ build: null, solid: solid(2) }).outdated).toBe(true);
    expect(status({ build: null, solid: solid(3) }, plan(3, { state: "pending" }))).toMatchObject({ outdated: true, saving: true });
    expect(status({ build: null, solid: null }).outdated).toBe(false);
  });

  it("says what the server is doing", () => {
    const none = { solid: null };
    expect(status({ build: job("queued"), ...none }).working).toBe("waiting");
    expect(status({ build: job("processing"), ...none }).working).toBe("building");
    expect(status({ build: null, ...none }, plan(3), { isPending: true, error: null }).working).toBe("building");
    expect(status({ build: job("succeeded"), ...none }).working).toBeNull();
  });

  it("gives the reason of the last failure until there is another attempt", () => {
    const failed = { build: job("failed", "It did not close."), solid: solid(2) };
    expect(status(failed).failure).toBe("It did not close.");
    expect(status(failed, plan(3), { isPending: true, error: null }).failure).toBeNull();
    expect(status({ build: null, solid: null }, plan(3), { isPending: false, error: new Error("No connection") }).failure).toBe("No connection");
  });
});
