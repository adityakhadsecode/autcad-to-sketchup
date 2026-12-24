/** What a person should look at before the plan is used: problems, and results that are not certain. */
import type { BuildingModel, DetectionReport, ModelIssue, Point, Resolution } from "@planform/shared";
import { plural } from "@/lib/format";
import { type ElementKind, type ModelElement, elementsOf, findWall } from "./edit";
import { lengthOf, pointAt } from "./lines";

/** Below this, a result is shown as uncertain. */
export const SURE = 0.7;

export interface ReviewItem {
  key: string;
  severity: ModelIssue["severity"];
  message: string;
  places: { point: Point; elementIds: string[] }[];
}

export const isUncertain = ({ element }: ModelElement) => element.source.confidence < SURE;

export function elementCenter(model: BuildingModel, { kind, element }: ModelElement): Point | null {
  switch (kind) {
    case "wall":
      return pointAt(element, lengthOf(element) / 2);
    case "opening": {
      const wall = findWall(model, element.wall_id);
      return wall && pointAt(wall, element.position);
    }
    case "column":
    case "furniture":
      return element.shape.type === "circle" ? element.shape.center : center(element.shape.points);
    case "stair":
      return center(element.outline);
    case "room":
      return element.anchor;
  }
}

const center = (points: readonly Point[]): Point => {
  const [x, y] = [0, 1].map((axis) => points.reduce((sum, point) => sum + point[axis]!, 0) / points.length);
  return [x!, y!];
};

function placeOf(model: BuildingModel, element: ModelElement): ReviewItem["places"] {
  const point = elementCenter(model, element);
  return point ? [{ point, elementIds: [element.element.id] }] : [];
}

const RANK = { error: 0, warning: 1, info: 2 };
const NOUNS: Record<ElementKind, [one: string, many: string]> = {
  wall: ["wall", "walls"],
  opening: ["opening", "openings"],
  column: ["column", "columns"],
  stair: ["stair", "stairs"],
  furniture: ["piece of furniture", "pieces of furniture"],
  room: ["room name", "room names"],
};

/** Problems with the same message are one item with several places. */
export function reviewItems(
  model: BuildingModel,
  resolution: Resolution,
  report: DetectionReport,
): ReviewItem[] {
  const elements = elementsOf(model);
  const items = new Map<string, ReviewItem>();
  if (model.walls.length === 0) {
    const message = "There are no walls. Say below which layers hold them, or draw them with the Wall tool.";
    items.set("no walls", { key: "no walls", severity: "error", message, places: [] });
  }
  for (const issue of [...resolution.issues, ...report.issues]) {
    const elementIds = issue.element_ids.filter((id) => elements.has(id));
    // The problem went away together with its elements.
    if (issue.element_ids.length > 0 && elementIds.length === 0) continue;
    const { severity, message } = issue;
    const key = `${issue.code} ${message}`;
    const item = items.get(key) ?? { key, severity, message, places: [] };
    items.set(key, item);
    if (issue.location) item.places.push({ point: issue.location, elementIds });
    else for (const id of elementIds) item.places.push(...placeOf(model, elements.get(id)!));
  }
  for (const element of elements.values()) {
    // A missing thickness is a problem of its own.
    const listed = element.kind === "wall" && element.element.thickness === null;
    if (listed || !isUncertain(element)) continue;
    const key = `uncertain ${element.kind}`;
    const item: ReviewItem = items.get(key) ?? { key, severity: "info", message: "", places: [] };
    items.set(key, item);
    item.places.push(...placeOf(model, element));
    const one = item.places.length === 1;
    const noun = plural(item.places.length, ...NOUNS[element.kind]);
    item.message = `${noun} ${one ? "is" : "are"} not certain. Check ${one ? "it" : "them"}.`;
  }
  return [...items.values()].sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}
