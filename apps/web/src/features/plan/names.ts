import type { FurnitureKind, OpeningKind, Role } from "@planform/shared";
import type { ElementKind } from "./edit";
import type { Tool } from "./editor";

export const ROLE_NAMES: Record<Role, string> = {
  wall: "Walls",
  door: "Doors",
  window: "Windows",
  column: "Columns",
  stair: "Stairs",
  room: "Room names",
  furniture: "Furniture",
  fixture: "Sanitary fixtures",
  slab: "Floors, slabs",
  roof: "Roof, ceiling",
  structure: "Beams, foundations",
  services: "Electrical, plumbing",
  grid: "Grid lines, axes",
  dimension: "Dimensions",
  text: "Notes, labels",
  hatch: "Hatching",
  site: "Site, plants",
  sheet: "Sheet, title block",
  other: "Something else",
};

export const OPENING_NAMES: Record<OpeningKind, string> = {
  door: "Door",
  window: "Window",
  opening: "Open passage",
};

export const FURNITURE_NAMES: Record<FurnitureKind, [one: string, many: string]> = {
  bed: ["Bed", "Beds"],
  sofa: ["Sofa", "Sofas"],
  chair: ["Chair", "Chairs"],
  table: ["Table", "Tables"],
  cabinet: ["Cabinet", "Cabinets"],
  counter: ["Counter", "Counters"],
  appliance: ["Appliance", "Appliances"],
  toilet: ["Toilet", "Toilets"],
  basin: ["Basin", "Basins"],
  bathtub: ["Bathtub", "Bathtubs"],
  shower: ["Shower", "Showers"],
  other: ["Other furniture", "Other furniture"],
};

export const ELEMENT_NAMES: Record<Exclude<ElementKind, "opening">, [one: string, many: string]> = {
  wall: ["Wall", "walls"],
  column: ["Column", "columns"],
  stair: ["Stair", "stairs"],
  furniture: ["Furniture", "pieces of furniture"],
  room: ["Room", "rooms"],
};

export const TOOL_INFO: Record<Tool, { label: string; key: string; hint: string }> = {
  select: {
    label: "Select",
    key: "V",
    hint: "Click to select, Shift+click for more. Drag a selected element to move it.",
  },
  wall: {
    label: "Wall",
    key: "W",
    hint: "Click the start, then each corner. Click the last point again to stop. To curve a wall, select it afterwards.",
  },
  door: { label: "Door", key: "D", hint: "Click the wall where the middle of the door is." },
  window: { label: "Window", key: "N", hint: "Click the wall where the middle of the window is." },
  opening: { label: "Passage", key: "O", hint: "Click the wall where the middle of the passage is." },
  column: { label: "Column", key: "C", hint: "Drag from one corner to the other, or from the centre outwards." },
  stair: { label: "Stair", key: "S", hint: "Drag from one corner of the stair to the other. Then set its form and steps." },
  furniture: {
    label: "Furniture",
    key: "U",
    hint: "Drag from one corner to the other, or from the centre outwards.",
  },
  room: { label: "Room", key: "R", hint: "Click inside a room to give it a name." },
};
