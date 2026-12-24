import type { Point } from "@planform/shared";
import { describe, expect, it } from "vitest";
import {
  bulgeArc,
  distanceTo,
  distanceToSegment,
  entityArea,
  entityExtents,
  entityLength,
  insideLoops,
  textLines,
} from "@/features/drawing/geometry";
import { entity, line, polyline } from "./entities";

const square: Point[] = [
  [0, 0],
  [10, 0],
  [10, 10],
  [0, 10],
];

function expectExtents(actual: ReturnType<typeof entityExtents>, min: Point, max: Point) {
  expect(actual).not.toBeNull();
  expect(actual!.min[0]).toBeCloseTo(min[0], 9);
  expect(actual!.min[1]).toBeCloseTo(min[1], 9);
  expect(actual!.max[0]).toBeCloseTo(max[0], 9);
  expect(actual!.max[1]).toBeCloseTo(max[1], 9);
}

describe("bulgeArc", () => {
  it("turns a positive bulge into an arc to the right of the chord", () => {
    // Bulge 1 is a half circle, counter-clockwise from start to end: it passes below this chord.
    const arc = bulgeArc([0, 0], [10, 0], 1);
    expect(arc.center[0]).toBeCloseTo(5);
    expect(arc.center[1]).toBeCloseTo(0);
    expect(arc.radius).toBeCloseTo(5);
    expect(arc.sweep).toBeCloseTo(Math.PI);
    expectExtents(entityExtents(polyline([[0, 0], [10, 0]], { bulges: [1, 0] })), [0, -5], [10, 0]);
  });

  it("mirrors the arc for a negative bulge", () => {
    expectExtents(entityExtents(polyline([[0, 0], [10, 0]], { bulges: [-1, 0] })), [0, 0], [10, 5]);
  });

  it.each([0.1, 0.414213562, 0.8, 1.7, -0.3, -2.5])("ends at the second vertex for bulge %d", (bulge) => {
    const [from, to]: Point[] = [[3, -2], [11, 7]];
    const { center, radius, start, sweep } = bulgeArc(from!, to!, bulge);
    expect(center[0] + radius * Math.cos(start + sweep)).toBeCloseTo(to![0], 9);
    expect(center[1] + radius * Math.sin(start + sweep)).toBeCloseTo(to![1], 9);
  });
});

describe("extents", () => {
  it("covers only the drawn part of an arc", () => {
    const quarter = entity("arc", { center: [0, 0], radius: 10, start_angle: 0, end_angle: 90 });
    expectExtents(entityExtents(quarter), [0, 0], [10, 10]);
    const across = entity("arc", { center: [0, 0], radius: 10, start_angle: 315, end_angle: 45 });
    expectExtents(entityExtents(across), [Math.SQRT1_2 * 10, -Math.SQRT1_2 * 10], [10, Math.SQRT1_2 * 10]);
  });

  it("follows the rotation of text", () => {
    const text = (rotation: number) =>
      entity("text", { text: "WC", position: [100, 100], height: 10, rotation, halign: "left", valign: "baseline", wrap_width: null });
    expectExtents(entityExtents(text(0)), [100, 100], [112, 110]);
    expectExtents(entityExtents(text(90)), [90, 100], [100, 112]);
  });
});

