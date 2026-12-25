import { fileURLToPath } from "node:url";
import { type Page, expect } from "@playwright/test";

export const sample = (name: string) =>
  fileURLToPath(new URL(`../../../samples/${name}.dxf`, import.meta.url));

/** Chooses a file. The picker is ready once the size limit has been loaded from the API. */
export async function choose(page: Page, file: Parameters<ReturnType<Page["locator"]>["setInputFiles"]>[0]) {
  await expect(page.getByRole("button", { name: "Choose file" })).toBeEnabled();
  await page.getByLabel("Drawing file").setInputFiles(file);
}

/** The ID in the address of an open project. */
export const projectId = (page: Page) => new URL(page.url()).searchParams.get("id")!;

export async function createProject(page: Page, name: string) {
  await page.goto("/projects/new");
  await choose(page, sample(name));
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.locator("canvas")).toBeVisible({ timeout: 30_000 });
}

export const planReady = (page: Page) =>
  expect(page.getByRole("button", { name: "Plan", exact: true })).toBeEnabled({ timeout: 30_000 });

type Position = [x: number, y: number];

/** Converts drawing units into positions on the page, from what the status bar says about two points. */
export async function locator(page: Page): Promise<(x: number, y: number) => Position> {
  const canvas = (await page.locator("canvas").boundingBox())!;
  const status = page.getByRole("contentinfo");
  const read = async ([x, y]: Position): Promise<Position> => {
    // Leaving the canvas first makes sure that an old value is not read.
    await page.mouse.move(canvas.x + 5, 5);
    await expect(status).toContainText(/X\s*–\s*Y\s*–/);
    await page.mouse.move(x, y);
    await expect(status).toContainText(/X\s*[−-]?\d/);
    const [, east, north] = /X\s*([−\-\d,.]+)\s*Y\s*([−\-\d,.]+)/.exec((await status.textContent()) ?? "")!;
    const number = (text: string) => Number(text.replaceAll(",", "").replace("−", "-"));
    return [number(east!), number(north!)];
  };
  const [left, top] = [canvas.x + canvas.width * 0.2, canvas.y + canvas.height * 0.3];
  const [right, bottom] = [canvas.x + canvas.width * 0.8, canvas.y + canvas.height * 0.8];
  const first = await read([left, top]);
  const second = await read([right, bottom]);
  return (x, y) => [
    left + ((x - first[0]) / (second[0] - first[0])) * (right - left),
    top + ((y - first[1]) / (second[1] - first[1])) * (bottom - top),
  ];
}
