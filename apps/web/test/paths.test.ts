import { expect, it } from "vitest";
import { isProjectId, projectPath } from "@/lib/paths";

it("accepts only an ID as the project of a link", () => {
  const id = "0b9f4b1e-52a5-4a55-9f0e-6b0f7f3c2d11";
  expect(isProjectId(new URL(projectPath(id), "http://x").searchParams.get("id"))).toBe(true);
  for (const other of [null, "", "..", `../${id}`, `${id}/model`, `${id}?x`, `${id}\n`, id.toUpperCase()]) {
    expect(isProjectId(other), String(other)).toBe(false);
  }
});
