import { describe, expect, it } from "vitest";
import { planEditSchema, suggestEditsSchema } from "../src";

const mm = (value: number, change = "set") => ({ change, value });

describe("an edit", () => {
  it.each<object>([
    { do: "walls", targets: ["w1"], thickness: mm(150) },
    { do: "walls", targets: ["w1"], height: null, position: "external" },
    { do: "openings", targets: ["d1", "d2"], width: mm(100, "add"), swap_side: true },
    { do: "stairs", targets: ["s1"], steps: 16 },
    { do: "furniture", targets: ["f1"], turns: 1 },
    { do: "rename", targets: ["r1"], name: "Kitchen" },
    { do: "move", targets: ["w1"], direction: "left", distance: mm(300) },
    { do: "remove", targets: ["f1"] },
    { do: "material", kinds: ["external_wall"], material: { name: "Brick", color: null } },
    { do: "material", targets: ["w1"], material: null },
    { do: "heights", wall: mm(2800), furniture: { bed: mm(500), chair: null } },
    { do: "roof", form: "none" },
    { do: "roof", pitch: 35, overhang: mm(500) },
  ])("can be %j", (edit) => {
    expect(planEditSchema.parse(edit)).toEqual(edit);
  });

  it.each<[string, object]>([
    ["is of an unknown kind", { do: "draw", targets: ["w1"] }],
    ["brings coordinates", { do: "walls", targets: ["w1"], thickness: mm(150), start: [0, 0] }],
    ["brings a coordinate for a room", { do: "rename", targets: ["r1"], name: "Kitchen", anchor: [1, 2] }],
    ["changes nothing", { do: "walls", targets: ["w1"] }],
    ["has no target", { do: "remove", targets: [] }],
    ["has a negative size", { do: "walls", targets: ["w1"], thickness: mm(-1) }],
    ["has an endless size", { do: "walls", targets: ["w1"], thickness: mm(Infinity) }],
    ["moves by a difference", { do: "move", targets: ["w1"], direction: "left", distance: mm(300, "add") }],
    ["has a colour that is none", { do: "material", targets: ["w1"], material: { name: "x", color: "url(x)" } }],
    ["sets a material for nothing", { do: "material", material: null }],
    ["has an impossible slope", { do: "roof", pitch: 89 }],
    ["names an unknown height", { do: "heights", ceiling: mm(2400) }],
    ["names unknown furniture", { do: "heights", furniture: { piano: mm(1200) } }],
  ])("is refused when it %s", (_, edit) => {
    expect(planEditSchema.safeParse(edit).success).toBe(false);
  });

  it("is asked for with words", () => {
    const request = { instruction: "  Thicker walls  ", revision: 1, selection: [] };
    expect(suggestEditsSchema.parse(request).instruction).toBe("Thicker walls");
    expect(suggestEditsSchema.safeParse({ ...request, instruction: "   " }).success).toBe(false);
    expect(suggestEditsSchema.safeParse({ ...request, instruction: "x".repeat(501) }).success).toBe(false);
  });
});
