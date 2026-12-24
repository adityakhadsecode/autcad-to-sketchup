import type { BuildingModel, Wall } from "@planform/shared";
import { arcOf, lengthAlong, placeOn } from "@planform/shared";
import { type Page, expect, test } from "@playwright/test";
import { createProject, locator, planReady } from "./support";

const properties = (page: Page) => page.getByRole("complementary", { name: "Properties" });
const field = (page: Page, label: string) => properties(page).getByLabel(label, { exact: true });
const heading = (page: Page, name: string) => properties(page).getByRole("heading", { name, exact: true });
const choice = (page: Page, group: string, name: string) =>
  properties(page).getByRole("group", { name: group }).getByRole("button", { name, exact: true });

async function enter(page: Page, label: string, value: string) {
  await field(page, label).fill(value);
  await field(page, label).press("Enter");
}

async function stored(page: Page): Promise<BuildingModel> {
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  const id = page.url().split("/").at(-1);
  return (await (await page.request.get(`/api/projects/${id}/model`)).json()).model;
}

/**
 * The sample pavilion: a round end around (7000, 3000) with a radius of 3000, a round corner around
 * (1500, 4500) with 1500, and a bath in a quarter of a circle around (0, 0) with 2200.
 */
test("finds curved walls, and builds them with their doors and windows", async ({ page }, info) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await createProject(page, "pavilion");
  await planReady(page);
  await expect(page.getByRole("contentinfo")).toContainText("7 walls · 3 doors · 3 windows");
  await expect(page.getByRole("complementary", { name: "Check" })).toContainText("Nothing stands out");

  const at = await locator(page);
  await page.mouse.click(...at(7000 + 3000 * Math.cos(-1), 3000 + 3000 * Math.sin(-1)));
  await expect(heading(page, "Wall")).toBeVisible();
  await expect(field(page, "Length")).toHaveValue("9424.8");
  await expect(field(page, "Curve")).toHaveValue("3000");
  await expect(field(page, "Radius")).toHaveValue("3000");
  await expect(choice(page, "Curves to the", "Right")).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: info.outputPath("found.png") });

  await page.mouse.click(...at(10000, 3000));
  await expect(heading(page, "Window")).toBeVisible();
  await expect(field(page, "Width")).toHaveValue("2618");
  await page.screenshot({ path: info.outputPath("window.png") });
  await page.keyboard.press("Escape");

  for (const [label, value] of [["Storey", "3000"], ["Doors", "2100"], ["Window sills", "900"], ["Window tops", "2100"], ["Floor slab", "200"]]) {
    await enter(page, label!, value!);
  }
  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.getByRole("button", { name: "Create 3D model" }).click();
  await expect(page.getByRole("application", { name: /^3D model/ })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Updating the 3D model…")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("solid.png") });
  // The volumes that exact circles would have, without the doors and windows. The flat pieces of the 3D model
  // are at most 2 mm off.
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  const cells = (kind: string) => properties(page).getByRole("row", { name: kind }).getByRole("cell");
  await expect(cells("External walls")).toHaveText(["5", "15.61 m³"]);
  await expect(cells("Internal walls")).toHaveText(["2", "2.36 m³"]);
  expect(problems).toEqual([]);
});

/** The right outer wall of the sample apartment, seen from bottom to top. */
const rightWall = ({ walls }: BuildingModel): Wall =>
  walls.find(({ start, end }) => Math.abs(start[0] - 11885) < 1 && Math.abs(end[0] - 11885) < 1)!;

