import type { ModelIssue, Resolution } from "@planform/shared";
import { describe, expect, it } from "vitest";
import type { SaveStatus } from "@/features/plan/editor";
import { obstacle } from "@/features/plan/solid-panel";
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
  resolution: { walls: [], rooms: [], issues: [], missing: [], ...change },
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
