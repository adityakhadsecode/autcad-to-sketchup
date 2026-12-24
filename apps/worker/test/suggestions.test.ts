import {
  type BuildingModel,
  type DetectionResult,
  type Point,
  type Project,
  type Resolution,
  type Suggestion,
  suggestionSchema,
} from "@planform/shared";
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { numbersIn, readAnswer } from "../src/services/ai-edits";
import { MAX_LISTED, describePlan } from "../src/services/plan-brief";
import { Client, RESOLUTION, buildingModel, deliver, detection, env, errorCode, lastJobId, parsed, send } from "./helpers";

const source = { method: "rules" as const, confidence: 0.9, entity_ids: [], evidence: [] };
const at = (x: number, y: number): Point => [x, y];
const box = (left: number, bottom: number, right: number, top: number): Point[] => [
  at(left, bottom),
  at(right, bottom),
  at(right, top),
  at(left, top),
];

/** A bedroom and a hall next to each other, 6 × 4 m, with a door between them and one to the outside. */
function house(): { model: BuildingModel; resolution: Resolution } {
  const wall = (id: string, start: Point, end: Point, thickness = 200) => ({
    ...buildingModel().walls[0]!,
    id,
    start,
    end,
    thickness,
  });
  const opening = (id: string, wall_id: string, position: number, kind: "door" | "window" = "door") => ({
    ...buildingModel().openings[0]!,
    id,
    wall_id,
    position,
    kind,
  });
  const piece = (id: string, kind: "bed" | "chair", points: Point[], front: number | null = null) => ({
    id,
    kind,
    shape: { type: "polygon" as const, points },
    front,
    height: null,
    material: null,
    source,
  });
  const model: BuildingModel = {
    ...buildingModel(),
    walls: [
      wall("wall-south", at(0, 0), at(6000, 0)),
      wall("wall-east", at(6000, 0), at(6000, 4000)),
      wall("wall-north", at(6000, 4000), at(0, 4000)),
      wall("wall-west", at(0, 4000), at(0, 0)),
      wall("wall-middle", at(4000, 0), at(4000, 4000), 100),
    ],
    openings: [
      opening("front-door", "wall-east", 2000),
      opening("bedroom-door", "wall-middle", 1000),
      opening("bedroom-window", "wall-south", 1500, "window"),
    ],
    furniture: [
      piece("the-bed", "bed", box(1000, 2000, 2400, 3900), 270),
      piece("the-chair", "chair", box(5000, 3000, 5450, 3400)),
    ],
    rooms: [
      { id: "room-bed", name: "Bedroom", anchor: at(2000, 2000), source },
      { id: "room-hall", name: "Hall", anchor: at(5000, 2000), source },
    ],
    materials: [{ id: "m1", name: "Oak", color: "#aa8855" }],
  };
  const exposure = (wall_id: string) => ({
    wall_id,
    footprint: [],
    exposure: wall_id === "wall-middle" ? ("internal" as const) : ("external" as const),
  });
  const space = (room_id: string, points: Point[], area: number) => ({
    room_id,
    boundary: [points],
    area,
    label_point: at(points[0]![0], points[0]![1]),
  });
  return {
    model,
    resolution: {
      ...RESOLUTION,
      walls: model.walls.map(({ id }) => exposure(id)),
      rooms: [
        space("room-bed", box(100, 100, 3950, 3900), 3850 * 3800),
        space("room-hall", box(4050, 100, 5900, 3900), 1850 * 3800),
      ],
    },
  };
}

type Listed = Record<string, unknown> & { id: string };
const listOf = (plan: Record<string, unknown>, key: string) => plan[key] as Listed[];

