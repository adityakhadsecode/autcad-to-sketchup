import { type Page, expect, test } from "@playwright/test";
import { createProject, planReady } from "./support";

/**
 * The 3D view of the sample apartment: 12 × 9 m, 3 m high. Its lower outer wall has a column at each end and
 * one at x = 6557.5, a door from 900 to 1900 and a window from 3200 to 5000.
 */
const HEIGHTS = { Storey: "3000", Doors: "2100", "Window sills": "900", "Window tops": "2100", "Floor slab": "150" };

const viewTab = (page: Page, name: "Drawing" | "Plan" | "3D") => page.getByRole("button", { name, exact: true });
const picture = (page: Page) => page.getByRole("application", { name: /^3D model/ });
const elements = (page: Page) => page.getByRole("complementary", { name: "Elements" });
const properties = (page: Page) => page.getByRole("complementary", { name: "Properties" });
const upToDate = async (page: Page) => {
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(page.getByText("Updating the 3D model…")).toHaveCount(0, { timeout: 30_000 });
};

async function enter(page: Page, label: string, value: string) {
  const field = properties(page).getByLabel(label, { exact: true });
  await field.fill(value);
  await field.press("Enter");
}

async function open(page: Page) {
  await createProject(page, "apartment");
  await planReady(page);
  await viewTab(page, "3D").click();
  await expect(page.getByText("There is no 3D model yet")).toBeVisible();
  for (const [label, value] of Object.entries(HEIGHTS)) await enter(page, label, value);
  await page.getByRole("button", { name: "Create 3D model" }).click();
  await expect(picture(page)).toBeVisible({ timeout: 30_000 });
  await upToDate(page);
}

/** What the status bar says about a place of the page: X, Y and height, or null where nothing is. */
async function read(page: Page, x: number, y: number): Promise<number[] | null> {
  const status = page.getByRole("contentinfo");
  await page.mouse.move(x, 5);
  await expect(status).toContainText(/X\s*–\s*Y\s*–\s*Z\s*–/);
  await page.mouse.move(x, y);
  // The place is looked up with the next picture.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const found = /X\s*([−\-\d,.]+)\s*Y\s*([−\-\d,.]+)\s*Z\s*([−\-\d,.]+)/.exec((await status.textContent()) ?? "");
  return found && found.slice(1).map((text) => Number(text.replaceAll(",", "").replace("−", "-")));
}

/** Looks at the lower outer wall from the front, and returns where each place on its face is on the page. */
async function facade(page: Page): Promise<(x: number, height: number) => [number, number]> {
  await page.getByRole("button", { name: "Front", exact: true }).click();
  const box = (await picture(page).boundingBox())!;
  const at = (across: number, down: number): [number, number] => [box.x + box.width * across, box.y + box.height * down];
  const [left, right] = [at(0.1, 0.45), at(0.9, 0.55)];
  const [first, second] = [(await read(page, ...left))!, (await read(page, ...right))!];
  // Both are on the outer face, so everything in between is in proportion.
  expect(first[1]).toBeCloseTo(second[1]!, 0);
  return (x, height) => [
    left[0] + ((x - first[0]!) / (second[0]! - first[0]!)) * (right[0] - left[0]),
    left[1] + ((height - first[2]!) / (second[2]! - first[2]!)) * (right[1] - left[1]),
  ];
}

