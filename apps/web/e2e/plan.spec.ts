import { readFile } from "node:fs/promises";
import type { BuildingModel } from "@planform/shared";
import { type Page, expect, test } from "@playwright/test";
import { createProject, locator, planReady } from "./support";

/**
 * The sample apartment is 12 × 9 m with outer walls of 230 mm. The wall between the living room and the
 * bedrooms has its centre line at x = 6557.5.
 */
async function open(page: Page, name = "apartment") {
  await createProject(page, name);
  await planReady(page);
  const at = await locator(page);
  return {
    at,
    status: page.getByRole("contentinfo"),
    check: page.getByRole("complementary", { name: "Check" }),
    properties: page.getByRole("complementary", { name: "Properties" }),
    click: async (x: number, y: number) => page.mouse.click(...at(x, y)),
  };
}

const saved = (page: Page) => expect(page.getByText("Saved", { exact: true })).toBeVisible();

async function storedModel(page: Page): Promise<BuildingModel> {
  await saved(page);
  const id = page.url().split("/").at(-1);
  return (await (await page.request.get(`/api/projects/${id}/model`)).json()).model;
}

async function enter(page: Page, label: string, value: string) {
  const field = page.getByLabel(label, { exact: true });
  await field.fill(value);
  await field.press("Enter");
}

test("finds the walls, doors, windows, columns and rooms of a plan", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  const { status, check, properties, click } = await open(page);
  await expect(status).toContainText("8 walls · 5 doors · 5 windows");
  await expect(properties.getByRole("listitem").filter({ hasText: "Columns" })).toContainText("5");
  await expect(properties.getByRole("listitem").filter({ hasText: "Enclosed rooms" })).toContainText("5");
  await expect(check).toContainText("Nothing stands out");
  await expect(check).toContainText("Walls were read from “A-WALL”.");

  await click(1500, 5000);
  await expect(properties.getByRole("heading", { name: "Room" })).toBeVisible();
  await expect(properties.getByLabel("Name")).toHaveValue("LIVING / DINING");
  await expect(properties).toContainText("34.91 m²");
  // Heights are not in a plan, so none may be made up.
  await expect(properties.getByLabel("Storey")).toHaveValue("");
  expect(problems).toEqual([]);
});

test("changes walls and keeps the changes after a reload", async ({ page }) => {
  const { properties, click } = await open(page);
  await click(6557, 3000);
  await expect(properties.getByLabel("Thickness")).toHaveValue("115");
  await expect(properties.getByLabel("Position")).toContainText("From the plan (internal)");
  await enter(page, "Thickness", "20 cm");
  await expect(properties.getByLabel("Thickness")).toHaveValue("200");
  await enter(page, "Height", "2600");
  // Esc in a field drops what was typed. The wall stays selected.
  await properties.getByLabel("Thickness").fill("999");
  await page.keyboard.press("Escape");
  await expect(properties.getByLabel("Thickness")).toHaveValue("200");
  await properties.getByLabel("Position").selectOption("External");
  await expect(properties).toContainText("Checked or changed by you.");
  await page.keyboard.press("Escape");
  await enter(page, "Storey", "2.9 m");

  const { walls, heights } = await storedModel(page);
  expect(heights.wall).toBe(2900);
  expect(walls.filter(({ source }) => source.method === "user")).toMatchObject([
    { thickness: 200, height: 2600, classification: "external" },
  ]);

  await page.reload();
  await planReady(page);
  await click(6557, 3000);
  await expect(properties.getByLabel("Thickness")).toHaveValue("200");
  await expect(properties.getByLabel("Height", { exact: true })).toHaveValue("2600");
  await expect(properties.getByLabel("Storey")).toHaveValue("2900");
});

test("moves a wall with its doors, and takes it back", async ({ page }) => {
  const { at, click } = await open(page);
  const before = await storedModel(page);
  await click(6557, 3000);
  await page.mouse.move(...at(6557, 3000));
  await page.mouse.down();
  await page.mouse.move(...at(7000, 3000), { steps: 4 });
  await page.mouse.move(...at(7557, 3000), { steps: 4 });
  await page.mouse.up();
  await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
  const after = await storedModel(page);
  const vertical = ({ walls }: BuildingModel) =>
    walls.find(({ start, end }) => start[0] === end[0] && start[0] > 5000 && start[0] < 9000)!;
  const moved = vertical(after);
  expect(moved.start[0] - vertical(before).start[0]).toBeGreaterThan(900);
  expect(after.openings).toEqual(before.openings);
  // The walls that end at it follow.
  const touching = after.walls.filter(
    ({ id, start, end }) => id !== moved.id && [start[0], end[0]].includes(moved.start[0]),
  );
  expect(touching).toHaveLength(2);

  await page.keyboard.press("Control+z");
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  expect((await storedModel(page)).walls).toEqual(before.walls);
  await page.keyboard.press("Control+Shift+z");
  await expect(page.getByRole("button", { name: "Redo" })).toBeDisabled();
  expect((await storedModel(page)).walls).toEqual(after.walls);
});