test("bends a wall with the mouse and with numbers", async ({ page }, info) => {
  await createProject(page, "apartment");
  await planReady(page);
  const at = await locator(page);
  const before = rightWall(await stored(page));
  await page.mouse.click(...at(11885, 5200));
  await expect(heading(page, "Wall")).toBeVisible();
  await expect(field(page, "Curve")).toHaveValue("");
  await expect(field(page, "Radius")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("straight.png") });

  // The handle is beside the middle of the wall, on the side without the length.
  const [x, y] = at(11885 - 115, 4500);
  const [to] = at(11885 - 115 + 1500, 4500);
  await page.mouse.move(x - 20, y);
  await page.mouse.down();
  await page.mouse.move((x + to) / 2 - 20, y, { steps: 5 });
  await page.mouse.move(to - 20, y, { steps: 5 });
  await page.screenshot({ path: info.outputPath("dragging.png") });
  await page.mouse.up();
  await expect(field(page, "Curve")).toHaveValue(/^1[45]\d\d$/);
  const bent = rightWall(await stored(page));
  expect([bent.start, bent.end]).toEqual([before.start, before.end]);
  expect(placeOn(bent, lengthAlong(bent) / 2)[0]).toBeGreaterThan(13200);

  await enter(page, "Curve", "1.2 m");
  await expect(field(page, "Curve")).toHaveValue("1200");
  await choice(page, "Curves to the", "Left").click();
  await choice(page, "Curves to the", "Right").click();
  await enter(page, "Radius", "100");
  await expect(properties(page)).toContainText(/At least 43\d\d(\.\d)? mm: half a circle\./);
  await enter(page, "Radius", "8 m");
  await expect(field(page, "Radius")).toHaveValue("8000");
  const { walls, openings } = await stored(page);
  const round = walls.find(({ id }) => id === before.id)!;
  expect(arcOf(round)!.radius).toBeCloseTo(8000, 6);
  // The wall between the bedrooms still ends at it, and it has kept its two windows.
  const touching = walls.filter(({ id, start, end }) =>
    id !== round.id && [start, end].some((point) => Math.abs(Math.hypot(point[0] - arcOf(round)!.center[0], point[1] - arcOf(round)!.center[1]) - 8000) < 0.01),
  );
  expect(touching).toHaveLength(3);
  expect(openings.filter(({ wall_id }) => wall_id === round.id).map(({ width }) => width)).toEqual([1800, 1800]);

  // Another window, at the place that was clicked on the curve.
  const place = lengthAlong(round) * 0.4;
  await page.keyboard.press("Escape");
  await page.keyboard.press("n");
  await page.getByLabel("Width", { exact: true }).fill("600");
  await page.keyboard.press("Enter");
  await page.mouse.click(...at(...placeOn(round, place)));
  await expect(page.getByRole("contentinfo")).toContainText("6 windows");
  await page.screenshot({ path: info.outputPath("bent.png") });
  const added = (await stored(page)).openings.at(-1)!;
  expect(added).toMatchObject({ kind: "window", width: 600, wall_id: round.id });
  expect(Math.abs(added.position - place)).toBeLessThan(60);

  // Straight again.
  await page.keyboard.press("v");
  await page.mouse.click(...at(...placeOn(round, lengthAlong(round) * 0.08)));
  await enter(page, "Curve", "");
  await expect(field(page, "Radius")).toHaveCount(0);
  expect(rightWall(await stored(page)).bulge).toBe(0);
  expect((await stored(page)).openings).toHaveLength(11);
});

test("lets a dragged wall run on smoothly into its neighbours", async ({ page }, info) => {
  await createProject(page, "pavilion");
  await planReady(page);
  const at = await locator(page);
  // The round corner, made flatter first. Its middle moves along this diagonal.
  const diagonal = (along: number): [number, number] => at(750 - along * Math.SQRT1_2, 5250 + along * Math.SQRT1_2);
  await page.mouse.click(...diagonal(1500 - 1500 * Math.SQRT1_2));
  await enter(page, "Curve", "300");
  /** The handle is inside, 20 pixels from the face, which is 100 mm from the middle. */
  const handle = (along: number): [number, number] => {
    const [x, y] = diagonal(along);
    return [x + 20 * Math.SQRT1_2, y + 20 * Math.SQRT1_2];
  };
  await page.mouse.move(...handle(200));
  await page.mouse.down();
  await page.mouse.move(...handle(260), { steps: 4 });
  // A quarter of a circle would be at 339.
  await page.mouse.move(...handle(315), { steps: 4 });
  await page.mouse.up();
  await page.screenshot({ path: info.outputPath("smooth.png") });
  await expect(field(page, "Radius")).toHaveValue("1500");
  const quarters = (await stored(page)).walls.filter(({ bulge }) => Math.abs(bulge - Math.tan(Math.PI / 8)) < 1e-9);
  // The bath has the same form.
  expect(quarters).toHaveLength(2);
});
