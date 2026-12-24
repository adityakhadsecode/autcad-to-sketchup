/** Read-only index of a parsed drawing: lookup by ID, extents, block contents and picking. */
import type { DrawingIR, Entity, EntityType, Extents, Point } from "@planform/shared";
import Flatbush from "flatbush";
import { arcPoint, distance, distanceTo, entityArc, entityExtents, mergeExtents } from "./geometry";

/** Containers are drawn through the entities expanded from them. */
export const isContainer = (entity: Entity) =>
  entity.type === "insert" || entity.type === "dimension";

/** Picking order when several entities are under the cursor. Thin things are harder to hit, so they win. */
const PICK_RANK: Partial<Record<EntityType, number>> = { text: 1, solid: 2, hatch: 3 };

const boxArea = ({ min, max }: Extents) => (max[0] - min[0]) * (max[1] - min[1]);

export class Scene {
  /** Drawn entities with their extents, in file order. */
  readonly drawn: { entity: Entity; extents: Extents }[] = [];
  readonly extents: Extents;
  private readonly byId = new Map<string, Entity>();
  private readonly childIds = new Map<string, string[]>();
  private readonly layerExtents = new Map<string, Extents>();
  private readonly index: Flatbush | null;

  constructor(readonly ir: DrawingIR) {
    for (const entity of ir.entities) {
      this.byId.set(entity.id, entity);
      if (entity.parent) {
        const siblings = this.childIds.get(entity.parent);
        if (siblings) siblings.push(entity.id);
        else this.childIds.set(entity.parent, [entity.id]);
      }
      const extents = isContainer(entity) ? null : entityExtents(entity);
      if (!extents) continue;
      this.drawn.push({ entity, extents });
      this.layerExtents.set(
        entity.layer,
        mergeExtents(this.layerExtents.get(entity.layer) ?? null, extents)!,
      );
    }
    this.extents = ir.extents ?? this.visibleExtents(new Set()) ?? { min: [0, 0], max: [1, 1] };

    this.index = this.drawn.length ? new Flatbush(this.drawn.length) : null;
    for (const { extents } of this.drawn) this.index?.add(...extents.min, ...extents.max);
    this.index?.finish();
  }

  get(id: string): Entity | undefined {
    return this.byId.get(id);
  }

  /** The drawn entities behind an entity: itself, or everything inside a block or dimension. */
  leaves(id: string): Entity[] {
    const entity = this.byId.get(id);
    if (!entity) return [];
    if (!isContainer(entity)) return [entity];
    return (this.childIds.get(id) ?? []).flatMap((child) => this.leaves(child));
  }

  extentsOf(ids: readonly string[]): Extents | null {
    return ids
      .flatMap((id) => this.leaves(id))
      .reduce<Extents | null>((all, entity) => mergeExtents(all, entityExtents(entity)), null);
  }

  visibleExtents(hiddenLayers: ReadonlySet<string>): Extents | null {
    let extents: Extents | null = null;
    for (const [layer, value] of this.layerExtents) {
      if (!hiddenLayers.has(layer)) extents = mergeExtents(extents, value);
    }
    return extents;
  }

  /** The entity drawn at `point`, at most `tolerance` drawing units away. */
  pick(point: Point, tolerance: number, hiddenLayers: ReadonlySet<string>): Entity | null {
    const [x, y] = point;
    let best: { entity: Entity; rank: number; order: number } | null = null;
    const found =
      this.index?.search(x - tolerance, y - tolerance, x + tolerance, y + tolerance) ?? [];
    for (const position of found) {
      const { entity, extents } = this.drawn[position]!;
      if (hiddenLayers.has(entity.layer)) continue;
      const distance = distanceTo(entity, point);
      if (distance > tolerance) continue;
      const rank = PICK_RANK[entity.type] ?? 0;
      // Among filled areas the smallest one is the most specific.
      const order = rank === 0 ? distance : boxArea(extents);
      if (!best || rank < best.rank || (rank === best.rank && order < best.order)) {
        best = { entity, rank, order };
      }
    }
    return best?.entity ?? null;
  }

  /** The nearest end or corner of a drawn line, at most `reach` drawing units away. */
  corner(point: Point, reach: number, hiddenLayers: ReadonlySet<string>): Point | null {
    const [x, y] = point;
    let best: Point | null = null;
    for (const position of this.index?.search(x - reach, y - reach, x + reach, y + reach) ?? []) {
      const { entity } = this.drawn[position]!;
      if (hiddenLayers.has(entity.layer)) continue;
      for (const candidate of cornersOf(entity)) {
        if (distance(candidate, point) <= (best ? distance(best, point) : reach)) best = candidate;
      }
    }
    return best;
  }
}

function cornersOf(entity: Entity): readonly Point[] {
  switch (entity.type) {
    case "line":
      return [entity.start, entity.end];
    case "polyline":
    case "solid":
      return entity.coordinates;
    case "arc": {
      const arc = entityArc(entity);
      return [arcPoint(arc, arc.start), arcPoint(arc, arc.start + arc.sweep)];
    }
    default:
      return [];
  }
}
