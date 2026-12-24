import { readFileSync } from "node:fs";
import type { Unit } from "@planform/shared";
import { describe, expect, it } from "vitest";
import { type Box, DIRECTIONS, clipping, frame, picture, unitOf } from "@/features/solid/camera";
import { endLabels } from "@/features/solid/labels";
import { type Vec3, toDrawing, toFile } from "@/features/solid/place";
import { around, readSolid } from "@/features/solid/read";
import { house } from "./plan";

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const minus = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const corners = ({ min, max }: Box): Vec3[] =>
  [min[0], max[0]].flatMap((x) => [min[1], max[1]].flatMap((y) => [min[2], max[2]].map((z): Vec3 => [x, y, z])));

/** Always the same numbers between 0 and 1. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

describe("the camera", () => {
  const FOV = Math.PI / 4;

  it("shows the whole box from every side, as large as it fits", () => {
    const next = random(7);
    const directions: Vec3[] = Object.values(DIRECTIONS);
    for (let round = 0; round < 300; round++) {
      const min: Vec3 = [next() * 900, next() * 5 - 2, next() * -900];
      const size = [next() * 80 + 0.1, next() * 12 + 0.1, next() * 80 + 0.1];
      const box: Box = { min, max: [min[0] + size[0]!, min[1] + size[1]!, min[2] + size[2]!] };
      const direction = directions[round] ?? [next() - 0.5, next() - 0.2, next() - 0.5];
      const aspect = 0.4 + next() * 2;
      const { position, target } = frame(box, direction, FOV, aspect);
      const towards = unitOf(minus(position, target));
      expect(dot(towards, unitOf(direction))).toBeCloseTo(1, 6);
      const { right, up } = picture(towards);
      // 1 is the edge of the picture.
      const reach = corners(box).map((corner) => {
        const from = minus(corner, position);
        const depth = -dot(from, towards);
        expect(depth).toBeGreaterThan(0);
        const half = Math.tan(FOV / 2) * depth;
        return [Math.abs(dot(from, right)) / (half * aspect), Math.abs(dot(from, up)) / half];
      });
      const furthest = Math.max(...reach.flat());
      expect(furthest).toBeLessThanOrEqual(1 / 1.1 + 1e-6);
      expect(furthest).toBeGreaterThan(1 / 1.1 - 1e-6);

      // Everything is drawn, also after moving sideways.
      const aside = (next() - 0.5) * 40;
      const move = (point: Vec3): Vec3 => [point[0] + right[0] * aside, point[1], point[2] + right[2] * aside];
      for (const pose of [{ position, target }, { position: move(position), target: move(target) }]) {
        const { near, far } = clipping(box, pose);
        for (const corner of corners(box)) {
          const depth = -dot(minus(corner, pose.position), towards);
          expect(depth).toBeGreaterThan(near);
          expect(depth).toBeLessThan(far);
        }
      }
    }
  });

  it("draws what is close when it stands inside of the building", () => {
    const box: Box = { min: [0, 0, 0], max: [12, 3, 9] };
    const { near, far } = clipping(box, { position: [0.5, 1.6, 4], target: [2, 1.6, 4] });
    expect(near).toBeGreaterThan(0);
    expect(near).toBeLessThan(0.05);
    expect(far).toBeGreaterThan(11.5);
  });

  it("has north at the top when it looks straight down", () => {
    expect(picture(DIRECTIONS.top)).toEqual({ right: [1, 0, 0], up: [0, 0, -1] });
  });
});

describe("the place of the 3D file", () => {
  it.each<[Unit, number]>([["mm", 1000], ["m", 1], ["in", 1 / 0.0254]])("is converted from %s and back", (unit, perMetre) => {
    const place = { unit, offset: [447_000, 5_413_000] as [number, number] };
    const [x, y] = [447_123.5 * perMetre, 5_412_987.25 * perMetre];
    const point = toFile([x, y], 2.5 * perMetre, place);
    expect(point[0]).toBeCloseTo(123.5, 6);
    expect(point[1]).toBeCloseTo(2.5, 9);
    expect(point[2]).toBeCloseTo(12.75, 6);
    const back = toDrawing(point, place);
    expect(back[0] / x).toBeCloseTo(1, 12);
    expect(back[1] / y).toBeCloseTo(1, 12);
    expect(back[2]).toBeCloseTo(2.5 * perMetre, 6);
  });
});

const file = (): ArrayBuffer => new Uint8Array(readFileSync(new URL("./files/house.glb", import.meta.url))).buffer;

describe("reading the 3D file", () => {
  // Written by the processor: 5 × 4 m between the centre lines of walls of 300 mm, in millimetres.
  const place = { unit: "mm" as const, offset: [447_000, 5_413_000] as [number, number] };
  const at = (x: number, y: number, height: number) => toFile([447_123_456 + x, 5_412_987_654 + y], height, place);
  const expectBox = (box: Box, min: Vec3, max: Vec3) => {
    // North is -Z, so the lowest Y of the drawing is the highest Z.
    for (const [axis, value] of [min[0], min[1], max[2], max[0], max[1], min[2]].entries()) {
      expect([box.min[0], box.min[1], box.min[2], box.max[0], box.max[1], box.max[2]][axis]).toBeCloseTo(value, 5);
    }
  };

  it("finds every element with its ID, its place and its edges", async () => {
    const { parts, box } = await readSolid(file());
    expect(parts.map(({ key, kind, name }) => [key, kind, name])).toEqual([
      ["o0", "external_wall", "External wall 1"],
      ["o1", "external_wall", "External wall 2"],
      ["o2", "external_wall", "External wall 3"],
      ["o3", "external_wall", "External wall 4"],
      ["inner", "internal_wall", "Internal wall 1"],
      ["post", "column", "Column 1"],
      ["Floor 1", "slab", "Floor 1"],
      ["up", "stair", "Stair 1"],
      ["Roof 1", "roof", "Roof 1"],
    ]);
    // The roof goes on for 400 mm beyond the walls. Its ridge is above the middle of the house.
    const top = 3000 + 2150 * Math.tan(Math.PI / 6) + 200 / Math.cos(Math.PI / 6);
    expectBox(box, at(-550, -550, -200), at(5550, 4550, top));
    const edges = Object.fromEntries(parts.map((part) => [part.key, part.edges.getAttribute("position").count / 2]));
    // Without the edges between triangles: 12 of a box, 12 more around a window, 24 of a wall with a door.
    expect(edges).toMatchObject({ o0: 24, inner: 24, post: 12, "Floor 1": 12 });
    expect(parts.find(({ kind }) => kind === "slab")?.color).toBe("#96928c");
  });

  it("shows the flights and landings of a stair as one element", async () => {
    const { parts } = await readSolid(file());
    const stair = parts.find(({ kind }) => kind === "stair")!;
    // Made of timber. The others have no material.
    expect(stair.color).toBe("#b98a57");
    // Two flights of 8 steps, 175 mm each. The last step up is the next floor itself.
    expectBox(stair.box, at(200, 500, 0), at(2600, 3000, 2625));
    const points = stair.geometry.getAttribute("position");
    const place = Array.from({ length: points.count }, (_, index) => points.getX(index) + stair.position.x);
    expect(Math.min(...place)).toBeCloseTo(stair.box.min[0], 5);
    expect(Math.max(...place)).toBeCloseTo(stair.box.max[0], 5);
  });

  it("finds the doors and windows as they were cut", async () => {
    const { parts } = await readSolid(file());
    const openings = new Map(parts.flatMap((part) => part.openings.map((item) => [item.key, { ...item, wall: part.key }])));
    expect([...openings.values()].map(({ key, kind, wall }) => [key, kind, wall])).toEqual([
      ["window", "window", "o0"],
      ["door", "door", "inner"],
    ]);
    expectBox(openings.get("window")!.box, at(900, -150, 900), at(2100, 150, 2100));
    expectBox(openings.get("door")!.box, at(2950, 550, 0), at(3050, 1450, 2100));
  });

  it("refuses anything else", async () => {
    await expect(readSolid(new TextEncoder().encode("not a model").buffer as ArrayBuffer)).rejects.toThrow();
    const text = Buffer.from(file()).toString("latin1").replace('"kind":"slab"', '"kind":"moon"');
    await expect(readSolid(new Uint8Array(Buffer.from(text, "latin1")).buffer)).rejects.toThrow();
  });

  it("puts a box around several others", () => {
    const boxes: Box[] = [{ min: [0, 0, 0], max: [1, 1, 1] }, { min: [-2, 0.5, 0], max: [0, 3, 0.5] }];
    expect(around(boxes)).toEqual({ min: [-2, 0, 0], max: [1, 3, 1] });
    expect(around([])).toBeNull();
  });
});

describe("the ends of the selected wall", () => {
  const place = { unit: "mm" as const, offset: [0, 0] as [number, number] };
  const parts = [{ key: "middle", box: { min: [3.95, 0, -4], max: [4.05, 2.8, 0] } satisfies Box }];
  const labels = (...ids: string[]) => endLabels(house(), new Set(ids), parts, place);

  it("are marked on top of the wall, also for a door in it", () => {
    const [a, b] = labels("middle");
    expect(a).toEqual({ text: "A", at: [4, 2.8, 0] });
    expect(b).toEqual({ text: "B", at: [4, 2.8, -4] });
    expect(labels("door")).toEqual(labels("middle"));
  });

  it("are not marked without one wall in the 3D model", () => {
    expect(labels()).toEqual([]);
    expect(labels("middle", "south")).toEqual([]);
    expect(labels("south")).toEqual([]);
  });
});
