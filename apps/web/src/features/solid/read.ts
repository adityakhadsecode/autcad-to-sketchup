/** Reads the GLB file of a 3D model and finds out what each object in it is. */
import { type OpeningKind, type SolidExtras, type SolidKind, solidExtrasSchema } from "@planform/shared";
import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  EdgesGeometry,
  Mesh,
  Vector3,
} from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import type { Box } from "./camera";
import type { Vec3 } from "./place";

/** One wall, column, floor, stair, piece of furniture or roof. */
export interface Part {
  /** The ID of the element in the plan. Floors and roofs are not in the plan and go by their names. */
  key: string;
  kind: SolidKind;
  name: string;
  /** "#d6d1c8" */
  color: string;
  geometry: BufferGeometry;
  edges: BufferGeometry;
  /** Place of the geometry in the file. */
  position: Vector3;
  box: Box;
  openings: OpeningPart[];
}

/** The empty space of a door, window or passage. */
export interface OpeningPart {
  key: string;
  kind: OpeningKind;
  geometry: BufferGeometry;
  edges: BufferGeometry;
  box: Box;
}

export interface SolidModel {
  parts: Part[];
  /** Around everything. */
  box: Box;
}

const vec = ({ x, y, z }: Vector3): Vec3 => [x, y, z];

function boxOf(geometry: BufferGeometry, position: Vector3): Box {
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox!.clone().translate(position);
  return { min: vec(min), max: vec(max) };
}

/** Steps between the flat pieces of a curve turn by less than this. They are no edges, unlike the hips of a roof. */
const CURVE_DEGREES = 16;
const edgesOf = (geometry: BufferGeometry, kind?: SolidExtras["kind"]) =>
  new EdgesGeometry(geometry, kind === "roof" ? undefined : CURVE_DEGREES);

/** The space between two faces of a wall, with its faces outwards or inwards. See `corners` in the schema. */
function prism({ corners, bottom, top }: NonNullable<SolidExtras["openings"]>[number]): BufferGeometry {
  const points = [bottom, top].flatMap((height) => corners.flatMap(([x, z]) => [x, height, z]));
  const count = corners.length;
  const sides = corners.flatMap((_, at) => {
    const next = (at + 1) % count;
    return [at, next, next + count, at, next + count, at + count];
  });
  const caps = corners.slice(1, count / 2).flatMap((_, at) => {
    const [a, b, c, d] = [at, at + 1, count - 2 - at, count - 1 - at] as const;
    return [a, c, b, a, d, c, a + count, b + count, c + count, a + count, c + count, d + count];
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(points), 3));
  geometry.setIndex([...sides, ...caps]);
  return geometry;
}

/** Throws when this is not a file of this application. */
export async function readSolid(file: ArrayBuffer): Promise<SolidModel> {
  const { scene } = await new GLTFLoader().parseAsync(file, "");
  scene.updateMatrixWorld(true);
  const parts = new Map<string, Part>();
  scene.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const extras = solidExtrasSchema.parse(object.userData);
    const geometry = object.geometry as BufferGeometry;
    // The nodes of the file are only moved, never turned or scaled.
    const position = new Vector3().setFromMatrixPosition(object.matrixWorld);
    // Loading replaces the spaces in names.
    const name = object.name.replaceAll("_", " ");
    const key = extras.id ?? name;
    const before = parts.get(key);
    if (before) {
      // The flights and landings of a stair are separate solids in the file, but one element here.
      join(before, geometry, position);
      return;
    }
    parts.set(key, {
      key,
      kind: extras.kind,
      name: extras.part_of ?? name,
      color: `#${object.material.color.getHexString()}`,
      geometry,
      edges: edgesOf(geometry, extras.kind),
      position,
      box: boxOf(geometry, position),
      openings: (extras.openings ?? []).map((opening) => {
        const space = prism(opening);
        return {
          key: opening.id,
          kind: opening.kind,
          geometry: space,
          edges: edgesOf(space),
          box: boxOf(space, position),
        };
      }),
    });
  });
  if (!parts.size) throw new Error("The file has no objects");
  const all = [...parts.values()];
  return { parts: all, box: around(all.map(({ box }) => box))! };
}

function join(part: Part, geometry: BufferGeometry, position: Vector3): void {
  const { x, y, z } = position.clone().sub(part.position);
  const moved = geometry.clone().translate(x, y, z);
  const joined = mergeGeometries([part.geometry, moved]);
  const edges = mergeGeometries([part.edges, new EdgesGeometry(moved)]);
  if (!joined || !edges) throw new Error("The parts of an element do not match");
  part.geometry = joined;
  part.edges = edges;
  part.box = boxOf(joined, part.position);
}

/** The smallest box around others, or null when there are none. */
export function around(boxes: readonly Box[]): Box | null {
  if (!boxes.length) return null;
  const all = new Box3();
  for (const { min, max } of boxes) all.expandByPoint(new Vector3(...min)).expandByPoint(new Vector3(...max));
  return { min: vec(all.min), max: vec(all.max) };
}

/** Frees the memory on the graphics card. The model can still be shown again. */
export function release({ parts }: SolidModel): void {
  for (const part of parts) {
    for (const { geometry, edges } of [part, ...part.openings]) {
      geometry.dispose();
      edges.dispose();
    }
  }
}
