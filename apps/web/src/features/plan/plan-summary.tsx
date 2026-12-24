import type { BuildingModel, Resolution } from "@planform/shared";
import { Section } from "@/features/drawing/section";
import { formatNumber } from "@/lib/format";
import { PLAN_COLORS } from "./overlay";

export interface PlanCounts {
  external: number;
  internal: number;
  door: number;
  window: number;
  opening: number;
  column: number;
  stair: number;
  furniture: number;
  room: number;
}

export function countElements(model: BuildingModel, resolution: Resolution): PlanCounts {
  const exposure = new Map(resolution.walls.map((wall) => [wall.wall_id, wall.exposure]));
  const external = model.walls.filter(
    ({ id, classification }) => (classification ?? exposure.get(id)) === "external",
  ).length;
  const openings = (kind: string) => model.openings.filter((opening) => opening.kind === kind).length;
  return {
    external,
    internal: model.walls.length - external,
    door: openings("door"),
    window: openings("window"),
    opening: openings("opening"),
    column: model.columns.length,
    stair: model.stairs.length,
    furniture: model.furniture.length,
    room: resolution.rooms.length,
  };
}

const LABELS: Record<keyof PlanCounts, string> = {
  external: "External walls",
  internal: "Internal walls",
  door: "Doors",
  window: "Windows",
  opening: "Open passages",
  column: "Columns",
  stair: "Stairs",
  furniture: "Furniture",
  room: "Enclosed rooms",
};

/** What the plan contains. Doubles as the legend for the colours on the canvas. */
export function PlanSummary({ model, resolution }: { model: BuildingModel; resolution: Resolution }) {
  const counts = countElements(model, resolution);
  return (
    <Section title="Plan">
      <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
        {(Object.keys(LABELS) as (keyof PlanCounts)[]).map((kind) => (
          <li key={kind} className={`flex items-center gap-2 ${counts[kind] ? "" : "text-faint"}`}>
            <span
              aria-hidden="true"
              className={`size-2.5 shrink-0 rounded-xs ${kind === "room" ? "border border-edge" : ""}`}
              style={kind === "room" ? undefined : { background: PLAN_COLORS[kind] }}
            />
            <span className="min-w-0 flex-1">{LABELS[kind]}</span>
            <span className="tabular-nums">{formatNumber(counts[kind])}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}
