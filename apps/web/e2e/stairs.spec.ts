import type { BuildingModel } from "@planform/shared";
import { type Page, expect, test } from "@playwright/test";
import { createProject, locator, planReady } from "./support";

const properties = (page: Page) => page.getByRole("complementary", { name: "Properties" });
const check = (page: Page) => page.getByRole("complementary", { name: "Check" });
const field = (page: Page, label: string) => properties(page).getByLabel(label, { exact: true });
const choice = (page: Page, group: string, name: string) =>
  properties(page).getByRole("group", { name: group }).getByRole("button", { name, exact: true });

async function enter(page: Page, label: string, value: string) {
  await field(page, label).fill(value);
  await field(page, label).press("Enter");
}

async function stairs(page: Page): Promise<BuildingModel["stairs"]> {
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  const id = page.url().split("/").at(-1);
  return (await (await page.request.get(`/api/projects/${id}/model`)).json()).model.stairs;
}

test("finds a stair that turns around and builds it", async ({ page }, info) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  // The ground floor of a small house, in metres. The stair starts at x = 5.1 and comes back at x = 4.
  await createProject(page, "house");
  await planReady(page);
  await expect(check(page)).toContainText("Nothing stands out");
  await enter(page, "Storey", "2.6");
  await enter(page, "Doors", "2.1");
  await enter(page, "Window sills", "0.9");
  await enter(page, "Window tops", "2.1");
  await expect(properties(page)).toContainText("Stairs are left out of the 3D model without it.");

  const at = await locator(page);
  await page.mouse.click(...at(5.1, 5.2));
  await expect(properties(page).getByRole("heading", { name: "Stair" })).toBeVisible();
  await expect(choice(page, "Form", "U")).toHaveAttribute("aria-pressed", "true");
  await expect(choice(page, "Goes up from", "Right")).toHaveAttribute("aria-pressed", "true");
  await expect(field(page, "Steps, lower")).toHaveValue("8");
  await expect(field(page, "Steps, upper")).toHaveValue("8");
  await expect(field(page, "Flight width")).toHaveValue("1");
  await expect(field(page, "Landing depth")).toHaveValue("1.1");
  await expect(properties(page)).toContainText("Not known yet");
  await enter(page, "Climbs", "2.8");
  await expect(properties(page)).toContainText("0.175 m");
  await page.screenshot({ path: info.outputPath("plan.png") });

  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.getByRole("button", { name: "Create 3D model" }).click();
  await expect(page.getByRole("application", { name: /^3D model/ })).toBeVisible({ timeout: 30_000 });
  const elements = page.getByRole("complementary", { name: "Elements" });
  // Three solids in the file, but one element.
  await elements.getByRole("button", { name: "List stairs" }).click();
  await expect(elements.getByRole("button", { name: "Stair 1", exact: true })).toBeVisible();
  await expect(elements.getByText("Stair 1 flight 1")).toHaveCount(0);
  await expect(field(page, "Steps, lower")).toBeVisible();
  await page.getByRole("button", { name: "Show only stairs" }).click({ force: true });
  await page.screenshot({ path: info.outputPath("solid.png") });
  expect(problems).toEqual([]);
});

test("draws a stair, and asks for what a rectangle does not say", async ({ page }) => {
  await createProject(page, "apartment");
  await planReady(page);
  const at = await locator(page);
  await page.getByRole("button", { name: /^Stair/ }).click();
  await page.mouse.move(...at(1000, 2000));
  await page.mouse.down();
  await page.mouse.move(...at(2000, 3000), { steps: 4 });
  await page.mouse.move(...at(3400, 4600), { steps: 4 });
  await page.mouse.up();
  await expect(check(page)).toContainText("Set which way is up and the number of steps of this stair.");

  await choice(page, "Form", "U").click();
  await choice(page, "Goes up from", "Left").click();
  await enter(page, "Steps, lower", "9");
  await enter(page, "Steps, upper", "1");
  await expect(properties(page).getByRole("alert")).toHaveText("Enter a number from 2 to 200.");
  await enter(page, "Steps, upper", "8");
  await expect(check(page)).not.toContainText("of this stair");
  const width = Number(await field(page, "Flight width").inputValue());
  await enter(page, "Flight width", String(width + 200));
  await expect(properties(page).getByRole("alert")).toContainText("There is only room for");
  await enter(page, "Flight width", String(width - 100));
  await enter(page, "Climbs", "1700");
  await expect(properties(page)).toContainText("100 mm");

  const [stair] = await stairs(page);
  expect(stair).toMatchObject({ height: 1700, source: { method: "user" } });
  expect(stair!.flights.map(({ risers }) => risers).sort()).toEqual([8, 9]);
  expect(stair!.flights[0]!.width).toBeCloseTo(width - 100, 1);

  // Fewer steps would be 340 mm high. That is built, but pointed out.
  await enter(page, "Steps, lower", "2");
  await enter(page, "Steps, upper", "3");
  await expect(check(page)).toContainText("Each step of this stair is 340 mm high.");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await expect(check(page)).not.toContainText("340 mm high");
});
