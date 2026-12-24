import { readFile } from "node:fs/promises";
import type { BuildingModel } from "@planform/shared";
import { type Page, expect, test } from "@playwright/test";
import { createProject, locator, planReady } from "./support";

const properties = (page: Page) => page.getByRole("complementary", { name: "Properties" });
const field = (page: Page, label: string) => properties(page).getByLabel(label, { exact: true });

async function plan(page: Page): Promise<BuildingModel> {
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  const id = page.url().split("/").at(-1);
  return (await (await page.request.get(`/api/projects/${id}/model`)).json()).model;
}

test("gives materials to elements and kinds, and exports them", async ({ page }, info) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await createProject(page, "house");
  await planReady(page);
  for (const [label, value] of [["Storey", "2.6"], ["Doors", "2.1"], ["Window sills", "0.9"], ["Window tops", "2.1"], ["Floor slab", "0.2"], ["Stairs climb", "2.8"]]) {
    await field(page, label!).fill(value!);
    await field(page, label!).press("Enter");
  }

  // One element, in the plan.
  const at = await locator(page);
  await page.mouse.click(...at(5.1, 5.2));
  await expect(properties(page).getByRole("heading", { name: "Stair" })).toBeVisible();
  await field(page, "Material").selectOption("Timber");
  await expect(field(page, "Material").locator("option:checked")).toHaveText("Timber");
  await page.keyboard.press("Escape");

  // Whole kinds, in the 3D view.
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.getByRole("button", { name: "Create 3D model" }).click();
  await expect(page.getByRole("application", { name: /^3D model/ })).toBeVisible({ timeout: 30_000 });
  await field(page, "External walls").selectOption("Brick");
  await field(page, "Floors").selectOption("Concrete");
  await expect(field(page, "Stairs").locator("option:checked")).toHaveText("None");
  await field(page, "Name of Brick").fill("Red brick");
  await field(page, "Name of Brick").press("Enter");
  await field(page, "Colour of Red brick").fill("#8c3b2a");
  await expect(field(page, "External walls").locator("option:checked")).toHaveText("Red brick");
  await page.screenshot({ path: info.outputPath("panel.png") });

  // One that is not used is not in the files. Deleting one that is used takes it off its walls.
  await properties(page).getByRole("button", { name: "Own material" }).click();
  await expect(field(page, "Name of Material")).toBeVisible();
  await field(page, "Internal walls").selectOption("Plaster");
  await properties(page).getByRole("button", { name: "Delete Plaster" }).click();
  await expect(field(page, "Internal walls").locator("option:checked")).toHaveText("None");

  const saved = await plan(page);
  const names = Object.fromEntries(saved.materials.map(({ id, name }) => [id, name]));
  expect(saved.materials.map(({ name, color }) => [name, color])).toEqual([
    ["Timber", "#b98a57"],
    ["Red brick", "#8c3b2a"],
    ["Concrete", "#a3a39e"],
    ["Material", "#b0b0b0"],
  ]);
  expect(saved.stairs.map(({ material }) => names[material!])).toEqual(["Timber"]);
  expect(names[saved.finishes.external_wall!]).toBe("Red brick");
  expect(saved.finishes).toMatchObject({ internal_wall: null, stair: null });

  // The 3D view follows the plan by itself.
  await expect(page.getByText("Updating the 3D model…")).toHaveCount(0, { timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("solid.png") });

  await page.getByRole("button", { name: "Export", exact: true }).click();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("dialog", { name: "Export 3D model" }).getByRole("link", { name: "Download DAE" }).click(),
  ]);
  const dae = await readFile(await file.path(), "utf8");
  expect([...dae.matchAll(/<material id="[^"]+" name="([^"]+)"/g)].map(([, name]) => name).sort()).toEqual([
    "Concrete",
    "Internal_wall",
    "Red_brick",
    "Timber",
  ]);
  expect(problems).toEqual([]);
});
