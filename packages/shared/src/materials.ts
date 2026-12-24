import type { Material } from "./schemas/model";

/** Materials to start from. In a plan, they can be renamed and get another colour. */
export const MATERIAL_PRESETS: readonly Omit<Material, "id">[] = [
  { name: "Brick", color: "#a5563f" },
  { name: "Concrete", color: "#a3a39e" },
  { name: "Plaster", color: "#ece8df" },
  { name: "Stone", color: "#b5a88e" },
  { name: "Tiles", color: "#c7bcab" },
  { name: "Timber", color: "#b98a57" },
  { name: "Steel", color: "#8a929a" },
  { name: "Marble", color: "#dcdad5" },
];