describe("measurements", () => {
  it("measures lengths", () => {
    expect(entityLength(line([0, 0], [3, 4]))).toBe(5);
    expect(entityLength(polyline(square, { closed: true }))).toBe(40);
    expect(entityLength(polyline(square))).toBe(30);
    expect(entityLength(polyline([[0, 0], [10, 0]], { bulges: [1, 0] }))).toBeCloseTo(5 * Math.PI);
    expect(
      entityLength(entity("arc", { center: [0, 0], radius: 900, start_angle: 270, end_angle: 0 })),
    ).toBeCloseTo((900 * Math.PI) / 2);
  });

  it("does not count the closing side twice when the ends meet", () => {
    const outline = entity("polyline", {
      coordinates: [...square, [0, 0]],
      bulges: null,
      width: null,
      widths: null,
      closed: true,
      closure: "coincident",
    });
    expect(entityLength(outline)).toBe(40);
    expect(entityArea(outline)).toBe(100);
  });

  it("measures areas, whatever the direction", () => {
    expect(entityArea(polyline(square, { closed: true }))).toBe(100);
    expect(entityArea(polyline([...square].reverse(), { closed: true }))).toBe(100);
    expect(entityArea(polyline(square))).toBeNull();
  });

  it("includes curved sides in the area", () => {
    // A half circle added outside the bottom side, and the same one cut out of it.
    const half = (Math.PI * 25) / 2;
    expect(entityArea(polyline(square, { closed: true, bulges: [1, 0, 0, 0] }))).toBeCloseTo(100 + half);
    expect(entityArea(polyline(square, { closed: true, bulges: [-1, 0, 0, 0] }))).toBeCloseTo(100 - half);
  });

  it("keeps areas exact at survey coordinates", () => {
    const far = square.map(([x, y]): Point => [x + 2_600_000_000, y + 1_200_000_000]);
    expect(entityArea(polyline(far, { closed: true }))).toBe(100);
  });
});

describe("picking distance", () => {
  it("measures to the nearest part of a segment", () => {
    expect(distanceToSegment([5, 3], [0, 0], [10, 0])).toBe(3);
    expect(distanceToSegment([13, 4], [0, 0], [10, 0])).toBe(5);
    expect(distanceToSegment([3, 4], [0, 0], [0, 0])).toBe(5);
  });

  it("ignores the undrawn part of an arc", () => {
    const quarter = entity("arc", { center: [0, 0], radius: 10, start_angle: 0, end_angle: 90 });
    expect(distanceTo(quarter, [12 * Math.SQRT1_2, 12 * Math.SQRT1_2])).toBeCloseTo(2);
    expect(distanceTo(quarter, [-10, 0])).toBeCloseTo(Math.hypot(10, 10));
  });

  it("uses the drawn width of wide polylines", () => {
    const wall = polyline([[0, 0], [100, 0]], { width: 20 });
    expect(distanceTo(wall, [50, 8])).toBe(0);
    expect(distanceTo(wall, [50, 13])).toBe(3);
  });

  it("treats holes as outside", () => {
    const hole: Point[] = [[3, 3], [7, 3], [7, 7], [3, 7]];
    expect(insideLoops([1, 1], [square, hole])).toBe(true);
    expect(insideLoops([5, 5], [square, hole])).toBe(false);
    expect(insideLoops([11, 5], [square, hole])).toBe(false);
  });

  it("copes with polylines of very many vertices", () => {
    const contour = polyline(Array.from({ length: 200_000 }, (_, index): Point => [index, index % 2]));
    expect(distanceTo(contour, [500.5, 0.5])).toBeCloseTo(0);
    expect(entityExtents(contour)?.max[0]).toBe(199_999);
  });
});

describe("textLines", () => {
  const note = (text: string, wrap_width: number | null) =>
    entity("text", { text, wrap_width, position: [0, 0], height: 1, rotation: 0, halign: "left", valign: "top" });
  const measure = (line: string) => line.length;

  it("breaks at spaces, and keeps the breaks in the text", () => {
    expect(textLines(note("all sizes on site\nin mm", 9), measure)).toEqual(["all sizes", "on site", "in mm"]);
    expect(textLines(note("all sizes on site", null), measure)).toEqual(["all sizes on site"]);
  });

  it("does not split words or lose empty lines", () => {
    expect(textLines(note("a Waschbecken b", 4), measure)).toEqual(["a", "Waschbecken", "b"]);
    expect(textLines(note("a\n\nb", 4), measure)).toEqual(["a", "", "b"]);
  });
});
