import type { BuildingModel, SavedModel } from "@planform/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addWall, remove, updateWalls } from "@/features/plan/edit";
import { PlanEditor } from "@/features/plan/editor";
import { ApiRequestError } from "@/lib/api";
import { house } from "./plan";

const RESOLUTION = { walls: [], rooms: [], roofs: [], issues: [], missing: [] };
const answer = (revision: number): SavedModel => ({ revision, resolution: { ...RESOLUTION } });

let send: ReturnType<typeof vi.fn<(revision: number, model: BuildingModel) => Promise<SavedModel>>>;
let editor: PlanEditor;
const thicker = (thickness: number) => (model: BuildingModel) =>
  updateWalls(model, new Set(["south"]), { thickness });

beforeEach(() => {
  vi.useFakeTimers();
  send = vi.fn(async (revision: number) => answer(revision + 1));
  editor = new PlanEditor({ revision: 1, edited: false, model: house(), resolution: RESOLUTION }, send);
});
afterEach(() => vi.useRealTimers());

describe("saving", () => {
  it("collects quick changes into one save", async () => {
    editor.apply(thicker(300));
    editor.apply(thicker(400));
    expect(editor.getState().save.state).toBe("pending");
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![0]).toBe(1);
    expect(send.mock.calls[0]![1].walls[0]!.thickness).toBe(400);
    expect(editor.getState()).toMatchObject({ save: { state: "saved" }, edited: true, revision: 2 });
    expect(editor.unsaved).toBe(false);
  });

  it("saves again when something changed during a save, with the new revision", async () => {
    editor.apply(thicker(300));
    send.mockImplementationOnce(async (revision) => {
      editor.apply(thicker(500));
      return answer(revision + 1);
    });
    await vi.runAllTimersAsync();
    expect(send.mock.calls.map(([revision, model]) => [revision, model.walls[0]!.thickness])).toEqual([
      [1, 300],
      [2, 500],
    ]);
    expect(editor.getState().resolvedModel).toBe(editor.getState().model);
  });

  it("tries again after a lost connection", async () => {
    send.mockRejectedValueOnce(new ApiRequestError("network_error", "No connection."));
    editor.apply(thicker(300));
    await vi.advanceTimersByTimeAsync(700);
    expect(editor.getState().save).toEqual({ state: "failed", message: "No connection.", retry: true });
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(2);
    expect(editor.getState().save.state).toBe("saved");
  });

  it("does not repeat a refused model, but saves the next change", async () => {
    send.mockRejectedValueOnce(new ApiRequestError("bad_request", "No."));
    editor.apply(thicker(300));
    await vi.runAllTimersAsync();
    expect(send).toHaveBeenCalledTimes(1);
    expect(editor.getState().save).toMatchObject({ state: "failed", retry: false });
    editor.apply(thicker(310));
    await vi.runAllTimersAsync();
    expect(editor.getState().save.state).toBe("saved");
  });

  it("stops at a conflict instead of overwriting", async () => {
    send.mockRejectedValue(new ApiRequestError("conflict", "Changed elsewhere."));
    editor.apply(thicker(300));
    await vi.runAllTimersAsync();
    editor.apply(thicker(301));
    await vi.runAllTimersAsync();
    await editor.saveNow();
    expect(send).toHaveBeenCalledTimes(1);
    expect(editor.getState().save.state).toBe("conflict");
    expect(editor.unsaved).toBe(true);
  });
});

describe("history", () => {
  it("undoes and redoes, and saves the result", async () => {
    const before = editor.getState().model;
    editor.apply(thicker(300));
    editor.apply(thicker(400));
    editor.undo();
    editor.undo();
    editor.undo();
    expect(editor.getState()).toMatchObject({ canUndo: false, canRedo: true });
    expect(editor.getState().model).toBe(before);
    expect(editor.unsaved).toBe(false);
    editor.redo();
    expect(editor.getState().model.walls[0]!.thickness).toBe(300);
    editor.apply(thicker(350));
    expect(editor.getState().canRedo).toBe(false);
    await vi.runAllTimersAsync();
    expect(send.mock.lastCall![1].walls[0]!.thickness).toBe(350);
  });

  it("counts a drag as one change, and nothing when it is cancelled", () => {
    for (const thickness of [210, 220, 230]) editor.preview(thicker(thickness));
    expect(editor.getState().model.walls[0]!.thickness).toBe(230);
    expect(editor.unsaved).toBe(false);
    editor.endPreview(true);
    editor.undo();
    expect(editor.getState().model.walls[0]!.thickness).toBe(200);
    expect(editor.getState().canUndo).toBe(false);

    editor.preview(thicker(999));
    editor.endPreview(false);
    expect(editor.getState().model.walls[0]!.thickness).toBe(200);
  });

  it("selects what was added and forgets what is gone", () => {
    const id = editor.insert((model) => addWall(model, { start: [1000, 1000], end: [2000, 1000] }, 100))!;
    expect([...editor.getState().selection]).toEqual([id]);
    editor.apply((model) => remove(model, new Set([id])));
    expect(editor.getState().selection.size).toBe(0);
    editor.select("south");
    editor.select("east", true);
    editor.select("south", true);
    expect([...editor.getState().selection]).toEqual(["east"]);
  });

  it("starts with sizes from the plan", () => {
    expect(editor.getState().settings).toMatchObject({
      thickness: 200,
      widths: { door: 900, window: 1200, opening: null },
    });
  });
});

