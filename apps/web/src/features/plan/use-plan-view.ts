"use client";

import { type RefObject, useEffect, useRef, useSyncExternalStore } from "react";
import type { DrawingRenderer } from "@/features/drawing/renderer";
import { remove } from "./edit";
import { type EditorState, type PlanEditor, TOOLS } from "./editor";
import { TOOL_INFO } from "./names";
import { PlanOverlay } from "./overlay";

const noSubscription = () => () => {};
const noState = () => null;

export const useEditorState = (editor: PlanEditor | null): EditorState | null =>
  useSyncExternalStore<EditorState | null>(
    editor?.subscribe ?? noSubscription,
    editor?.getState ?? noState,
    noState,
  );

/** Saves what is left when the plan is closed, and warns before the browser window closes. */
export function useSaveOnLeave(editor: PlanEditor | null): void {
  useEffect(() => {
    if (!editor) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (!editor.unsaved) return;
      void editor.saveNow();
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      void editor.saveNow();
    };
  }, [editor]);
}

/** Puts the plan on the canvas while `editor` is given. */
export function usePlanOverlay(
  renderer: DrawingRenderer | null,
  editor: PlanEditor | null,
  strength: number,
  /** Texts of the drawing that became room names. */
  roomTexts: ReadonlySet<string>,
  onNewRoom: () => void,
): RefObject<PlanOverlay | null> {
  const overlay = useRef<PlanOverlay | null>(null);
  const newRoom = useRef(onNewRoom);
  useEffect(() => {
    newRoom.current = onNewRoom;
  }, [onNewRoom]);

  useEffect(() => {
    if (!renderer || !editor) return;
    overlay.current = new PlanOverlay(editor, {
      corner: renderer.corner,
      onNewRoom: () => newRoom.current(),
    });
    renderer.setOverlay(overlay.current);
    const unsubscribe = editor.subscribe(renderer.refresh);
    return () => {
      unsubscribe();
      renderer.setOverlay(null);
      overlay.current = null;
    };
  }, [renderer, editor]);
  useEffect(() => renderer?.setUnderlay(strength, roomTexts), [renderer, strength, roomTexts]);
  return overlay;
}

/** Handles a key for the plan. Without an overlay, there are no tools. Returns whether it did something. */
export function handlePlanKey(event: KeyboardEvent, editor: PlanEditor, overlay: PlanOverlay | null): boolean {
  const state = editor.getState();
  if (event.ctrlKey || event.metaKey) {
    const key = event.key.toLowerCase();
    if (key === "z" && !event.shiftKey) editor.undo();
    else if (key === "y" || (key === "z" && event.shiftKey)) editor.redo();
    else return false;
    return true;
  }
  if (event.altKey) return false;
  if (event.key === "Escape") {
    if (state.suggested) editor.endSuggestion(false);
    else if (overlay?.cancel()) editor.select(null);
    else if (state.tool !== "select") editor.setTool("select");
    else editor.select(null);
    return true;
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    if (!state.selection.size) return false;
    editor.apply((model) => remove(model, state.selection));
    return true;
  }
  const tool = overlay && TOOLS.find((name) => TOOL_INFO[name].key === event.key.toUpperCase());
  if (!tool) return false;
  editor.setTool(tool);
  return true;
}