describe("the description of a plan", () => {
  it("says which rooms are next to walls and doors", () => {
    const { model, resolution } = house();
    const { plan } = describePlan(model, resolution, ["wall-middle", "bedroom-door", "gone"]);
    expect(listOf(plan, "rooms")).toEqual([
      { id: "r1", name: "Bedroom", area_m2: 14.6, at: [33, 50] },
      { id: "r2", name: "Hall", area_m2: 7, at: [83, 50] },
    ]);
    const walls = listOf(plan, "walls");
    expect(walls[0]).toEqual({
      id: "w1",
      position: "external",
      runs: "left-right",
      length: 6000,
      thickness: 200,
      rooms: ["r1", "r2", "outside"],
      at: [50, 0],
    });
    expect(walls[4]).toMatchObject({ position: "internal", runs: "up-down", thickness: 100, rooms: ["r1", "r2"] });
    expect(listOf(plan, "openings").map(({ id, kind, between }) => [id, kind, between])).toEqual([
      ["o1", "door", ["r2", "outside"]],
      ["o2", "door", ["r1", "r2"]],
      ["o3", "window", ["r1", "outside"]],
    ]);
    // Seen from its foot end, the bed is as wide as it is from left to right.
    expect(listOf(plan, "furniture")[0]).toMatchObject({ id: "f1", kind: "bed", width: 1400, depth: 1900, room: "r1" });
    expect(plan.selected).toEqual(["w5", "o2"]);
    expect(plan.groups).toEqual({
      all_walls: 5,
      external_walls: 4,
      internal_walls: 1,
      all_doors: 2,
      all_windows: 1,
      all_furniture: 2,
      all_furniture_bed: 1,
      all_furniture_chair: 1,
      all_rooms: 2,
      selected: 2,
    });
    expect(plan.materials).toEqual(expect.arrayContaining(["Oak", "Brick"]));
  });

  it("measures curved walls along the curve", () => {
    const { model, resolution } = house();
    const walls = model.walls.map((wall) => (wall.id === "wall-east" ? { ...wall, bulge: 1 } : wall));
    const { plan } = describePlan({ ...model, walls }, resolution, []);
    // Half a circle with a radius of 2 m, on the right of the house.
    expect(listOf(plan, "walls")[1]).toMatchObject({ length: 6283, curve_radius: 2000, at: [100, 50], rooms: ["outside"] });
    expect(listOf(plan, "walls")[0]).not.toHaveProperty("curve_radius");
    expect(listOf(plan, "openings")[0]).toMatchObject({ id: "o1", wall: "w2", width: 900 });
  });

  it("holds neither IDs nor coordinates of the plan", () => {
    const { model, resolution } = house();
    const text = JSON.stringify(describePlan(model, resolution, []).plan);
    for (const { id } of [...model.walls, ...model.openings, ...model.furniture, ...model.rooms]) {
      expect(text).not.toContain(id);
    }
    // The same house far away from the origin is described with the same words.
    const isPoint = (value: unknown): value is Point =>
      Array.isArray(value) && value.length === 2 && value.every((item) => typeof item === "number");
    const far = JSON.parse(
      JSON.stringify({ model, resolution }, (_, value: unknown) =>
        isPoint(value) ? [value[0] + 700_000, value[1] + 5_400_000] : value,
      ),
    ) as ReturnType<typeof house>;
    expect(JSON.stringify(describePlan(far.model, far.resolution, []).plan)).toBe(text);
  });

  it("finds elements by their name or group, but only of the right kind", () => {
    const { model, resolution } = house();
    const { find, hasMaterial } = describePlan(model, resolution, ["wall-middle", "bedroom-door"]);
    expect(find("o2", ["opening"])).toEqual(["bedroom-door"]);
    expect(find("o2", ["wall"])).toBeNull();
    expect(find("internal_walls", ["wall"])).toEqual(["wall-middle"]);
    expect(find("selected", ["opening"])).toEqual(["bedroom-door"]);
    expect(find("selected", ["stair"])).toBeNull();
    expect(find("bedroom-door", ["opening"])).toBeNull();
    expect(find("w99", ["wall"])).toBeNull();
    expect(find("constructor", ["wall"])).toBeNull();
    expect([hasMaterial("oak"), hasMaterial(" BRICK "), hasMaterial("Gold")]).toEqual([true, true, false]);
  });

  it("lists only the selection of a very large plan, quickly, and still knows its groups", () => {
    const model = buildingModel(4000);
    const resolution: Resolution = {
      ...RESOLUTION,
      rooms: Array.from({ length: 1500 }, (_, index) => ({
        room_id: null,
        boundary: [box(0, index * 1000 + 100, 5000, index * 1000 + 900)],
        area: 4_000_000,
        label_point: at(1, 1),
      })),
    };
    const start = performance.now();
    const { plan, find } = describePlan(model, resolution, model.walls.map(({ id }) => id));
    expect(performance.now() - start).toBeLessThan(1500);
    expect(listOf(plan, "walls")).toHaveLength(MAX_LISTED);
    expect(plan.incomplete).toBeTruthy();
    expect(find("all_walls", ["wall"])).toHaveLength(4000);
    expect(JSON.stringify(plan).length).toBeLessThan(120_000);
    expect(listOf(describePlan(model, resolution, []).plan, "walls")).toEqual([]);
  });

  it("copes with an empty plan", () => {
    const { plan } = describePlan(buildingModel(0), RESOLUTION, []);
    expect(plan).toMatchObject({ groups: {}, rooms: [], walls: [], roof: "none" });
  });
});

