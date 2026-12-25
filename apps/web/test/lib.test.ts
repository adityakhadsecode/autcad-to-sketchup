import { afterEach, describe, expect, it, vi } from "vitest";
import { contrast, readableColor } from "@/features/drawing/colors";
import { checkFile, suggestedName } from "@/features/upload/check-file";
import { ApiRequestError, api, toRequestError } from "@/lib/api";
import { formatArea, formatBytes, formatLength, lengthInput, parseLength, parseSlope } from "@/lib/format";

describe("format", () => {
  it("adds metres to lengths in other units", () => {
    expect(formatLength(3450, "mm")).toBe("3,450 mm (3.45 m)");
    expect(formatLength(3.45, "m")).toBe("3.45 m");
    expect(formatLength(12, "ft")).toBe("12 ft (3.658 m)");
  });

  it("never invents a unit", () => {
    expect(formatLength(3450, null)).toBe("3,450 units");
    expect(formatArea(100, null)).toBe("100 units²");
  });

  it.each([
    ["230", "mm", 230],
    [" 0.23 m", "mm", 230],
    ["0,23 m", "mm", 230],
    ["23cm", "m", 0.23],
    ["9 in", "in", 9],
    ["4'-6\"", "in", 54],
    ["4' 6", "mm", 1371.6],
    ["4'", "ft", 4],
    [".5", "m", 0.5],
    ["1,200", "mm", null], // 1200 or 1.2?
    ["-5", "mm", null],
    ["5 apples", "mm", null],
    ["", "mm", null],
  ] as const)("reads the length %j in %s", (text, unit, expected) => {
    const value = parseLength(text, unit);
    if (expected === null) expect(value).toBeNull();
    else expect(value).toBeCloseTo(expected, 9);
  });

  it.each([
    ["35", 35],
    ["35°", 35],
    [" 22,5 ° ", 22.5],
    ["6:12", 26.565],
    ["12/12", 45],
    ["50 %", 26.565],
    ["100%", 45],
    ["steep", null],
    ["-5", null],
    ["6:", null],
    ["6:12%", null],
    ["", null],
  ])("reads the slope %j", (text, expected) => {
    const value = parseSlope(text);
    if (expected === null) expect(value).toBeNull();
    else expect(value).toBeCloseTo(expected, 3);
  });

  it("writes lengths so that they can be read again", () => {
    expect(lengthInput(1234.56, "mm")).toBe("1234.6");
    expect(parseLength(lengthInput(0.23, "m"), "m")).toBe(0.23);
  });

  it("converts areas with the square of the scale", () => {
    expect(formatArea(12_000_000, "mm")).toBe("12 m²");
    expect(formatArea(100, "ft")).toBe("9.29 m²");
  });

  it("formats sizes", () => {
    expect([12, 2048, 52_428_800].map(formatBytes)).toEqual(["12 B", "2 KB", "50 MB"]);
  });
});

describe("readableColor", () => {
  it("keeps visible colours and lightens the rest", () => {
    expect(readableColor("#ffffff")).toBe("#ffffff");
    expect(readableColor("#ff0000")).toBe("#ff0000");
    for (const dark of ["#000000", "#0000ff", "#1a1a1a", "#00004c"]) {
      expect(contrast(readableColor(dark))).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("checkFile", () => {
  const config = { max_upload_bytes: 100, accepted_extensions: [".dxf"], ai_host: null, engine: "browser" as const };
  const file = (name: string, content: string) => new File([content], name);
  const dxf = "0\nSECTION\n2\nHEADER\n";

  it("accepts a DXF, whatever the case of its extension", async () => {
    expect(await checkFile(file("plan.DXF", dxf), config)).toBeNull();
  });

  it.each([
    ["plan.dwg", "AC1032", /not supported yet.*choose DXF/],
    ["plan.dxf", "AC1032\0\0", /DWG file with a \.dxf name/],
    ["plan.pdf", "%PDF-1.7", /Choose a DXF file/],
    ["plan.dxf", "%PDF-1.7", /does not contain a DXF drawing/],
    ["plan.dxf", "", /empty/],
    ["plan.dxf", dxf.repeat(20), /limit is 100 B/],
  ])("explains why %s (%j) cannot be used", async (name, content, message) => {
    expect(await checkFile(file(name, content), config)).toMatch(message);
  });

  it("suggests a readable project name", () => {
    expect(suggestedName("ground-floor_plan.v2.dxf")).toBe("ground floor plan.v2");
  });
});

describe("api", () => {
  afterEach(() => vi.unstubAllGlobals());

  const respond = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const unauthenticated = () =>
    respond(401, { error: { code: "unauthenticated", message: "Start a session first." } });

  it("starts one session for parallel requests and repeats them", async () => {
    let session = false;
    const fetch = vi.fn(async (url: string) => {
      if (url === "/api/session") {
        await new Promise((resolve) => setTimeout(resolve, 5));
        session = true;
        return new Response(null, { status: 204 });
      }
      return session ? respond(200, { projects: [] }) : unauthenticated();
    });
    vi.stubGlobal("fetch", fetch);
    expect(await Promise.all([api.listProjects(), api.listProjects()])).toEqual([[], []]);
    expect(fetch.mock.calls.filter(([url]) => url === "/api/session")).toHaveLength(1);
  });

  it("gives up when the session is refused", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      url === "/api/session" ? new Response(null, { status: 204 }) : unauthenticated(),
    );
    await expect(api.listProjects()).rejects.toMatchObject({ code: "unauthenticated" });
  });

  it("rejects data that does not match the contract", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", async () => respond(200, { projects: [{ id: 1 }] }));
    await expect(api.listProjects()).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("explains errors that do not come from the API", () => {
    expect(toRequestError(502, "<html>Bad gateway</html>").message).toMatch(/not available right now/);
    expect(toRequestError(409, '{"error":{"code":"conflict","message":"Busy."}}')).toEqual(
      new ApiRequestError("conflict", "Busy."),
    );
  });
});