test("corrects, removes and adds doors and windows", async ({ page }) => {
  const { status, properties, click } = await open(page);
  // The door from the living room to bedroom 1, in the wall at x = 6557.
  await click(6557, 1650);
  await expect(properties.getByRole("heading", { name: "Door" })).toBeVisible();
  await expect(properties.getByLabel("Width")).toHaveValue("900");
  await enter(page, "Width", "1000");
  await properties.getByRole("button", { name: "Right" }).click();
  await properties.getByLabel("Kind").selectOption("Open passage");
  await expect(status).toContainText("8 walls · 4 doors · 5 windows");

  await page.keyboard.press("Delete");
  await expect(status).toContainText("8 walls · 4 doors · 5 windows");
  expect((await storedModel(page)).openings).toHaveLength(9);

  await page.keyboard.press("n");
  await enter(page, "Width", "1500");
  await click(9000, 115);
  await expect(status).toContainText("8 walls · 4 doors · 6 windows");
  const { openings } = await storedModel(page);
  expect(openings.at(-1)).toMatchObject({ kind: "window", width: 1500, source: { method: "user" } });
});

test("draws a missing room", async ({ page }) => {
  const { status, properties, click } = await open(page);
  await page.getByRole("button", { name: "Wall", exact: true }).click();
  await enter(page, "Thickness", "115");
  await click(3000, 5840);
  await click(3000, 3000);
  await click(115, 3000);
  await page.keyboard.press("Escape");
  await expect(status).toContainText("10 walls");
  await expect(properties.getByRole("listitem").filter({ hasText: "Enclosed rooms" })).toContainText("6");
  await page.keyboard.press("d");
  await click(1500, 3000);
  await expect(status).toContainText("6 doors");
  await page.keyboard.press("r");
  await click(1500, 4500);
  await expect(properties.getByLabel("Name")).toBeFocused();
  await page.keyboard.type("Office");
  await page.keyboard.press("Enter");
  // 2.71 × 2.73 m between the faces of the walls.
  await expect(properties).toContainText(/7\.\d+ m²/);
  const { rooms, walls } = await storedModel(page);
  expect(rooms.map(({ name }) => name)).toContain("Office");
  expect(walls.slice(-2).map(({ thickness }) => thickness)).toEqual([115, 115]);
});

test("asks for the unit first, then lets uncertain results be corrected together", async ({ page }) => {
  await createProject(page, "messy");
  await expect(page.getByRole("button", { name: "Plan", exact: true })).toBeDisabled();
  await expect(page.getByText("Confirm the unit, then the walls are searched for.")).toBeVisible();
  await page.getByRole("button", { name: "Use millimetres" }).click();
  await planReady(page);
  const status = page.getByRole("contentinfo");
  await expect(status).toContainText("8 walls · 4 doors · 0 windows");

  const check = page.getByRole("complementary", { name: "Check" });
  await expect(check).toContainText("6 openings are not certain. Check them.");
  await check.getByRole("button", { name: "Show 6 places" }).click();
  await check.getByRole("button", { name: "Next place" }).click();
  await expect(check).toContainText("2 of 6");
  await check.getByRole("button", { name: "Select all" }).click();
  const properties = page.getByRole("complementary", { name: "Properties" });
  await expect(properties.getByRole("heading", { name: "6 openings" })).toBeVisible();
  await properties.getByLabel("Kind").selectOption("Window");
  await expect(status).toContainText("8 walls · 4 doors · 6 windows");
  await expect(check).toContainText("Nothing stands out");
  await saved(page);
});

test("searches again when a layer holds something else, but asks before replacing changes", async ({ page }) => {
  const { status, check, properties } = await open(page);
  await enter(page, "Storey", "3000");
  await saved(page);
  await check.getByLabel("Layer A-GLAZ holds").selectOption("Furniture");
  await check.getByRole("button", { name: "Find walls again" }).click();
  const dialog = page.getByRole("dialog", { name: "Replace your changes?" });
  await dialog.getByRole("button", { name: "Keep my changes" }).click();
  await expect(status).toContainText("5 windows");

  await check.getByRole("button", { name: "Find walls again" }).click();
  await dialog.getByRole("button", { name: "Replace the plan" }).click();
  await expect(status).toContainText("8 walls · 5 doors · 0 windows", { timeout: 30_000 });
  await expect(check.getByLabel("Layer A-GLAZ holds")).toHaveValue("furniture");
  await expect(properties.getByLabel("Storey")).toHaveValue("");
});

