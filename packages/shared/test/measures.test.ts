import { describe, expect, it } from "vitest";
import { measuresIn, parseLength, parseSlope } from "../src";

describe("a length", () => {
  it.each([
    ["900", 900],
    ["0,9 m", 900],
    ["90 centimetres", 900],
    ["1 Meter", 1000],
    ["10 inches", 254],
    ["4 1/2\"", 114.3],
    ["1/2 in", 12.7],
    ["2 feet", 609.6],
    ["4'-6\"", 1371.6],
    ["5' 4 1/2\"", 1638.3],
    ["4'-6 1/2\"", 1384.3],
    ["80 सेमी", 800],
    ["80 से.मी.", 800],
    ["2.5 मीटर", 2500],
    ["3 फ़ीट", 914.4],
    ["3 Fu\u00df", 914.4],
    ["1,2 me\u0300tres", 1200],
  ])("is read from %s", (text, value) => {
    expect(parseLength(text, "mm")).toBeCloseTo(value, 6);
  });

  it.each(["1,200", "6:12", "6/12", "35°", "10%", "wide", "3 rooms", "1/0 in", "constructor", "1 toString"])(
    "is not read from %s",
    (text) => {
      expect(parseLength(text, "mm")).toBeNull();
    },
  );
});

describe("the numbers in a sentence", () => {
  it.each<[string, string[]]>([
    ["Make all bedroom doors 90 cm wide", ["90 cm"]],
    ["make the doors 900mm wide and 2,1m high.", ["900mm", "2,1m"]],
    ["Storey height 2.8 metres, doors 2100", ["2.8 metres", "2100"]],
    ["hip roof at 35 degrees with 50cm overhang", ["35°", "50cm"]],
    ["pitch 6:12, or 6/12, or 50 percent, or 70 %", ["6:12", "6/12", "50%", "70 %"]],
    ["walls 4 1/2\" thick, doors 3'-0\" wide", ["4 1/2\"", "3'-0\""]],
    ["move it 2 ft 6 in to the left", ["2 ft 6 in"]],
    ["the table is 1200x800 mm", ["1200", "800 mm"]],
    ["wall W12 next to the 2nd door, area 12 m²", ["12"]],
    ["Bedroom 2: walls 150 thick", ["2", "150"]],
    ["room 5's door", ["5"]],
    ["die Wände um 5 cm dicker", ["5 cm"]],
    ["बाथरूम का दरवाज़ा 80 सेमी चौड़ा करो", ["80 सेमी"]],
    ["दीवार 15 से.मी. मोटी, ऊँचाई 3 मीटर", ["15 से.मी.", "3 मीटर"]],
    ["puertas de 80 centímetros", ["80 centímetros"]],
    // "in" is only a unit where an inch makes sense.
    ["make the doors 900 in the kitchen", ["900"]],
    ["die Türen 900 in der Küche", ["900"]],
    ["make the walls 9 in thick", ["9 in"]],
    ["make the walls 9in", ["9in"]],
    ["set the sill to 36 in.", ["36 in"]],
    // Kept in one piece, so that it can be refused.
    ["storey 2,800 mm", ["2,800 mm"]],
    ["make the doors wider", []],
  ])("%s", (text, expected) => {
    expect(measuresIn(text)).toEqual(expected);
  });

  it("can each be read as a length or a slope, except what has two meanings", () => {
    const text = "900, 0.9 m, .5m, 9 inches, 4'-6\", 4 1/2 in, 35°, 35 degrees, 6:12, 50 per cent, 2 ft";
    const found = measuresIn(text);
    expect(found).toHaveLength(11);
    for (const item of found) expect(parseLength(item, "mm") ?? parseSlope(item), item).not.toBeNull();
    for (const item of measuresIn("1,200 and 1,200 mm")) {
      expect(parseLength(item, "mm") ?? parseSlope(item), item).toBeNull();
    }
  });

  it("takes no time for a long text", () => {
    const start = performance.now();
    for (const text of ["1".repeat(500), "1 ".repeat(250), "1,111".repeat(100), "1/".repeat(250), "1' ".repeat(160)]) {
      measuresIn(text);
    }
    expect(performance.now() - start).toBeLessThan(200);
  });
});
