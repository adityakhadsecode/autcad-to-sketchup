/** The ends of the selected wall are called A and B in its properties, so they are marked in the view. */
import type { BuildingModel } from "@planform/shared";
import { elementsOf, findWall } from "@/features/plan/edit";
import { type Place, toFile } from "./place";
import type { Part } from "./read";
import type { Label } from "./viewer";

export function endLabels(
  model: BuildingModel,
  selection: ReadonlySet<string>,
  parts: readonly Pick<Part, "key" | "box">[],
  place: Place,
): Label[] {
  const [id] = selection;
  const selected = selection.size === 1 && id ? elementsOf(model).get(id) : undefined;
  const wall =
    selected?.kind === "wall"
      ? selected.element
      : selected?.kind === "opening"
        ? findWall(model, selected.element.wall_id)
        : null;
  const part = wall && parts.find(({ key }) => key === wall.id);
  if (!wall || !part) return [];
  return [wall.start, wall.end].map((end, index) => {
    const [x, , z] = toFile(end, 0, place);
    return { text: index ? "B" : "A", at: [x, part.box.max[1], z] };
  });
}