test("never overwrites changes made in another window", async ({ page, context }) => {
  const { properties } = await open(page);
  const other = await context.newPage();
  await other.goto(page.url());
  await planReady(other);
  await enter(other, "Storey", "3000");
  await saved(other);

  await enter(page, "Doors", "2100");
  await expect(page.getByText("This plan was changed somewhere else")).toBeVisible();
  await page.getByRole("button", { name: "Load the current plan" }).click();
  await expect(properties.getByLabel("Storey")).toHaveValue("3000");
  await expect(properties.getByLabel("Doors")).toHaveValue("");
  await enter(page, "Doors", "2100");
  expect((await storedModel(page)).heights).toMatchObject({ wall: 3000, door: 2100 });
});

test("shows the drawing when the walls could not be searched for", async ({ page }) => {
  await open(page);
  await page.route(/\/api\/projects\/[^/]+$/, async (route) => {
    const response = await route.fetch();
    const project = await response.json();
    project.job = {
      ...project.job,
      status: "failed",
      error: { code: "processing_timeout", message: "Reading the plan took too long.", retryable: true },
    };
    project.model = null;
    await route.fulfill({ response, json: project });
  });
  await page.route(/\/model$/, (route) =>
    route.fulfill({ status: 404, json: { error: { code: "not_found", message: "There is no plan." } } }),
  );
  await page.reload();
  await expect(page.locator("canvas")).toBeVisible();
  await expect(page.getByText("The walls could not be searched for")).toBeVisible();
  await expect(page.getByText("Reading the plan took too long.")).toBeVisible();
  await page.unrouteAll();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("contentinfo")).toContainText("8 walls", { timeout: 30_000 });
});

test("creates the 3D model once the heights are known", async ({ page }) => {
  const { properties, check, click } = await open(page);
  const create = properties.getByRole("button", { name: "Create 3D model" });
  const cells = (kind: string) => properties.getByRole("row", { name: kind }).getByRole("cell");
  await expect(create).toBeDisabled();
  await expect(properties).toContainText("Enter the missing heights first.");
  await expect(properties).toContainText("Needed for 5 doors.");
  await expect(properties.getByLabel("Passages")).toHaveCount(0);

  await enter(page, "Storey", "3 m");
  await enter(page, "Doors", "3100");
  await enter(page, "Window sills", "900");
  await enter(page, "Window tops", "2100");
  await enter(page, "Floor slab", "150");
  // A door that is higher than its wall would be a mistake in the model.
  await expect(check).toContainText("A door is higher than its wall.");
  await expect(properties).toContainText("Solve the problems in red under “To check” first.");
  await expect(create).toBeDisabled();
  await enter(page, "Doors", "2100");
  await create.click();

  await expect(cells("External walls")).toHaveText(["4", "24.56 m³"], { timeout: 30_000 });
  await expect(cells("Internal walls")).toHaveText(["4", "7.02 m³"]);
  await expect(cells("Columns")).toHaveText(["5", "1.35 m³"]);
  await expect(cells("Floors")).toHaveText(["1", "16.2 m³"]);
  await expect(properties).toContainText("12 × 9 × 3.15 m");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    properties.getByRole("link", { name: /Download GLB/ }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("apartment.glb");
  const file = await readFile(await download.path());
  expect(file.subarray(0, 4).toString()).toBe("glTF");
  const { nodes } = JSON.parse(file.subarray(20, 20 + file.readUInt32LE(12)).toString());
  const names = nodes.map(({ name }: { name: string }) => name);
  expect(names).toEqual(expect.arrayContaining(["External wall 4", "Internal wall 4", "Column 5", "Floor 1"]));

  // A later change does not touch the file, so the page says that it is out of date.
  await click(6557, 3000);
  await enter(page, "Thickness", "200");
  await expect(properties).toContainText("The plan has changed since.");
  await saved(page);
  await page.reload();
  await planReady(page);
  await expect(properties).toContainText("The plan has changed since.");
  await properties.getByRole("button", { name: "Create again" }).click();
  await expect(properties).not.toContainText("The plan has changed since.", { timeout: 30_000 });
  await expect(cells("Internal walls").last()).not.toHaveText("7.02 m³");
});

test("corrects a plan on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  const { properties, click } = await open(page);
  await expect(page.getByRole("button", { name: "Undo" })).toBeInViewport();
  await click(6557, 4000);
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  await enter(page, "Thickness", "150");
  await page.getByRole("button", { name: "Close panel" }).click({ position: { x: 20, y: 300 } });
  await expect(properties).toBeHidden();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect((await storedModel(page)).walls.filter(({ thickness }) => thickness === 150)).toHaveLength(1);
});
