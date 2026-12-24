import type { BuildingModel } from "@planform/shared";
import { type Page, expect, test } from "@playwright/test";
import { createProject, locator, planReady } from "./support";

const properties = (page: Page) => page.getByRole("complementary", { name: "Properties" });
const check = (page: Page) => page.getByRole("complementary", { name: "Check" });
const field = (page: Page, label: string) => properties(page).getByLabel(label, { exact: true });
const turn = (page: Page) => properties(page).getByRole("button", { name: "Turn the ridge by 90°" });
const choice = (page: Page, group: string, name: string) =>
  properties(page).getByRole("group", { name: group }).getByRole("button", { name, exact: true });

async function enter(page: Page, label: string, value: string) {
  await field(page, label).fill(value);
  await field(page, label).press("Enter");
}

async function plan(page: Page): Promise<BuildingModel> {
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  const id = page.url().split("/").at(-1);
  return (await (await page.request.get(`/api/projects/${id}/model`)).json()).model;
}

const sides = ({ walls }: BuildingModel) =>
  walls.filter(({ roof_side }) => roof_side).map(({ id, roof_side }) => [id, roof_side]);

test("puts a roof on a house, turns it, and builds it", async ({ page }, info) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  // 9 × 7.5 m, with walls of 0.24 m.
  await createProject(page, "house");
  await planReady(page);
  for (const [label, value] of [["Storey", "2.6"], ["Doors", "2.1"], ["Window sills", "0.9"], ["Window tops", "2.1"], ["Floor slab", "0.2"], ["Stairs climb", "2.8"]]) {
    await enter(page, label!, value!);
  }

  // Nothing is assumed, and what is missing is said.
  await field(page, "Form").selectOption("Gable");
  await expect(check(page)).toContainText("Set the pitch of the roof.");
  await expect(field(page, "Pitch")).toHaveValue("");
  await enter(page, "Pitch", "85");
  await expect(properties(page).getByRole("alert")).toHaveText("Enter an angle from 1 to 80°.");
  await enter(page, "Pitch", "6:12");
  await expect(field(page, "Pitch")).toHaveValue("26.565");
  await enter(page, "Pitch", "35°");
  await expect(check(page)).not.toContainText("Set the pitch");
  await enter(page, "Overhang", "0.5");
  await enter(page, "Thickness", "0.2");
  expect((await plan(page)).roof).toEqual({ form: "gable", pitch: 35, overhang: 0.5, thickness: 0.2, direction: null });

  // The ridge follows the longer side, until a person turns it.
  await turn(page).click();
  expect(sides(await plan(page))).toEqual([["w1", "gable"], ["w3", "gable"], ["w4", "slope"], ["w7", "slope"]]);
  await page.screenshot({ path: info.outputPath("turned.png") });
  await turn(page).click();
  expect(sides(await plan(page))).toEqual([["w1", "slope"], ["w3", "slope"], ["w4", "gable"], ["w7", "gable"]]);

  // One gable becomes a slope.
  const at = await locator(page);
  await page.mouse.click(...at(8.88, 2));
  await expect(field(page, "Roof above").locator("option:checked")).toHaveText("Gable");
  await field(page, "Roof above").selectOption("Slope");
  await page.keyboard.press("Escape");
  await expect(turn(page)).toHaveCount(0);
  await expect(field(page, "Roof above")).toHaveCount(0);
  expect(sides(await plan(page)).find(([id]) => id === "w4")).toEqual(["w4", "slope"]);
  await page.mouse.click(...at(3.44, 5));
  await expect(properties(page).getByRole("heading", { name: "Wall" })).toBeVisible();
  // An internal wall carries no roof.
  await expect(field(page, "Roof above")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.screenshot({ path: info.outputPath("plan.png") });

  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.getByRole("button", { name: "Create 3D model" }).click();
  const canvas = page.getByRole("application", { name: /^3D model/ });
  await expect(canvas).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("solid.png") });

  // The roof is what is seen in the middle. It is not in the plan, but its panel opens all the same.
  await canvas.click();
  const elements = page.getByRole("complementary", { name: "Elements" });
  await elements.getByRole("button", { name: "List roofs" }).click();
  await expect(elements.getByRole("button", { name: "Roof 1", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(properties(page).getByRole("heading", { name: "Roof" })).toHaveCount(1);
  await field(page, "Material").selectOption("Tiles");
  await expect(field(page, "Roof").locator("option:checked")).toHaveText("Tiles");
  await enter(page, "Pitch", "20");
  await expect(page.getByText("Updating the 3D model…")).toHaveCount(0, { timeout: 30_000 });
  await expect(elements.getByRole("button", { name: "Roof 1", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: info.outputPath("selected.png") });

  // One slope, which has to know where it is low.
  await field(page, "Form").selectOption("One slope");
  await expect(properties(page).getByText("As seen in the plan.")).toBeVisible();
  await choice(page, "Low side", "Bottom").click();
  await expect(choice(page, "Low side", "Bottom")).toHaveAttribute("aria-pressed", "true");
  const saved = await plan(page);
  expect(saved.roof).toMatchObject({ form: "shed", pitch: 20, direction: 270 });
  expect(sides(saved)).toEqual([]);
  await expect(page.getByText("Updating the 3D model…")).toHaveCount(0, { timeout: 30_000 });
  await page.keyboard.press("Escape");
  await expect(field(page, "Material")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("shed.png") });

  // A wall can be made the low side as well.
  await elements.getByRole("button", { name: "List external walls" }).click();
  await elements.getByRole("button", { name: /^External wall 2/ }).click();
  await properties(page).getByRole("button", { name: "Make this the low side of the roof" }).click();
  await expect(properties(page).getByText("Low side", { exact: true })).toHaveCount(2);
  expect((await plan(page)).roof!.direction).not.toBe(270);
  await page.keyboard.press("Escape");

  // Without a roof, one can look inside again.
  await field(page, "Form").selectOption("No roof");
  await expect(elements.getByRole("button", { name: "List roofs" })).toHaveCount(0, { timeout: 30_000 });
  expect(problems).toEqual([]);
});
