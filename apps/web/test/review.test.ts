import type { DetectionReport, ModelIssue, Resolution } from "@planform/shared";
import { describe, expect, it } from "vitest";
import { approve, remove } from "@/features/plan/edit";
import { reviewItems } from "@/features/plan/review";
import { house, model } from "./plan";

const issue = (message: string, fields: Partial<ModelIssue> = {}): ModelIssue => ({
  code: "thickness_missing",
  severity: "warning",
  message,
  element_ids: [],
  location: null,
  ...fields,
});
const resolution = (issues: ModelIssue[] = []) => ({ walls: [], openings: [], rooms: [], issues }) as unknown as Resolution;
const report = (issues: ModelIssue[] = []) => ({ issues }) as unknown as DetectionReport;

describe("reviewItems", () => {
  it("collects equal problems in one item and puts the worst first", () => {
    const items = reviewItems(
      house(),
      resolution([
        issue("Thickness is missing.", { element_ids: ["south"] }),
        issue("Thickness is missing.", { element_ids: ["middle"], location: [4000, 100] }),
        issue("Outside its wall.", { severity: "error", element_ids: ["door"] }),
      ]),
      report([issue("A note.", { severity: "info" })]),
    );
    expect(items.map(({ message }) => message)).toEqual(["Outside its wall.", "Thickness is missing.", "A note."]);
    expect(items[0]!.places).toEqual([{ point: [4000, 1000], elementIds: ["door"] }]);
    expect(items[1]!.places).toEqual([
      { point: [3000, 0], elementIds: ["south"] },
      { point: [4000, 100], elementIds: ["middle"] },
    ]);
    expect(items[2]!.places).toEqual([]);
  });

  it("drops problems whose elements are gone", () => {
    const problem = resolution([issue("Thickness is missing.", { element_ids: ["middle"] })]);
    const model = remove(house(), new Set(["middle"]));
    expect(reviewItems(model, problem, report())).toEqual([]);
  });

  it("says so when there are no walls", () => {
    const [item] = reviewItems(model([]), resolution(), report());
    expect(item).toMatchObject({ severity: "error", places: [] });
    expect(item!.message).toMatch(/no walls/);
  });

  it("does not list a wall without a thickness twice", () => {
    const base = house();
    const walls = base.walls.map((item) =>
      item.id === "south" ? { ...item, thickness: null, source: { ...item.source, confidence: 0.5 } } : item,
    );
    expect(reviewItems({ ...base, walls }, resolution(), report())).toEqual([]);
  });

  it("lists uncertain results until they are approved or removed", () => {
    const base = house();
    const unsure = {
      ...base,
      openings: base.openings.map((item) => ({ ...item, source: { ...item.source, confidence: 0.6 } })),
    };
    const messages = (model: typeof base) =>
      reviewItems(model, resolution(), report()).map(({ message }) => message);
    expect(messages(base)).toEqual([]);
    expect(messages(unsure)).toEqual(["2 openings are not certain. Check them."]);
    const checked = approve(unsure, new Set(["door"]));
    expect(messages(checked)).toEqual(["1 opening is not certain. Check it."]);
    expect(messages(remove(checked, new Set(["window"])))).toEqual([]);
  });
});
