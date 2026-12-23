import { describe, expect, it } from "vitest";
import {
  type Viewport,
  fit,
  panBy,
  scaleBar,
  toDrawing,
  toScreen,
  zoomAt,
} from "@/features/drawing/viewport";

const view: Viewport = { center: [5000, 3000], scale: 0.1, width: 800, height: 600 };
const limits = { min: 1e-6, max: 1e6 };

describe("viewport", () => {
  it("puts the centre in the middle of the screen, with y pointing up", () => {
    expect(toScreen(view, [5000, 3000])).toEqual([400, 300]);
    expect(toScreen(view, [5100, 3100])).toEqual([410, 290]);
  });

  it("converts to the screen and back without loss, also at survey coordinates", () => {
    const survey: Viewport = { ...view, center: [2_600_000_123.456, 1_200_000_654.321], scale: 3.7 };
    const [x, y] = toDrawing(survey, toScreen(survey, [2_600_000_100.25, 1_200_000_600.75]));
    expect(x).toBeCloseTo(2_600_000_100.25, 5);
    expect(y).toBeCloseTo(1_200_000_600.75, 5);
  });

  it("moves the drawing with the pointer", () => {
    const before = toDrawing(view, [100, 100]);
    const after = toDrawing(panBy(view, 30, -20), [130, 80]);
    expect(after[0]).toBeCloseTo(before[0], 9);
    expect(after[1]).toBeCloseTo(before[1], 9);
  });

  it("keeps the point under the cursor in place while zooming", () => {
    const anchor: [number, number] = [650, 120];
    const before = toDrawing(view, anchor);
    const zoomed = zoomAt(view, 3.3, anchor, limits);
    expect(zoomed.scale).toBeCloseTo(0.33);
    expect(toDrawing(zoomed, anchor)[0]).toBeCloseTo(before[0], 6);
    expect(toDrawing(zoomed, anchor)[1]).toBeCloseTo(before[1], 6);
  });

  it("does not drift when zooming against a limit", () => {
    const zoomed = zoomAt(view, 10, [0, 0], { min: 0.01, max: 0.1 });
    expect(zoomed.scale).toBe(0.1);
    expect(zoomed.center[0]).toBeCloseTo(view.center[0], 9);
    expect(zoomed.center[1]).toBeCloseTo(view.center[1], 9);
  });

  it("fits extents inside the margin", () => {
    const fitted = fit(view, { min: [0, 0], max: [14_000, 2000] }, 40);
    const [left, bottom] = toScreen(fitted, [0, 0]);
    const [right, top] = toScreen(fitted, [14_000, 2000]);
    expect(left).toBeCloseTo(40);
    expect(right).toBeCloseTo(760);
    expect(top).toBeGreaterThan(40);
    expect(bottom).toBeLessThan(560);
  });

  it("handles extents without width or height", () => {
    expect(fit(view, { min: [10, 0], max: [10, 500] }, 50).scale).toBeCloseTo(1);
    expect(fit(view, { min: [10, 10], max: [10, 10] }, 50, 7).scale).toBe(7);
  });

  it.each([
    [0.1, 140, 1000],
    [0.05, 140, 2000],
    [1, 99, 50],
    [250, 140, 0.5],
  ])("picks a round scale bar at %d px per unit", (scale, pixels, length) => {
    const bar = scaleBar(scale, pixels);
    expect(bar.length).toBeCloseTo(length);
    expect(bar.pixels).toBeCloseTo(length * scale);
    expect(bar.pixels).toBeLessThanOrEqual(pixels);
  });
});