describe("the answer of the AI", () => {
  const read = (instruction: string, edits: unknown[], selection: string[] = []) => {
    const { model, resolution } = house();
    const brief = describePlan(model, resolution, selection);
    return readAnswer({ edits, note: null }, brief, numbersIn(instruction, model.unit), model.unit);
  };
  const only = (instruction: string, edit: unknown, selection?: string[]) => {
    const { edits, dropped } = read(instruction, [edit], selection);
    return dropped ? "dropped" : edits[0];
  };

  it("becomes changes with real IDs, and sizes in the unit of the plan", () => {
    expect(
      read("doors 0.9 m wide, inner walls 5 cm thicker, 35° roof, storey 9 ft", [
        { do: "openings", targets: ["all_doors"], width: "n1" },
        { do: "walls", targets: ["internal_walls", "w5"], thickness: "+n2" },
        { do: "roof", form: "gable", pitch: "n3", overhang: null },
        { do: "heights", wall: "n4", door: null },
      ]),
    ).toEqual({
      edits: [
        { do: "openings", targets: ["front-door", "bedroom-door"], width: { change: "set", value: 900 } },
        { do: "walls", targets: ["wall-middle"], thickness: { change: "add", value: 50 } },
        { do: "roof", form: "gable", pitch: 35, overhang: null },
        { do: "heights", wall: { change: "set", value: 2743.2 }, door: null },
      ],
      note: null,
      dropped: 0,
    });
  });

  it("can only use a number that the person wrote", () => {
    const doors = (width: unknown) => ({ do: "openings", targets: ["o1"], width });
    expect(only("doors 900 wide", doors("n1"))).toMatchObject({ width: { value: 900 } });
    for (const width of ["n2", "900", 900, "900 mm", "n1 + 100", "2*n1", "", null, { change: "set", value: 900 }]) {
      expect(only("doors 900 wide", doors(width)), JSON.stringify(width)).toBe("dropped");
    }
    // An angle is no width, and a length is no angle.
    expect(only("35° please", doors("n1"))).toBe("dropped");
    expect(only("35 cm please", { do: "roof", pitch: "n1" })).toBe("dropped");
    expect(only("roof 85°", { do: "roof", pitch: "n1" })).toBe("dropped");
    expect(only("roof 6:12", { do: "roof", pitch: "n1" })).toMatchObject({ pitch: expect.closeTo(26.565, 3) });
    expect(only("move it 30 cm", { do: "move", targets: ["w5"], direction: "left", distance: "-n1" })).toBe("dropped");
  });

  it("is not used where it names something that is not in the plan", () => {
    const { edits, dropped } = read("delete it", [
      { do: "remove", targets: ["f1"] },
      { do: "remove", targets: ["f2", "f77"] },
      { do: "remove", targets: ["all_stairs"] },
      { do: "remove", targets: ["the-bed"] },
      { do: "remove", targets: "f1" },
      { do: "rename", targets: ["w1"], name: "Kitchen" },
      { do: "walls", targets: ["w1"], start: [0, 0] },
      { do: "explode", targets: ["w1"] },
      "delete everything",
      null,
    ]);
    expect(edits).toEqual([{ do: "remove", targets: ["the-bed"] }]);
    expect(dropped).toBe(9);
  });

  it("takes only what fits from a mixed selection", () => {
    const selection = ["wall-middle", "bedroom-door"];
    expect(only("10 cm", { do: "walls", targets: ["selected"], thickness: "n1" }, selection)).toMatchObject({
      targets: ["wall-middle"],
    });
    expect(only("", { do: "remove", targets: ["selected"] }, selection)).toEqual({ do: "remove", targets: selection });
    expect(only("", { do: "remove", targets: ["selected"] })).toBe("dropped");
  });

  it("names a material that exists, or brings a colour", () => {
    const material = (value: unknown) => only("", { do: "material", kinds: ["external_wall"], material: value });
    expect(material("brick")).toMatchObject({ material: { name: "brick", color: null } });
    // The colour of a known material stays as it is.
    expect(material({ name: "Oak", color: "#000000" })).toMatchObject({ material: { name: "Oak", color: null } });
    expect(material({ name: "Blue paint", color: "#3F6EA5" })).toMatchObject({ material: { color: "#3f6ea5" } });
    expect(material(null)).toMatchObject({ material: null });
    // The AI may leave the list empty that it does not use, but not both.
    expect(only("", { do: "material", targets: [], kinds: ["external_wall"], material: "Brick" })).toEqual({
      do: "material",
      kinds: ["external_wall"],
      material: { name: "Brick", color: null },
    });
    expect(only("", { do: "material", targets: [], kinds: [], material: "Brick" })).toBe("dropped");
    expect(only("", { do: "remove", targets: [] })).toBe("dropped");
    for (const value of ["Gold", { name: "Gold" }, { name: "Gold", color: "gold" }, { name: "", color: "#ffffff" }]) {
      expect(material(value), JSON.stringify(value)).toBe("dropped");
    }
  });

  it("has a note of limited length on one line, and a limited number of changes", () => {
    const { model, resolution } = house();
    const brief = describePlan(model, resolution, []);
    const many = Array.from({ length: 250 }, () => ({ do: "remove", targets: ["f1"] }));
    const { edits, note, dropped } = readAnswer({ edits: many, note: `Which\n\none? ${"x".repeat(1000)}` }, brief, new Map(), "mm");
    expect(edits).toHaveLength(200);
    expect(dropped).toBe(50);
    expect(note).toHaveLength(400);
    expect(note).toMatch(/^Which one\? x/);
    expect(readAnswer({ edits: [], note: "  " }, brief, new Map(), "mm").note).toBeNull();
  });
});

