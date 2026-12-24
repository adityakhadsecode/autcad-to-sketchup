import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { renderSchemas } from "../scripts/render-schemas";
import {
  NO_FURNITURE_HEIGHTS,
  buildingModelSchema,
  canonicalRequest,
  detectSignature,
  entitySchema,
  furnitureSchema,
  resolutionSchema,
  signRequest,
} from "../src/index";

const bytes = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

describe("detectSignature", () => {
  it.each([
    ["  0\r\nSECTION\r\n  2\r\nHEADER\r\n", "dxf-ascii"],
    ["0\nSECTION\n2\nHEADER\n", "dxf-ascii"],
    ["999\nCreated by LibreCAD\n999\nsecond comment\n  0\nSECTION\n", "dxf-ascii"],
    ["\u00ef\u00bb\u00bf0\nSECTION\n", "dxf-ascii"],
    ["AutoCAD Binary DXF\r\n\u001a\u0000\u0000", "dxf-binary"],
    ["AC1032\u0000\u0000\u0000", "dwg"],
    ["%PDF-1.7\n", "unknown"],
    ["PK\u0003\u0004", "unknown"],
    ["0\nSECTIONAL\n", "unknown"],
    ["", "unknown"],
  ])("%j is %s", (head, expected) => {
    expect(detectSignature(bytes(head))).toBe(expected);
  });
});

describe("request signing", () => {
  const input = { timestamp: "1700000000", method: "post", path: "/v1/parse", contentSha256: "ab".repeat(32) };

  it("produces a stable canonical form", () => {
    expect(canonicalRequest(input)).toBe(`v2\n1700000000\nPOST\n/v1/parse\n${"ab".repeat(32)}\n`);
  });

  // The same vectors are asserted in services/cad-processor/tests/test_security.py.
  it("matches the shared test vectors", async () => {
    expect(await signRequest("test-secret", input)).toBe(
      "43bd33b80d3ee48ee6d111b873803794b3df3d22fbe015f9dd2fa5c1b1c66a7e",
    );
    const detect = { ...input, path: "/v1/detect", optionsSha256: "cd".repeat(32) };
    expect(await signRequest("test-secret", detect)).toBe(
      "bf6d42fb22576c39c6d7ec3570bae717c15eff3055a42bb816cf2f4f8d3e9ab2",
    );
  });
});

describe("IR schema", () => {
  const base = { id: "e1", handle: "2F", layer: "WALL", color: null, parent: null, duplicate_of: null };

  it("accepts a closed polyline and rejects a one-point one", () => {
    const polyline = { ...base, type: "polyline", bulges: null, width: null, closed: true, closure: "flag" };
    expect(entitySchema.safeParse({ ...polyline, coordinates: [[0, 0], [5000, 0], [5000, 200]] }).success).toBe(true);
    expect(entitySchema.safeParse({ ...polyline, coordinates: [[0, 0]] }).success).toBe(false);
  });

  it("rejects non-finite coordinates", () => {
    expect(entitySchema.safeParse({ ...base, type: "line", start: [0, Number.NaN], end: [1, 1] }).success).toBe(false);
  });

  it("still reads plans that were saved before there were roofs and furniture", () => {
    const wall = { id: "a", start: [0, 0], end: [5000, 0], thickness: 200, height: null, classification: null, material: null };
    const source = { method: "user", confidence: 1, entity_ids: [], evidence: [] };
    const heights = { wall: 3000, door: null, window_sill: null, window_head: null, opening: null, slab: null };
    const saved = {
      schema_version: "1.0.0",
      unit: "mm",
      heights,
      walls: [{ ...wall, source }],
      openings: [],
      columns: [],
      stairs: [],
      rooms: [],
      finishes: { external_wall: null, internal_wall: null, wall: null, column: null, slab: null, stair: null },
    };
    const plan = buildingModelSchema.parse(saved);
    expect(plan.roof).toBeNull();
    expect(plan.walls[0]!.roof_side).toBeNull();
    expect(plan.finishes.roof).toBeNull();
    expect(plan.furniture).toEqual([]);
    expect(plan.heights.furniture).toEqual(NO_FURNITURE_HEIGHTS);
    expect(plan.finishes.furniture).toBeNull();
    expect(resolutionSchema.parse({ walls: [], rooms: [], issues: [] }).roofs).toEqual([]);

    const roof = { form: "gable", pitch: 35 };
    expect(buildingModelSchema.parse({ ...saved, roof }).roof).toEqual({ ...roof, overhang: 0, thickness: null, direction: null });
    for (const wrong of [{ pitch: 0 }, { pitch: 90 }, { overhang: -1 }, { direction: 360 }, { form: "dome" }]) {
      expect(buildingModelSchema.safeParse({ ...saved, roof: { ...roof, ...wrong } }).success).toBe(false);
    }
  });

  it("checks furniture", () => {
    const piece = {
      id: "f",
      kind: "bed",
      shape: { type: "circle", center: [0, 0], radius: 5 },
      material: null,
      source: { method: "user", confidence: 1, entity_ids: [], evidence: [] },
    };
    expect(furnitureSchema.parse(piece)).toEqual({ ...piece, front: null, height: null });
    for (const wrong of [{ kind: "spaceship" }, { front: 360 }, { front: -90 }, { height: 0 }]) {
      expect(furnitureSchema.safeParse({ ...piece, ...wrong }).success).toBe(false);
    }
  });

  it("matches the generated JSON Schema files", () => {
    for (const [name, content] of Object.entries(renderSchemas())) {
      const onDisk = readFileSync(new URL(`../json-schema/${name}`, import.meta.url), "utf8");
      expect(onDisk, `${name} is stale; run pnpm schemas:generate`).toBe(content);
    }
  });
});
