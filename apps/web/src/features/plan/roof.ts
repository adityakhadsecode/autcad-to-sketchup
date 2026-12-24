/** What the roof of a plan can do: its forms, its low side, and which walls end in a gable. */
import { type BuildingModel, type Point, type ResolvedRoof, type Resolution, type Roof, type RoofForm, type Wall, arcOf } from "@planform/shared";
import { direction, lengthOf } from "./lines";
import type { Edge } from "./stairs";

export type RoofSide = ResolvedRoof["sides"][number];

export const ROOF_NAMES: Record<RoofForm, string> = {
  flat: "Flat",
  shed: "One slope",
  gable: "Gable",
  hip: "Hip, slopes all around",
};

/** Slopes and gables can only be chosen for each wall when the form has both. */
export const hasSides = (roof: Roof | null) => roof?.form === "gable" || roof?.form === "hip";

/** From the X axis, counter-clockwise, from 0° up to 360°. */
export const angleOf = ([x, y]: Point) => ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;

/** The smallest angle between two directions, in degrees. */
export const angleBetween = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/** How far the walls are turned against the drawing, from -45° to 45°. What most of their length says. */
function turnOf(walls: readonly Wall[]): number {
  const groups: { angle: number; length: number }[] = [];
  const straight = walls.filter((wall) => !arcOf(wall));
  for (const wall of straight.sort((a, b) => lengthOf(b) - lengthOf(a))) {
    const angle = angleOf(direction(wall)) % 90;
    // 89.9° and 0.1° are the same.
    const group = groups.find((item) => Math.min(Math.abs(item.angle - angle), 90 - Math.abs(item.angle - angle)) < 1);
    if (group) group.length += lengthOf(wall);
    else groups.push({ angle, length: lengthOf(wall) });
  }
  const main = groups.sort((a, b) => b.length - a.length)[0]?.angle ?? 0;
  return main > 45 ? main - 90 : main;
}

/** The four sides of something that is turned by up to 45°, and the direction of each. */
export const edgesAt = (turn: number): { edge: Edge; direction: number }[] =>
  (["right", "top", "left", "bottom"] as const).map((edge, index) => ({
    edge,
    direction: (index * 90 + turn + 360) % 360,
  }));

/** The four sides of the building as seen in the plan. */
export const lowSides = ({ walls }: BuildingModel) => edgesAt(turnOf(walls));

/** The side where a roof with one slope is low. Null: not known, or not one of the four. */
export function lowSide(model: BuildingModel): Edge | null {
  const low = model.roof?.direction ?? null;
  if (low === null) return null;
  return lowSides(model).find((side) => angleBetween(side.direction, low) < 0.5)?.edge ?? null;
}

/** The side of the roof that lies on a wall. Null for internal walls and while there is no roof. */
export const sideAbove = ({ roofs }: Pick<Resolution, "roofs">, wallId: string): RoofSide | null =>
  roofs.flatMap(({ sides }) => sides).find(({ wall_ids }) => wall_ids.includes(wallId)) ?? null;

/** Where a side of the building faces, in degrees. Outlines run counter-clockwise. */
export const facing = ({ start, end }: RoofSide) => (angleOf(direction({ start, end })) + 270) % 360;

export const isLow = (roof: Roof | null, side: RoofSide) =>
  roof?.form === "shed" && roof.direction !== null && angleBetween(roof.direction, facing(side)) < 0.5;

/** The sides of all roofs whose ridge can run the other way: four sides, two of them gables. */
export const turnable = ({ roof }: BuildingModel, { roofs }: Pick<Resolution, "roofs">): RoofSide[][] =>
  hasSides(roof)
    ? roofs
        .map(({ sides }) => sides)
        .filter(
          (sides) =>
            sides.length === 4 &&
            sides.every(({ wall_ids, can_be_gable }) => can_be_gable && wall_ids.length > 0) &&
            sides[0]!.gable === sides[2]!.gable &&
            sides[1]!.gable === sides[3]!.gable &&
            sides[0]!.gable !== sides[1]!.gable,
        )
    : [];