describe("asking for changes", () => {
  const AI_KEY = "test-key-of-the-ai";
  const ai = vi.fn<(request: { system: string; input: Record<string, unknown> }) => Response>();
  const completion = (content: unknown) =>
    Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }] });
  let client: Client;
  let project: Project;
  let errorLog: MockInstance<typeof console.error>;
  const ask = (instruction = "Delete the bed", { revision = 1, selection = [] as string[] } = {}, by = client) =>
    by.request("POST", `/projects/${project.id}/suggestions`, {
      body: JSON.stringify({ instruction, revision, selection }),
    });
  const suggestion = async (response: Promise<Response>) => suggestionSchema.parse(await (await response).json<Suggestion>());

  beforeEach(async () => {
    (env as { AI_API_KEY?: string }).AI_API_KEY = AI_KEY;
    send.mockReset().mockResolvedValue(undefined);
    ai.mockReset().mockImplementation(() => completion({ edits: [{ do: "remove", targets: ["f1"] }], note: null }));
    vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit) => {
      const url = new URL(input);
      const body = await new Response(init.body).text();
      if (url.host === "api.deepseek.com") {
        const { messages } = JSON.parse(body);
        return ai({ system: messages[0].content, input: JSON.parse(messages[1].content) });
      }
      const result: Partial<DetectionResult> = house();
      return url.pathname === "/v1/parse" ? parsed() : Response.json(detection(result));
    });
    vi.stubGlobal("scheduler", { wait: async () => {} });
    errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    client = await Client.create();
    project = await client.createProject();
    await client.upload(project.id);
    await deliver(lastJobId());
    await deliver(lastJobId());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (env as { AI_API_KEY?: string }).AI_API_KEY;
  });

  it("sends the request, its numbers and the described plan, and changes nothing", async () => {
    const answer = await suggestion(ask("Make this door 90 cm wide", { selection: ["bedroom-door"] }));
    expect(answer).toEqual({ edits: [{ do: "remove", targets: ["the-bed"] }], note: null, dropped: 0 });
    const { system, input } = ai.mock.lastCall![0];
    expect(system).toContain("json");
    expect(input).toMatchObject({
      request: "Make this door 90 cm wide",
      numbers: { n1: "90 cm" },
      plan: { unit: "mm", selected: ["o2"] },
    });
    expect((await client.json("GET", `/projects/${project.id}`)).model).toMatchObject({ revision: 1, edited: false });
  });

  it("is only possible with a key", async () => {
    delete (env as { AI_API_KEY?: string }).AI_API_KEY;
    const response = await ask();
    expect([response.status, await errorCode(response)]).toEqual([503, "ai_unavailable"]);
    expect(ai).not.toHaveBeenCalled();
  });

  it("is only possible for one's own project, and for the plan as it is now", async () => {
    expect((await ask("x", {}, await Client.create())).status).toBe(404);
    const response = await ask("x", { revision: 2 });
    expect([response.status, await errorCode(response)]).toEqual([409, "conflict"]);
    expect(ai).not.toHaveBeenCalled();
  });

  it("does not guess what a number means", async () => {
    const response = await ask("Storey height 2,800");
    expect(response.status).toBe(400);
    expect((await response.json<{ error: { message: string } }>()).error.message).toBe(
      "“2,800” can be read in two ways. Write it without the comma.",
    );
    expect(ai).not.toHaveBeenCalled();
  });

  it.each([
    ["does not work", () => new Response("the plan of Mrs Smith", { status: 500 }), 3],
    ["refuses the key", () => new Response("the plan of Mrs Smith", { status: 401 }), 1],
    ["writes prose", () => completion("Sure! I deleted the bed."), 3],
    ["leaves out the edits", () => completion({ note: "Done" }), 3],
  ])("ends with a clear message when the AI %s", async (_, answer, tries) => {
    ai.mockImplementation(answer);
    const response = await ask();
    expect([response.status, await errorCode(response)]).toEqual([503, "ai_unavailable"]);
    expect(ai).toHaveBeenCalledTimes(tries);
    const log = JSON.stringify(errorLog.mock.calls);
    expect(log).not.toContain("Smith");
    expect(log).not.toContain(AI_KEY);
  });

  it("is limited for each user", async () => {
    const statuses = [];
    for (let index = 0; index < 11; index++) statuses.push((await ask()).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200));
    expect(statuses[10]).toBe(429);
  });
});
