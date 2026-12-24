import type { DrawingIR, Entity, EntityOf, EntityType, Layer } from "@planform/shared";

let next = 0;

export function entity<T extends EntityType>(
  type: T,
  fields: Omit<EntityOf<T>, "type" | "id" | "handle" | "layer" | "color" | "parent" | "duplicate_of"> &
    Partial<EntityOf<T>>,
): EntityOf<T> {
  return {
    id: `e${next++}`,
    handle: null,
    layer: "0",
    color: null,
    parent: null,
    duplicate_of: null,
    type,
    ...fields,
  } as unknown as EntityOf<T>;
}

export const line = (start: [number, number], end: [number, number], layer = "0") =>
  entity("line", { start, end, layer });

export const polyline = (
  coordinates: [number, number][],
  options: { bulges?: number[]; closed?: boolean; width?: number } = {},
) =>
  entity("polyline", {
    coordinates,
    bulges: options.bulges ?? null,
    width: options.width ?? null,
    widths: null,
    closed: options.closed ?? false,
    closure: options.closed ? "flag" : "open",
  });

const layer = (name: string): Layer => ({
  name,
  color: "#ffffff",
  linetype: "Continuous",
  visible: true,
  locked: false,
  plot: true,
  entity_count: 0,
  category_hint: null,
  category_evidence: [],
});

export function drawing(entities: Entity[]): DrawingIR {
  return {
    schema_version: "1.0.0",
    source: { format: "dxf", dxf_version: "AC1032", release: "2018", encoding: "utf-8", recovered: false },
    units: {
      value: "mm",
      source: "header",
      insunits: 4,
      to_mm: 1,
      needs_confirmation: false,
      reason: "",
      candidates: [],
    },
    extents: null,
    tolerances: { coincidence: 0.001, gap: 5, flattening_ratio: 0.001 },
    layers: [...new Set(entities.map((item) => item.layer))].map(layer),
    entities,
    issues: [],
    stats: { entities: {}, source_entities: {}, skipped: {} },
  };
}
