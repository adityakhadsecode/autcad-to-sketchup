import type { BuildingModel } from "@planform/shared";
import { type Page, expect, test } from "@playwright/test";
import { createProject, locator, planReady } from "./support";

const properties = (page: Page) => page.getByRole("complementary", { name: "Properties" });
const request = (page: Page) => page.getByLabel("What should change?");
const heading = (page: Page, name: string) => properties(page).getByRole("heading", { name, exact: true });
const button = (page: Page, name: string) => properties(page).getByRole("button", { name, exact: true });

async function ask(page: Page, text: string) {
  await request(page).fill(text);
  await request(page).press("Enter");
}

async function saved(page: Page): Promise<BuildingModel> {
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  const id = page.url().split("/").at(-1);
  return (await (await page.request.get(`/api/projects/${id}/model`)).json()).model;
}

test("suggests changes, and makes them only once they are accepted", async ({ page }, info) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await createProject(page, "apartment");
  await planReady(page);
  const doors = async () => (await saved(page)).openings.filter(({ kind }) => kind === "door").map(({ width }) => width);
  expect(await doors()).toEqual([1000, 900, 750, 900, 900]);
  await page.screenshot({ path: info.outputPath("closed.png") });
  await request(page).click();
  await expect(properties(page).getByText(/are sent to localhost:8002/)).toBeVisible();
  await page.screenshot({ path: info.outputPath("open.png") });

  // The plan shows it, but nothing is changed, and nothing else can be.
  await ask(page, "Bedroom doors 80 cm wide");
  await expect(heading(page, "Suggested changes")).toBeVisible();
  await expect(properties(page).getByText("Width 900 → 800 mm")).toBeVisible();
  await expect(properties(page).getByText("2 doors")).toBeVisible();
  await expect(page.getByRole("button", { name: "Wall", exact: true })).toBeDisabled();
  await expect(page.getByLabel("Storey", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("doors.png") });
  expect(await doors()).toEqual([1000, 900, 750, 900, 900]);

  // Taken back with a key: the request stays, to say it in another way.
  await page.keyboard.press("Escape");
  await expect(heading(page, "Change with AI")).toBeVisible();
  await expect(request(page)).toHaveValue("Bedroom doors 80 cm wide");
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();

  await request(page).press("Enter");
  await button(page, "Apply").click();
  await expect(properties(page).getByText("1 change made. Undo takes it back.")).toBeVisible();
  await expect(request(page)).toHaveValue("");
  await expect.poll(doors).toEqual([1000, 900, 750, 800, 800]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(properties(page).getByText(/change made/)).toHaveCount(0);
  await expect.poll(doors).toEqual([1000, 900, 750, 900, 900]);
  expect(problems).toEqual([]);
});

test("lets parts of a suggestion be left out, and says what was not usable", async ({ page }, info) => {
  await createProject(page, "apartment");
  await planReady(page);
  await ask(page, "Not furnished, storey 2.8 m high, brick outside");
  await expect(heading(page, "Suggested changes")).toBeVisible();
  await expect(properties(page).getByText("The kitchen stays as it is.")).toBeVisible();
  await expect(properties(page).getByText("Storey height not set → 2800 mm")).toBeVisible();
  await expect(properties(page).getByText("Material none → Brick")).toBeVisible();
  await expect(properties(page).getByText("2 parts of the answer were not usable and left out.")).toBeVisible();
  await page.screenshot({ path: info.outputPath("list.png") });

  await page.getByRole("checkbox", { name: /^External walls/ }).uncheck();
  await properties(page).getByRole("listitem").filter({ hasText: "2 beds" }).getByRole("button", { name: "Show" }).click();
  await page.screenshot({ path: info.outputPath("part.png") });
  await button(page, "Apply").click();
  await expect(properties(page).getByText("2 changes made. Undo takes them back.")).toBeVisible();
  await expect.poll(async () => (await saved(page)).heights.wall).toBe(2800);
  const model = await saved(page);
  expect(model.furniture.map(({ kind }) => kind)).not.toContain("bed");
  expect(model.furniture).toHaveLength(3);
  expect(model.materials).toEqual([]);

  // One step for all of it.
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await saved(page)).furniture.length).toBe(5);
  expect((await saved(page)).heights.wall).toBeNull();
});

test("asks back, and explains what went wrong", async ({ page }, info) => {
  await createProject(page, "apartment");
  await planReady(page);
  await ask(page, "External walls thicker");
  await expect(properties(page).getByText("How thick should the external walls be?")).toBeVisible();
  await expect(request(page)).toHaveValue("External walls thicker");
  await page.screenshot({ path: info.outputPath("question.png") });
  const alert = properties(page).getByRole("alert");
  // This never reaches the AI.
  await ask(page, "All doors 1,200 wide");
  await expect(alert).toContainText("“1,200” can be read in two ways");
  await ask(page, "Make it nicer");
  await expect(alert).toContainText("The AI gave no answer. Try again in a moment.");
  await page.screenshot({ path: info.outputPath("error.png") });
  await ask(page, "Bedroom doors 80 cm wide, slowly");
  await expect(properties(page).getByText("Asking…")).toBeVisible();
  await button(page, "Cancel").click();
  await expect(properties(page).getByText("Asking…")).toHaveCount(0);
  await expect(alert).toHaveCount(0);
  await expect(heading(page, "Change with AI")).toBeVisible();
});

test("works with the selection and in the 3D view", async ({ page }, info) => {
  await createProject(page, "apartment");
  await planReady(page);
  for (const [label, value] of [["Storey", "2700"], ["Doors", "2100"], ["Window sills", "900"], ["Window tops", "2100"], ["Beds", "550"]]) {
    await properties(page).getByLabel(label!, { exact: true }).fill(value!);
    await properties(page).getByLabel(label!, { exact: true }).press("Enter");
  }
  const at = await locator(page);
  await page.mouse.click(...at(10800, 1200));
  await expect(heading(page, "Bed")).toBeVisible();
  const left = (model: BuildingModel) => {
    const { shape } = model.furniture.filter(({ kind }) => kind === "bed")[0]!;
    return shape.type === "polygon" ? Math.min(...shape.points.map(([x]) => x)) : NaN;
  };
  const before = left(await saved(page));

  await page.getByRole("button", { name: "3D", exact: true }).click();
  await page.getByRole("button", { name: "Create 3D model" }).click();
  await expect(page.getByRole("application", { name: /^3D model/ })).toBeVisible({ timeout: 30_000 });
  await ask(page, "Move this 10 cm to the right");
  await expect(properties(page).getByText("Move by 100 mm to the right")).toBeVisible();
  await expect(properties(page).getByText(/The 3D model follows once you apply it/)).toBeVisible();
  await page.screenshot({ path: info.outputPath("solid.png") });
  await button(page, "Apply").click();
  await expect(heading(page, "Bed")).toBeVisible();
  await expect.poll(async () => left(await saved(page)) - before).toBeCloseTo(100, 6);
  await expect(page.getByText("Updating the 3D model…")).toHaveCount(0, { timeout: 30_000 });

  // Leaving the plan takes an open suggestion back.
  await ask(page, "Move this 10 cm to the right");
  await expect(heading(page, "Suggested changes")).toBeVisible();
  await page.getByRole("button", { name: "Drawing", exact: true }).click();
  await page.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(heading(page, "Change with AI")).toBeVisible();
  expect(left(await saved(page)) - before).toBeCloseTo(100, 6);
});
