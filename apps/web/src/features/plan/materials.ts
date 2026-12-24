/** Materials of a plan: what can be chosen, and what an element or a kind is made of. */
import {
  type BuildingModel,
  type FinishKind,
  MODEL_LIMITS,
  type Material,
  type Resolution,
  type Wall,
} from "@planform/shared";

/** To start from. A material can be renamed and get another colour. */
export const PRESETS: readonly Omit<Material, "id">[] = [
  { name: "Brick", color: "#a5563f" },
  { name: "Concrete", color: "#a3a39e" },
  { name: "Plaster", color: "#ece8df" },
  { name: "Stone", color: "#b5a88e" },
  { name: "Tiles", color: "#c7bcab" },
  { name: "Timber", color: "#b98a57" },
  { name: "Steel", color: "#8a929a" },
  { name: "Marble", color: "#dcdad5" },
];

/** What the choice of a material can stand for, besides the ID of one. */
export const AS_KIND = "";
const PRESET = "preset:";

export const isFull = ({ materials }: BuildingModel) => materials.length >= MODEL_LIMITS.materials;

export const presetsLeft = ({ materials }: BuildingModel) => {
  const taken = new Set(materials.map(({ name }) => name.toLowerCase()));
  return PRESETS.filter(({ name }) => !taken.has(name.toLowerCase()));
};

export const presetValue = ({ name }: Omit<Material, "id">) => `${PRESET}${name}`;

export const presetOf = (value: string) =>
  value.startsWith(PRESET) ? (PRESETS.find((preset) => presetValue(preset) === value) ?? null) : null;

export const findMaterial = ({ materials }: BuildingModel, id: string | null) =>
  materials.find((material) => material.id === id) ?? null;

/** A name that no other material has: "Brick 2" when there is a "Brick". */
export function freeName({ materials }: BuildingModel, name: string, except?: string): string {
  const taken = new Set(materials.filter(({ id }) => id !== except).map((item) => item.name.toLowerCase()));
  let result = name;
  for (let number = 2; taken.has(result.toLowerCase()); number++) result = `${name} ${number}`;
  return result;
}

export const wallKind = (wall: Wall, resolution: Pick<Resolution, "walls">): FinishKind => {
  const side = wall.classification ?? resolution.walls.find(({ wall_id }) => wall_id === wall.id)?.exposure;
  return side ? `${side}_wall` : "wall";
};

export const FINISH_NAMES: Record<FinishKind, string> = {
  external_wall: "External walls",
  internal_wall: "Internal walls",
  wall: "Other walls",
  column: "Columns",
  slab: "Floors",
  stair: "Stairs",
  furniture: "Furniture",
  roof: "Roof",
};

/** The kinds that this plan has, or for which something is set. */
export function finishKinds(model: BuildingModel, resolution: Pick<Resolution, "walls">): FinishKind[] {
  const present = new Set<FinishKind>(model.walls.map((wall) => wallKind(wall, resolution)));
  if (model.columns.length) present.add("column");
  if (model.heights.slab !== null) present.add("slab");
  if (model.stairs.length) present.add("stair");
  if (model.furniture.length) present.add("furniture");
  if (model.roof) present.add("roof");
  return (Object.keys(FINISH_NAMES) as FinishKind[]).filter(
    (kind) => present.has(kind) || model.finishes[kind] !== null,
  );
}

/** The elements that can have a material of their own. */
export const withMaterial = ({ walls, columns, stairs, furniture }: BuildingModel) => [
  ...walls,
  ...columns,
  ...stairs,
  ...furniture,
];

/** How many elements have this material of their own, and which kinds use it. */
export function usesOf(model: BuildingModel, id: string): number {
  const own = withMaterial(model).filter(({ material }) => material === id).length;
  return own + Object.values(model.finishes).filter((finish) => finish === id).length;
}
