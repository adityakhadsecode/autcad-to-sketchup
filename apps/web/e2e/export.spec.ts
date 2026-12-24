import { readFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import { type Page, expect, test } from "@playwright/test";
import { createProject, planReady } from "./support";

const HEIGHTS = { Storey: "3000", Doors: "2100", "Window sills": "900", "Window tops": "2100", "Floor slab": "150" };
/** The sample apartment has these, and four walls, columns or floors more of the same kinds. */
const ELEMENTS = ["External wall 4", "Internal wall 4", "Column 5", "Floor 1"];

const properties = (page: Page) => page.getByRole("complementary", { name: "Properties" });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Export 3D model" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function setHeight(page: Page, label: string, value: string) {
  const field = properties(page).getByLabel(label, { exact: true });
  await field.fill(value);
  await field.press("Enter");
}

/** Makes the 3D model of the sample from the plan view. */
async function build(page: Page) {
  await createProject(page, "apartment");
  await planReady(page);
  for (const [label, value] of Object.entries(HEIGHTS)) await setHeight(page, label, value);
  await button(page, "Create 3D model").click();
  await expect(button(page, "Open in 3D")).toBeVisible({ timeout: 30_000 });
}

async function download(page: Page, format: string): Promise<{ name: string; content: Buffer }> {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    dialog(page).getByRole("link", { name: `Download ${format}` }).click(),
  ]);
  return { name: file.suggestedFilename(), content: await readFile(await file.path()) };
}

/** The files of a ZIP archive, by its table of contents. */
function unzip(archive: Buffer): Record<string, string> {
  const files: Record<string, string> = {};
  const end = archive.lastIndexOf("PK\x05\x06");
  let entry = archive.readUInt32LE(end + 16);
  for (let left = archive.readUInt16LE(end + 10); left > 0; left--) {
    const [size, nameLength, extra, comment, start] = [
      archive.readUInt32LE(entry + 20),
      archive.readUInt16LE(entry + 28),
      archive.readUInt16LE(entry + 30),
      archive.readUInt16LE(entry + 32),
      archive.readUInt32LE(entry + 42),
    ];
    const name = archive.toString("utf8", entry + 46, entry + 46 + nameLength);
    const data = start + 30 + archive.readUInt16LE(start + 26) + archive.readUInt16LE(start + 28);
    files[name] = inflateRawSync(archive.subarray(data, data + size)).toString();
    entry += 46 + nameLength + extra + comment;
  }
  return files;
}

test("downloads the 3D model in every format", async ({ page }) => {
  await build(page);
  await button(page, "Export").click();
  await expect(dialog(page)).toContainText("In metres, 12 × 9 × 3.15 m");
  await expect(dialog(page)).toContainText("SketchUp Free");

  const dae = await download(page, "DAE");
  expect(dae.name).toBe("apartment.dae");
  const collada = dae.content.toString();
  expect(collada).toContain('<unit name="meter" meter="1"');
  for (const name of ELEMENTS) expect(collada).toContain(`name="${name.replaceAll(" ", "_")}"`);

  const glb = await download(page, "GLB");
  expect(glb.name).toBe("apartment.glb");
  expect(glb.content.subarray(0, 4).toString()).toBe("glTF");
  const { nodes } = JSON.parse(glb.content.subarray(20, 20 + glb.content.readUInt32LE(12)).toString());
  expect(nodes.map(({ name }: { name: string }) => name)).toEqual(expect.arrayContaining(ELEMENTS));

  const obj = await download(page, "OBJ");
  expect(obj.name).toBe("apartment-obj.zip");
  const files = unzip(obj.content);
  expect(Object.keys(files)).toEqual(["building.obj", "building.mtl"]);
  expect(files["building.obj"]).toContain("mtllib building.mtl");
  for (const name of ELEMENTS) expect(files["building.obj"]).toContain(`o ${name.replaceAll(" ", "_")}\n`);
  expect(files["building.mtl"]).toContain("newmtl External_wall\n");

  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
});

test("says when the files are older than the plan, and makes them again", async ({ page }) => {
  await build(page);
  await setHeight(page, "Storey", "2800");
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await button(page, "Export").click();
  await expect(dialog(page)).toContainText("These files show the plan before your last changes.");
  expect((await download(page, "DAE")).content.toString()).toContain(" 3 ");

  await dialog(page).getByRole("button", { name: "Create again" }).click();
  await expect(dialog(page)).toContainText("12 × 9 × 2.95 m", { timeout: 30_000 });
  await expect(dialog(page)).not.toContainText("before your last changes");
  expect((await download(page, "DAE")).content.toString()).toContain(" 2.8 ");
});

test("follows changes in the 3D view", async ({ page }) => {
  await build(page);
  await button(page, "Open in 3D").click();
  await setHeight(page, "Storey", "2700");
  await button(page, "Export").click();
  await expect(dialog(page)).toContainText("12 × 9 × 2.85 m", { timeout: 30_000 });
  await expect(dialog(page).getByRole("link", { name: "Download DAE" })).toBeVisible();
  await expect(dialog(page).getByText(/last changes/)).toHaveCount(0);
});

test("exports on a phone", async ({ page }) => {
  await build(page);
  await page.setViewportSize({ width: 390, height: 780 });
  await button(page, "3D").click();
  await button(page, "Export").click();
  await expect(dialog(page).getByRole("link", { name: "Download DAE" })).toBeInViewport();
  const { left, right } = await dialog(page).evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    return { left, right: element.scrollWidth > element.clientWidth ? Infinity : right };
  });
  expect(left).toBeGreaterThanOrEqual(0);
  expect(right).toBeLessThanOrEqual(390);
  await dialog(page).getByRole("button", { name: "Close" }).click();
  await expect(dialog(page)).toHaveCount(0);
});
