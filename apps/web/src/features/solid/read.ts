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
import type { Box } from "./camera";
import type { Vec3 } from "./place";

/** One wall, column or floor. */
export interface Part {
  /** The ID of the element in the plan. A floor is not in the plan and goes by its name. */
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

/** A box between four corners in the plan, with its faces outwards or inwards. */
function prism({ corners, bottom, top }: NonNullable<SolidExtras["openings"]>[number]): BufferGeometry {
  const points = [bottom, top].flatMap((height) => corners.flatMap(([x, z]) => [x, height, z]));
  const sides = [0, 1, 2, 3].flatMap((at) => {
    const next = (at + 1) % 4;
    return [at, next, next + 4, at, next + 4, at + 4];
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(points), 3));
  geometry.setIndex([...sides, 0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7]);
  return geometry;
}

/** Throws when this is not a file of this application. */
export async function readSolid(file: ArrayBuffer): Promise<SolidModel> {
  const { scene } = await new GLTFLoader().parseAsync(file, "");
  scene.updateMatrixWorld(true);
  const parts: Part[] = [];
  scene.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const extras = solidExtrasSchema.parse(object.userData);
    const geometry = object.geometry as BufferGeometry;
    // The nodes of the file are only moved, never turned or scaled.
    const position = new Vector3().setFromMatrixPosition(object.matrixWorld);
    // Loading replaces the spaces in names.
    const name = object.name.replaceAll("_", " ");
    parts.push({
      key: extras.id ?? name,
      kind: extras.kind,
      name,
      color: `#${object.material.color.getHexString()}`,
      geometry,
      edges: new EdgesGeometry(geometry),
      position,
      box: boxOf(geometry, position),
      openings: (extras.openings ?? []).map((opening) => {
        const space = prism(opening);
        return {
          key: opening.id,
          kind: opening.kind,
          geometry: space,
          edges: new EdgesGeometry(space),
          box: boxOf(space, position),
        };
      }),
    });
  });
  if (!parts.length) throw new Error("The file has no objects");
  return { parts, box: around(parts.map(({ box }) => box))! };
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
