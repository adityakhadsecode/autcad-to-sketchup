import { describe, expect, it } from "vitest";
import { tracePath } from "@/features/drawing/paths";
import { Scene } from "@/features/drawing/scene";
import { drawing, entity, line, polyline } from "./entities";

const none = new Set<string>();

describe("Scene", () => {
  it("picks the nearest entity within reach", () => {
    const near = line([0, 0], [100, 0]);
    const far = line([0, 10], [100, 10]);
    const scene = new Scene(drawing([near, far]));
    expect(scene.pick([50, 2], 5, none)?.id).toBe(near.id);
    expect(scene.pick([50, 7], 5, none)?.id).toBe(far.id);
    expect(scene.pick([50, 30], 5, none)).toBeNull();
  });

  it("prefers a line over the hatch below it, and the smallest of nested hatches", () => {
    const square = (size: number) =>
      entity("hatch", { pattern: "SOLID", solid: true, loops: [[[0, 0], [size, 0], [size, size], [0, size]]] });
    const [big, small, edge] = [square(100), square(50), line([0, 20], [100, 20])];
    const scene = new Scene(drawing([small, big, edge]));
    expect(scene.pick([25, 22], 5, none)?.id).toBe(edge.id);
    expect(scene.pick([25, 40], 5, none)?.id).toBe(small.id);
    expect(scene.pick([75, 75], 5, none)?.id).toBe(big.id);
  });

  it("ignores hidden layers when picking and when fitting", () => {
    const wall = line([0, 0], [100, 0], "WALL");
    const note = line([0, 0], [900, 900], "NOTES");
    const scene = new Scene(drawing([wall, note]));
    expect(scene.pick([500, 500], 5, new Set(["NOTES"]))).toBeNull();
    expect(scene.visibleExtents(new Set(["NOTES"]))).toEqual({ min: [0, 0], max: [100, 0] });
    expect(scene.visibleExtents(new Set(["NOTES", "WALL"]))).toBeNull();
  });

  it("finds the nearest corner within reach on visible layers", () => {
    const wall = polyline([[0, 0], [100, 0], [100, 50]]);
    const note = line([98, 2], [300, 300], "NOTES");
    const arc = entity("arc", { center: [200, 0], radius: 10, start_angle: 0, end_angle: 90 });
    const scene = new Scene(drawing([wall, note, arc]));
    expect(scene.corner([97, 3], 10, none)).toEqual([98, 2]);
    expect(scene.corner([97, 3], 10, new Set(["NOTES"]))).toEqual([100, 0]);
    expect(scene.corner([50, 1], 10, none)).toBeNull();
    const [x, y] = scene.corner([201, 9], 3, none)!;
    expect(x).toBeCloseTo(200);
    expect(y).toBeCloseTo(10);
  });

  it("resolves blocks to everything drawn inside them, including nested blocks", () => {
    const insert = (id: string, parent: string | null) =>
      entity("insert", {
        id,
        parent,
        block: "DOOR",
        position: [0, 0],
        rotation: 0,
        scale: [1, 1],
        attributes: {},
        child_count: 1,
        extents: null,
      });
    const leaf = { ...line([0, 0], [10, 0]), parent: "outer" };
    const nested = { ...line([0, 0], [0, 30]), parent: "inner" };
    const scene = new Scene(drawing([insert("outer", null), leaf, insert("inner", "outer"), nested]));
    expect(scene.leaves("outer").map(({ id }) => id)).toEqual([leaf.id, nested.id]);
    expect(scene.extentsOf(["outer"])).toEqual({ min: [0, 0], max: [10, 30] });
    expect(scene.drawn).toHaveLength(2);
  });
});

describe("tracePath", () => {
  const record = (item: Parameters<typeof tracePath>[1], origin: [number, number] = [0, 0]) => {
    const calls: [string, ...unknown[]][] = [];
    const sink = new Proxy({} as Parameters<typeof tracePath>[0], {
      get: (_, name: string) => (...values: unknown[]) => calls.push([name, ...values]),
    });
    tracePath(sink, item, origin);
    return calls;
  };

  it("subtracts the origin before 32-bit rounding can happen", () => {
    const calls = record(line([2_600_000_000.125, 1_200_000_000.5], [2_600_000_001.125, 1_200_000_000.5]), [
      2_600_000_000, 1_200_000_000,
    ]);
    expect(calls).toEqual([
      ["moveTo", 0.125, 0.5],
      ["lineTo", 1.125, 0.5],
    ]);
  });

  it("draws bulges as arcs in the right direction", () => {
    const calls = record(polyline([[0, 0], [10, 0], [10, 10]], { bulges: [-1, 0, 0], closed: true }));
    expect(calls.map(([name]) => name)).toEqual(["moveTo", "arc", "lineTo", "lineTo", "closePath"]);
    expect(calls[1]![6]).toBe(true);
  });

  it("gives filled shapes one direction, so that overlaps do not cancel out", () => {
    const corners: [number, number][] = [[0, 0], [10, 0], [0, 10]];
    const forward = record(entity("solid", { coordinates: corners }));
    const backward = record(entity("solid", { coordinates: [...corners].reverse() }));
    const area = (calls: unknown[][]) => {
      const points = calls.filter(([name]) => name !== "closePath") as [string, number, number][];
      return points.reduce((sum, [, x, y], index) => {
        const [, nx, ny] = points[(index + 1) % points.length]!;
        return sum + x * ny - nx * y;
      }, 0);
    };
    expect(area(forward)).toBeGreaterThan(0);
    expect(area(backward)).toBeGreaterThan(0);
  });
});
