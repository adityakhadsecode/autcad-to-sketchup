import type { BuildingModel } from "@planform/shared";
import { type Page, expect, test } from "@playwright/test";
import { createProject, locator, planReady } from "./support";

const properties = (page: Page) => page.getByRole("complementary", { name: "Properties" });
const check = (page: Page) => page.getByRole("complementary", { name: "Check" });
const field = (page: Page, label: string) => properties(page).getByLabel(label, { exact: true });
const heading = (page: Page, name: string) => properties(page).getByRole("heading", { name, exact: true });
const choice = (page: Page, group: string, name: string) =>
  properties(page).getByRole("group", { name: group }).getByRole("button", { name, exact: true });

async function enter(page: Page, label: string, value: string) {
  await field(page, label).fill(value);
  await field(page, label).press("Enter");
}

async function furniture(page: Page): Promise<BuildingModel["furniture"]> {
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  const id = page.url().split("/").at(-1);
  return (await (await page.request.get(`/api/projects/${id}/model`)).json()).model.furniture;
}

test("finds furniture, asks for its heights and builds it", async ({ page }, info) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await createProject(page, "apartment");
  await planReady(page);
  for (const [label, value] of [["Storey", "2700"], ["Doors", "2100"], ["Window sills", "900"], ["Window tops", "2100"], ["Floor slab", "200"]]) {
    await enter(page, label!, value!);
  }
  // Only kinds that the plan has. None of their heights is assumed.
  await expect(field(page, "Beds")).toHaveValue("");
  await expect(field(page, "Bathtubs")).toHaveCount(0);
  await enter(page, "Beds", "550");
  await enter(page, "Toilets", "780");

  const at = await locator(page);
  await page.mouse.click(...at(10800, 1200));
  await expect(heading(page, "Bed")).toBeVisible();
  await expect(choice(page, "Front", "Bottom")).toHaveAttribute("aria-pressed", "true");
  await expect(field(page, "Width")).toHaveValue("1800");
  await expect(field(page, "Depth")).toHaveValue("2000");
  await page.screenshot({ path: info.outputPath("bed.png") });
  await properties(page).getByRole("button", { name: "Select all 2 of this kind and size" }).click();
  await expect(heading(page, "2 pieces of furniture")).toBeVisible();
  await enter(page, "Height", "600");
  await page.keyboard.press("Escape");

  // The drawing does not say what the round piece is.
  await page.mouse.click(...at(4100, 4600));
  await expect(heading(page, "Furniture")).toBeVisible();
  await expect(field(page, "Diameter")).toHaveValue("1100");
  await field(page, "Kind").selectOption("Table");
  await enter(page, "Height", "740");
  await page.keyboard.press("Escape");
  await expect(field(page, "Tables")).toHaveValue("");
  await page.screenshot({ path: info.outputPath("plan.png") });

  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.getByRole("button", { name: "Create 3D model" }).click();
  await expect(page.getByRole("application", { name: /^3D model/ })).toBeVisible({ timeout: 30_000 });
  // The sofa has no height yet.
  await expect(page.getByText("1 piece of furniture left out, because the height is not set.")).toBeVisible();
  const elements = page.getByRole("complementary", { name: "Elements" });
  await elements.getByRole("button", { name: "List furniture" }).click();
  for (const name of ["Bed 1", "Bed 2", "Toilet 1", "Table 1"]) {
    await expect(elements.getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect(elements.getByRole("button", { name: "Sofa 1", exact: true })).toHaveCount(0);

  // Setting it for the kind is enough, also from here.
  await enter(page, "Sofas", "800");
  await expect(elements.getByRole("button", { name: "Sofa 1", exact: true })).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("solid.png") });
  await elements.getByRole("button", { name: "Sofa 1", exact: true }).click();
  await expect(heading(page, "Sofa")).toBeVisible();
  await field(page, "Material").selectOption("Timber");
  await choice(page, "Front", "Left").click();
  await expect(page.getByText("Updating the 3D model…")).toHaveCount(0, { timeout: 30_000 });
  const sofa = (await furniture(page)).find(({ kind }) => kind === "sofa")!;
  expect(sofa).toMatchObject({ front: 180, height: null, source: { method: "user" } });
  expect(sofa.material).not.toBeNull();
  await page.screenshot({ path: info.outputPath("sofa.png") });
  expect(problems).toEqual([]);
});

test("draws furniture, and points out what cannot be right", async ({ page }, info) => {
  await createProject(page, "apartment");
  await planReady(page);
  await enter(page, "Storey", "2700");
  const at = await locator(page);
  const drag = async (from: [number, number], to: [number, number]) => {
    await page.mouse.move(...at(...from));
    await page.mouse.down();
    await page.mouse.move(...at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2), { steps: 4 });
    await page.mouse.move(...at(...to), { steps: 4 });
    await page.mouse.up();
  };
  // A letter typed in a field is no shortcut.
  await page.keyboard.press("Escape");
  await page.keyboard.press("u");
  await expect(page.getByRole("button", { name: "Furniture", exact: true })).toHaveAttribute("aria-pressed", "true");
  const kind = page.getByRole("combobox", { name: "Kind" });
  await kind.selectOption("Chair");
  await page.screenshot({ path: info.outputPath("tool.png") });
  await drag([1500, 3000], [2100, 3500]);
  await expect(heading(page, "Chair")).toBeVisible();
  await expect(properties(page)).toContainText("Not known yet. Until it is, this becomes a plain block in 3D.");
  await choice(page, "Front", "Right").click();
  await enter(page, "Width", "450");
  await enter(page, "Depth", "500");
  await enter(page, "Height", "900");
  await properties(page).getByRole("button", { name: "Turn by 90°" }).click();
  await expect(choice(page, "Front", "Top")).toHaveAttribute("aria-pressed", "true");
  const chair = (await furniture(page)).at(-1)!;
  expect(chair).toMatchObject({ kind: "chair", front: 90, height: 900, source: { method: "user" } });
  const { shape } = chair;
  if (shape.type !== "polygon") throw new Error("Not a rectangle");
  const [xs, ys] = [0, 1].map((axis) => shape.points.map((point) => point[axis]!));
  expect(Math.max(...xs!) - Math.min(...xs!)).toBeCloseTo(450, 1);
  expect(Math.max(...ys!) - Math.min(...ys!)).toBeCloseTo(500, 1);

  // Higher than the walls, and then inside one.
  await expect(check(page)).not.toContainText("chair");
  await enter(page, "Height", "2800");
  await expect(check(page)).toContainText("This chair is higher than the walls. It is left out of the 3D model.");
  await enter(page, "Height", "900");
  await expect(check(page)).not.toContainText("chair");
  await enter(page, "Move by", "1500");
  await choice(page, "Direction", "−X").click();
  await expect(check(page)).toContainText("This chair reaches into a wall or column.");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
  await expect(check(page)).not.toContainText("chair");

  const before = (await furniture(page)).length;
  await page.mouse.click(...at(Math.min(...xs!) + 225, Math.min(...ys!) + 250));
  await expect(heading(page, "Chair")).toBeVisible();
  await page.keyboard.press("Delete");
  await expect(heading(page, "Chair")).toHaveCount(0);
  await expect.poll(async () => (await furniture(page)).length).toBe(before - 1);
});