describe("a suggestion", () => {
  it("is shown, but neither saved nor mixed with other changes until it is accepted", async () => {
    const before = editor.getState().model;
    editor.apply(thicker(300));
    editor.select("east");
    editor.setTool("wall");
    editor.suggest(thicker(400), ["south"]);
    expect(editor.getState()).toMatchObject({ suggested: true, tool: "select" });
    expect(editor.getState().model.walls[0]!.thickness).toBe(400);
    expect(editor.plan.walls[0]!.thickness).toBe(300);

    // Nothing else changes the plan in the meantime.
    editor.apply(thicker(1));
    editor.preview(thicker(2));
    editor.endPreview(true);
    editor.undo();
    editor.redo();
    editor.setTool("door");
    expect(editor.insert((model) => addWall(model, { start: [1000, 1000], end: [2000, 1000] }, 100))).toBeNull();
    expect(editor.getState()).toMatchObject({ suggested: true, tool: "select" });
    expect(editor.getState().model.walls.map(({ thickness }) => thickness)[0]).toBe(400);
    await vi.runAllTimersAsync();
    expect(send.mock.calls.map(([, model]) => model.walls[0]!.thickness)).toEqual([300]);

    // Another version of it takes its place, and starts from the plan again.
    editor.suggest((model) => updateWalls(model, new Set(["east"]), { thickness: 111 }), ["east"]);
    expect(editor.getState().model.walls.map(({ thickness }) => thickness).slice(0, 2)).toEqual([300, 111]);
    editor.endSuggestion(true);
    expect(editor.getState()).toMatchObject({ suggested: false, canUndo: true });
    await vi.runAllTimersAsync();
    expect(send.mock.lastCall![1].walls[1]!.thickness).toBe(111);
    editor.undo();
    expect(editor.getState().model.walls.map(({ thickness }) => thickness).slice(0, 2)).toEqual([300, 200]);
    editor.undo();
    expect(editor.getState().model).toBe(before);
  });

  it("can be taken back, with the selection from before", async () => {
    const before = editor.getState().model;
    editor.select("east");
    editor.suggest((model) => remove(model, new Set(["south"])), ["south"]);
    editor.suggest(thicker(400), ["south", "west"]);
    editor.endSuggestion(false);
    editor.endSuggestion(true);
    expect(editor.getState()).toMatchObject({ suggested: false, canUndo: false });
    expect(editor.getState().model).toBe(before);
    expect([...editor.getState().selection]).toEqual(["east"]);
    await vi.runAllTimersAsync();
    expect(send).not.toHaveBeenCalled();
  });

  it("does not keep elements selected that it deleted", () => {
    editor.suggest((model) => remove(model, new Set(["south"])), ["south", "east"]);
    expect([...editor.getState().selection]).toEqual(["south", "east"]);
    editor.endSuggestion(true);
    expect([...editor.getState().selection]).toEqual(["east"]);
  });
});

describe("waiting until everything is saved", () => {
  it("does not wait for the pause after a change", async () => {
    expect(await editor.settle()).toBe(true);
    editor.apply(thicker(300));
    const settled = editor.settle();
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled).toBe(true);
    expect(editor.getState().revision).toBe(2);
  });

  it("includes changes from during a save", async () => {
    editor.apply(thicker(300));
    send.mockImplementationOnce(async (revision) => {
      editor.apply(thicker(500));
      return answer(revision + 1);
    });
    const settled = editor.settle();
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled).toBe(true);
    expect(editor.getState()).toMatchObject({ revision: 3 });
    expect(editor.unsaved).toBe(false);
  });

  it("says when it did not work", async () => {
    send.mockRejectedValueOnce(new ApiRequestError("network_error", "No connection."));
    editor.apply(thicker(300));
    const settled = editor.settle();
    await vi.advanceTimersByTimeAsync(1);
    expect(await settled).toBe(false);
  });
});