test("selects what is clicked in 3D and shows it in the plan as well", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await open(page);
  const at = await facade(page);
  const heading = (name: string) => properties(page).getByRole("heading", { name, exact: true });

  // The pointer reads the same coordinates as in the plan, and the height.
  const [x, y, height] = (await read(page, ...at(8000, 1500)))!;
  expect(Math.abs(x! - 8000)).toBeLessThan(15);
  expect(y).toBe(0);
  expect(Math.abs(height! - 1500)).toBeLessThan(15);

  await page.mouse.click(...at(8000, 1500));
  await expect(heading("Wall")).toBeVisible();
  await expect(properties(page).getByLabel("Thickness")).toHaveValue("230");
  await page.mouse.click(...at(1400, 1000));
  await expect(heading("Door")).toBeVisible();
  await page.mouse.click(...at(4000, 1500));
  await expect(heading("Window")).toBeVisible();
  await expect(properties(page).getByLabel("Width")).toHaveValue("1800");
  await page.mouse.click(...at(100, 1500));
  await expect(heading("Column")).toBeVisible();
  await page.mouse.click(...at(4000, -75));
  await expect(heading("Floor")).toBeVisible();
  await page.mouse.click(...at(4000, 3600));
  await expect(heading("Floor")).toHaveCount(0);

  // Several walls at once: this one, and the next one behind it.
  await page.mouse.click(...at(8000, 1500));
  await elements(page).getByRole("checkbox", { name: "External walls" }).uncheck();
  await expect.poll(async () => (await read(page, ...at(8000, 1500)))?.[1]).toBeGreaterThan(1000);
  await page.keyboard.down("Shift");
  await page.mouse.click(...at(8000, 1500));
  await page.keyboard.up("Shift");
  await expect(heading("2 walls")).toBeVisible();

  // Dragging turns the view and leaves the selection alone.
  await page.mouse.move(...at(5500, 1500));
  await page.mouse.down();
  await page.mouse.move(...at(7500, 2500), { steps: 4 });
  await page.mouse.up();
  await expect(heading("2 walls")).toBeVisible();

  await viewTab(page, "Plan").click();
  await expect(heading("2 walls")).toBeVisible();
  await expect(picture(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(heading("2 walls")).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("makes the 3D model again after every change", async ({ page }) => {
  await open(page);
  const size = properties(page).getByRole("definition").filter({ hasText: /× .* m$/ });
  await expect(size).toHaveText("12 × 9 × 3.15 m");
  const at = await facade(page);

  await enter(page, "Storey", "2700");
  await expect(size).toHaveText("12 × 9 × 2.85 m", { timeout: 30_000 });
  await upToDate(page);
  // The camera has not moved, and the wall ends below this place now.
  expect(await read(page, ...at(8000, 2600))).not.toBeNull();
  expect(await read(page, ...at(8000, 2900))).toBeNull();

  // One wall on its own, by its height.
  await page.mouse.click(...at(8000, 1500));
  await enter(page, "Height", "2150");
  await upToDate(page);
  expect((await read(page, ...at(8000, 2050)))![1]).toBeCloseTo(0, 0);
  // Just above it is the next wall, which looks lower because it is further away.
  await expect.poll(async () => (await read(page, ...at(8000, 2250)))?.[1]).toBeGreaterThan(1000);

  // With a mistake in the plan, the last model stays and the page says why.
  await enter(page, "Doors", "2800");
  await expect(page.getByText("This is the model before your last changes")).toBeVisible();
  await expect(page.getByText("Solve the problems in red under “To check” first.").first()).toBeVisible();
  await expect(elements(page)).toContainText("A door is higher than its wall.");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("This is the model before your last changes")).toHaveCount(0);
  await upToDate(page);
  await expect(size).toHaveText("12 × 9 × 2.85 m");

  // Removing something works as in the plan.
  await expect(elements(page)).toContainText("14");
  await page.mouse.click(...at(100, 1500));
  await page.keyboard.press("Delete");
  await expect(elements(page).getByText("Columns").locator("..")).toContainText("4", { timeout: 30_000 });
  await upToDate(page);
  await page.reload();
  await planReady(page);
  await viewTab(page, "3D").click();
  await expect(elements(page).getByText("Columns").locator("..")).toContainText("4");
});

test("moves walls and columns by an exact distance", async ({ page }) => {
  await open(page);
  await elements(page).getByRole("button", { name: "List internal walls" }).click();
  await elements(page).getByRole("button", { name: /^Internal wall 1/ }).click();
  const [left, right] = ["Left", "Right"].map((name) => properties(page).getByRole("button", { name, exact: true }));
  const alert = properties(page).getByRole("alert");
  await right!.click();
  await expect(alert).toHaveText("Enter a distance first.");
  const model = async () => {
    await upToDate(page);
    const id = page.url().split("/").at(-1);
    return (await (await page.request.get(`/api/projects/${id}/model`)).json()).model;
  };
  const before = await model();
  // Without leaving the field first: the click on the button has to count.
  await properties(page).getByLabel("Move by").fill("0.5 m");
  await right!.click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
  const after = await model();
  const moved = after.walls.filter((wall: { start: number[] }, index: number) => wall.start[1] !== before.walls[index].start[1]);
  expect(moved).toHaveLength(1);
  const old = before.walls.find(({ id }: { id: string }) => id === moved[0].id);
  expect(Math.abs(moved[0].start[1] - old.start[1])).toBeCloseTo(500, 6);
  await left!.click();
  expect((await model()).walls.find(({ id }: { id: string }) => id === old.id).start[1]).toBeCloseTo(old.start[1], 6);
});

test("hides elements, so that others can be seen", async ({ page }) => {
  await open(page);
  const at = await facade(page);
  const outside = await picture(page).screenshot();
  await elements(page).getByRole("checkbox", { name: "External walls" }).uncheck();
  // The pointer goes through to the next wall, and the picture is a different one.
  await expect.poll(async () => (await read(page, ...at(8000, 1500)))?.[1]).toBeGreaterThan(1000);
  expect((await picture(page).screenshot()).equals(outside)).toBe(false);
  await elements(page).getByRole("button", { name: "Show all" }).click();
  await expect.poll(async () => (await read(page, ...at(8000, 1500)))?.[1]).toBeCloseTo(0, 0);

  // The camera stands where it stood after a look at the plan.
  const seen = await read(page, ...at(8000, 1500));
  await viewTab(page, "Plan").click();
  await expect(picture(page)).toHaveCount(0);
  await viewTab(page, "3D").click();
  await expect(picture(page)).toBeVisible();
  expect(await read(page, ...at(8000, 1500))).toEqual(seen);

  await elements(page).getByRole("button", { name: "Show only columns" }).click({ force: true });
  await expect.poll(() => read(page, ...at(8000, 1500))).toBeNull();
  await expect(elements(page).getByRole("checkbox", { name: "Columns" })).toBeChecked();
  await elements(page).getByRole("button", { name: "List columns" }).click();
  await elements(page).getByRole("button", { name: "Column 1", exact: true }).click();
  await elements(page).getByRole("button", { name: "Hide selected" }).click();
  await expect(elements(page).getByRole("checkbox", { name: "Show Column 1" })).not.toBeChecked();
  await expect(elements(page).getByRole("checkbox", { name: /^Columns/ })).toHaveJSProperty("indeterminate", true);
});

test("looks around with the keyboard", async ({ page }) => {
  await open(page);
  const at = await facade(page);
  const place = at(8000, 1500);
  await picture(page).focus();
  for (let i = 0; i < 24; i++) await page.keyboard.press("ArrowLeft");
  // Half a turn: from the front to the back.
  expect((await read(page, ...place))![1]).toBeCloseTo(9000, 0);
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.press("+");
  const near = await read(page, ...place);
  await page.keyboard.press("f");
  expect(await read(page, ...place)).not.toEqual(near);
});

test("says what went wrong and tries again", async ({ page }) => {
  await createProject(page, "apartment");
  await planReady(page);
  for (const [label, value] of Object.entries(HEIGHTS)) await enter(page, label, value);
  await properties(page).getByRole("button", { name: "Create 3D model" }).click();
  const show = properties(page).getByRole("button", { name: "Open in 3D" });
  await expect(show).toBeVisible({ timeout: 30_000 });

  await page.route("**/api/projects/*/solid", (route) => route.fulfill({ status: 200, body: "not a model" }));
  await show.click();
  await expect(page.getByText("The 3D model could not be loaded")).toBeVisible({ timeout: 20_000 });
  await page.unrouteAll();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(picture(page)).toBeVisible();

  await page.route("**/api/projects/*/solid", (route) =>
    route.request().method() === "POST" ? route.fulfill({ status: 503, body: "" }) : route.continue(),
  );
  await enter(page, "Storey", "2600");
  await expect(page.getByText("The 3D model could not be updated")).toBeVisible();
  await expect(picture(page)).toBeVisible();
  await page.unrouteAll();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(properties(page)).toContainText("12 × 9 × 2.75 m", { timeout: 30_000 });
  await expect(page.getByText("The 3D model could not be updated")).toHaveCount(0);
});

test("explains when the browser cannot show 3D", async ({ page }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return type.startsWith("webgl") ? null : Reflect.apply(original, this, [type, ...rest]);
    } as typeof original;
  });
  await createProject(page, "apartment");
  await planReady(page);
  await viewTab(page, "3D").click();
  for (const [label, value] of Object.entries(HEIGHTS)) await enter(page, label, value);
  await page.getByRole("button", { name: "Create 3D model" }).click();
  await expect(page.getByText("This browser cannot show 3D")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("link", { name: "Download DAE" })).toBeVisible();
  await page.keyboard.press("Escape");
  await viewTab(page, "Plan").click();
  await expect(page.getByRole("contentinfo")).toContainText("8 walls");
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true });

  test("shows the 3D model and follows the fingers", async ({ page }) => {
    await open(page);
    await page.setViewportSize({ width: 390, height: 780 });
    await expect(page.getByRole("button", { name: "Overview" })).toBeInViewport();
    const box = (await picture(page).boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];

    const touch = await page.context().newCDPSession(page);
    const move = async (...steps: [number, number][][]) => {
      for (const [index, points] of steps.entries()) {
        await touch.send("Input.dispatchTouchEvent", {
          type: index ? "touchMove" : "touchStart",
          touchPoints: points.map(([left, top], id) => ({ x: x + left, y: y + top, id })),
        });
      }
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      return picture(page).screenshot();
    };
    const first = await picture(page).screenshot();
    const turned = await move([[0, 0]], [[30, 0]], [[90, 10]]);
    expect(turned.equals(first)).toBe(false);
    const closer = await move([[-20, 0], [20, 0]], [[-50, 0], [50, 0]], [[-90, 0], [90, 0]]);
    expect(closer.equals(turned)).toBe(false);
    // Neither of them selects anything, but a tap does.
    await page.getByRole("button", { name: "Properties", exact: true }).click();
    await expect(properties(page).getByRole("button", { name: "Clear selection" })).toHaveCount(0);
    await page.getByRole("button", { name: "Close panel" }).click({ position: { x: 20, y: 300 } });
    await page.touchscreen.tap(x, y);
    await page.getByRole("button", { name: "Properties", exact: true }).click();
    await expect(properties(page).getByRole("button", { name: "Clear selection" })).toBeVisible();
    await page.getByRole("button", { name: "Close panel" }).click({ position: { x: 20, y: 300 } });
    await page.getByRole("button", { name: "Elements", exact: true }).click();
    await expect(elements(page).getByRole("checkbox", { name: "Floors" })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
