import { readFile } from "node:fs/promises";
import { type Page, expect, test } from "@playwright/test";
import { choose, createProject, planReady, projectId, sample } from "./support";

async function create(page: Page, name: string) {
  await createProject(page, name);
  // The plan would open by itself as soon as it is ready.
  await page.getByRole("button", { name: "Drawing", exact: true }).click();
}

/** Share of canvas pixels that differ clearly from the background. */
const inkedPixels = (page: Page) =>
  page.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    let inked = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index]! + data[index + 1]! + data[index + 2]! > 200) inked++;
    }
    return (4 * inked) / data.length;
  });

test("uploads a plan, shows it and lists the project", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No projects yet" })).toBeVisible();
  await page.getByRole("link", { name: "Upload a drawing" }).click();
  await choose(page, sample("apartment"));
  await expect(page.getByLabel("Project name")).toHaveValue("apartment");
  await page.getByLabel("Project name").fill("Flat 12, first floor");
  await page.getByRole("button", { name: "Create project" }).click();

  await expect(page.getByRole("heading", { name: "Flat 12, first floor" })).toBeVisible();
  // The first drawing also waits for the CAD engine.
  await expect(page.locator("canvas")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Drawing", exact: true }).click();
  await expect(page.getByText("1 drawing unit is 1 mm. Set in the file.")).toBeVisible();
  await expect.poll(() => inkedPixels(page)).toBeGreaterThan(0.005);

  // Layers that are off in the file start hidden.
  await expect(page.getByLabel(/^A-ANNO-NOTE/)).not.toBeChecked();
  await expect(page.getByLabel(/^A-WALL/)).toBeChecked();

  await page.goto("/");
  const row = page.getByRole("row", { name: /Flat 12, first floor/ });
  await expect(row).toContainText("Ready");
  await expect(row).toContainText(/\d+\.\d+ × \d+(\.\d+)? m/);
  expect(problems).toEqual([]);
});

test("hides layers, selects objects and downloads the parsed data", async ({ page }) => {
  await create(page, "apartment");
  await expect.poll(() => inkedPixels(page)).toBeGreaterThan(0.005);
  const all = await inkedPixels(page);
  await page.getByRole("button", { name: "Hide all" }).click();
  await expect.poll(() => inkedPixels(page)).toBe(0);

  // With only the walls visible, "show everything" puts the building's corner at a known place.
  await page.getByRole("listitem").filter({ hasText: "A-WALL" }).hover();
  await page.getByRole("button", { name: "Show only A-WALL" }).click();
  await expect.poll(() => inkedPixels(page)).toBeGreaterThan(0);
  expect(await inkedPixels(page)).toBeLessThan(all);
  await page.locator("canvas").press("f");

  const box = (await page.locator("canvas").boundingBox())!;
  // The plan is 12 × 9 m and limited by its width or height, with a margin of 40 pixels.
  const scale = Math.min((box.width - 80) / 12_000, (box.height - 80) / 9000);
  const left = box.width / 2 - 6000 * scale;
  await page.locator("canvas").click({ position: { x: left, y: box.height / 2 } });
  const details = page.getByRole("complementary", { name: "Details" });
  await expect(details.getByRole("heading", { name: "Polyline" })).toBeVisible();
  await expect(details).toContainText("A-WALL");
  await expect(details).toContainText(/Closed/);
  await page.keyboard.press("Escape");
  await expect(details.getByRole("heading", { name: "Polyline" })).toBeHidden();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Parsed data (JSON)" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("apartment.ir.json");
  const ir = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(ir.schema_version).toBe("1.0.0");
  expect(ir.entities.length).toBeGreaterThan(100);

  const [original] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Original DXF" }).click(),
  ]);
  expect(await readFile(await original.path())).toEqual(await readFile(sample("apartment")));
});

