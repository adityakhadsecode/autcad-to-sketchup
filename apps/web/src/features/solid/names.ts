import type { SolidKind } from "@planform/shared";

export const KIND_NAMES: Record<SolidKind, string> = {
  external_wall: "External walls",
  internal_wall: "Internal walls",
  wall: "Other walls",
  column: "Columns",
  slab: "Floors",
  stair: "Stairs",
  furniture: "Furniture",
  roof: "Roofs",
};