test("asks for the unit when the file has none, and remembers the answer", async ({ page }) => {
  await create(page, "messy");
  await expect(page.getByRole("heading", { name: "Confirm the unit" })).toBeVisible();
  await expect(page.getByRole("contentinfo")).toContainText("Unit not confirmed");
  await expect(page.getByText(/Drawing width/).locator("xpath=following-sibling::dd")).toContainText("units");

  await page.getByRole("radio", { name: /centimetres/i }).check();
  await page.getByRole("button", { name: "Use centimetres" }).click();
  await expect(page.getByText("1 drawing unit is 1 cm. Confirmed by you.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("1 drawing unit is 1 cm. Confirmed by you.")).toBeVisible();
  await expect(page.getByRole("contentinfo")).toContainText("Unit: cm");
});

test("shows where the problems in a drawing are", async ({ page }) => {
  await create(page, "messy");
  const gap = page.getByRole("listitem").filter({ hasText: "small gap between line ends" });
  await gap.getByRole("button", { name: "Show in drawing" }).click();
  await expect(gap.getByRole("button", { name: "Done" })).toBeVisible();
  await gap.getByRole("button", { name: "Done" }).click();
  await expect(gap.getByRole("button", { name: "Show in drawing" })).toBeVisible();
});

test("refuses files that are not drawings, before uploading them", async ({ page }) => {
  await page.goto("/projects/new");
  const submit = page.getByRole("button", { name: "Create project" });
  const file = (name: string, content: string) => ({
    name,
    mimeType: "application/octet-stream",
    buffer: Buffer.from(content),
  });
  await choose(page, file("plan.dwg", "AC1032"));
  await expect(page.getByText(/DWG files are not supported yet/)).toBeVisible();
  await expect(submit).toBeDisabled();
  await choose(page, file("notes.dxf", "not a drawing"));
  await expect(page.getByText(/does not contain a DXF drawing/)).toBeVisible();
  await expect(submit).toBeDisabled();
  await choose(page, sample("apartment"));
  await expect(submit).toBeEnabled();
});

test("explains a damaged file and accepts a replacement", async ({ page }) => {
  await page.goto("/projects/new");
  await choose(page, {
    name: "damaged.dxf",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("0\nSECTION\n2\nENTITIES\n0\nLI"),
  });
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByText("“damaged.dxf” could not be read")).toBeVisible({ timeout: 30_000 });
  // Reading the same broken file again cannot help.
  await expect(page.getByRole("button", { name: "Try again" })).toBeHidden();

  await choose(page, sample("apartment"));
  await page.getByRole("button", { name: "Upload drawing" }).click();
  await expect(page.locator("canvas")).toBeVisible({ timeout: 30_000 });
});

test("uploads a large drawing completely", async ({ page }) => {
  // Comments (group code 999) make the file large without making it slow to read.
  const comment = `999\n${"x".repeat(200)}\n`;
  const plan = await readFile(sample("apartment"), "utf8");
  const end = plan.lastIndexOf("  0", plan.lastIndexOf("EOF"));
  const filler = comment.repeat(Math.ceil(12_000_000 / comment.length));
  const content = Buffer.from(plan.slice(0, end) + filler + plan.slice(end));
  await create(page, "apartment");
  await planReady(page);
  const id = projectId(page);
  const response = await page.request.put(`/api/projects/${id}/drawing`, {
    headers: { "X-Filename": "large.dxf", "Content-Type": "application/octet-stream" },
    data: content,
    timeout: 20_000,
  });
  expect(response.status()).toBe(202);
  expect((await response.json()).drawing.size_bytes).toBe(content.length);
  await expect
    .poll(async () => (await (await page.request.get(`/api/projects/${id}`)).json()).job.status, {
      timeout: 30_000,
    })
    .toBe("succeeded");
});

test("goes on with a drawing when the page was closed in the meantime", async ({ page, context }) => {
  await page.goto("/projects/new");
  await choose(page, sample("apartment"));
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByRole("heading", { name: "Reading your drawing" })).toBeVisible();
  const address = page.url();
  await page.close();

  const later = await context.newPage();
  await later.goto(address);
  await expect(later.locator("canvas")).toBeVisible({ timeout: 40_000 });
  await planReady(later);
});

test("renames and deletes a project", async ({ page }) => {
  await create(page, "apartment");
  await page.getByRole("button", { name: "Rename project" }).click();
  await page.getByLabel("Project name").fill("Second try");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Second try" })).toBeVisible();
  const address = page.url();

  await page.goto("/");
  await page.getByRole("button", { name: "Delete Second try" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete project" }).click();
  await expect(page.getByRole("heading", { name: "No projects yet" })).toBeVisible();
  await page.goto(address);
  await expect(page.getByText("This project does not exist")).toBeVisible();
});

test("keeps projects private to the browser that created them", async ({ page, browser }) => {
  await create(page, "apartment");
  const other = await browser.newContext();
  const visitor = await other.newPage();
  await visitor.goto(page.url());
  await expect(visitor.getByText("This project does not exist")).toBeVisible();
  const id = projectId(page);
  expect((await visitor.request.get(`/api/projects/${id}/drawing/source`)).status()).toBe(404);
  await other.close();
});

test("works on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await create(page, "apartment");
  await expect(page.getByRole("complementary", { name: "Layers" })).toBeHidden();
  await page.getByRole("button", { name: "Layers", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Layers" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("complementary", { name: "Layers" })).toBeHidden();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
