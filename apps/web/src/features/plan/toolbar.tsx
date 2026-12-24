"use client";

import { Button } from "@/components/button";
import { Icon, Spinner } from "@/components/icons";
import { type EditorState, type PlanEditor, TOOLS } from "./editor";
import { TOOL_INFO } from "./names";

/** Tools for changing the plan, undo and redo, and whether everything is saved. */
export function PlanToolbar({ editor, state, underlay, onUnderlay }: {
  editor: PlanEditor;
  state: EditorState;
  /** Whether the drawing shows below the plan. */
  underlay: boolean;
  onUnderlay: (underlay: boolean) => void;
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 max-md:contents">
      <div
        role="toolbar"
        aria-label="Plan tools"
        className="flex min-w-0 items-center gap-0.5 overflow-x-auto max-md:order-last max-md:w-full"
      >
        {TOOLS.map((tool) => {
          const { label, key } = TOOL_INFO[tool];
          const active = state.tool === tool;
          return (
            <button
              key={tool}
              type="button"
              aria-pressed={active}
              disabled={state.suggested}
              title={`${label} (${key})`}
              onClick={() => editor.setTool(tool)}
              className={`flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-sm px-2 text-sm focus-visible:-outline-offset-2 max-md:h-9 max-md:min-w-0 max-md:flex-1 max-md:px-1 disabled:cursor-not-allowed disabled:opacity-50 ${
                active ? "bg-action text-white" : "text-muted enabled:hover:bg-raised enabled:hover:text-ink"
              }`}
            >
              <Icon name={tool} />
              <span className="max-[69rem]:sr-only">{label}</span>
            </button>
          );
        })}
        <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-line" />
        <HistoryButtons editor={editor} state={state} />
        <Button
          variant="ghost"
          size="icon"
          className={`shrink-0 focus-visible:-outline-offset-2 ${underlay ? "text-accent" : ""}`}
          aria-label="Show the drawing below the plan"
          aria-pressed={underlay}
          title="Show the drawing below the plan"
          onClick={() => onUnderlay(!underlay)}
        >
          <Icon name="eye" />
        </Button>
      </div>
      <SaveState editor={editor} state={state} />
    </div>
  );
}

export function HistoryButtons({ editor, state }: { editor: PlanEditor; state: EditorState }) {
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        className="shrink-0 focus-visible:-outline-offset-2"
        aria-label="Undo"
        title="Undo (Ctrl+Z)"
        disabled={!state.canUndo || state.suggested}
        onClick={() => editor.undo()}
      >
        <Icon name="undo" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className="shrink-0 focus-visible:-outline-offset-2"
        aria-label="Redo"
        title="Redo (Ctrl+Shift+Z)"
        disabled={!state.canRedo || state.suggested}
        onClick={() => editor.redo()}
      >
        <Icon name="redo" />
      </Button>
    </>
  );
}

export function SaveState({ editor, state: { save } }: { editor: PlanEditor; state: EditorState }) {
  const failed = save.state === "failed" || save.state === "conflict";
  return (
    <p
      role="status"
      title={failed ? save.message : undefined}
      className={`ml-auto flex shrink-0 items-center gap-1.5 text-sm ${failed ? "text-danger" : "text-muted"}`}
    >
      {save.state === "saved" && (
        <>
          <Icon name="check" /> Saved
        </>
      )}
      {(save.state === "pending" || save.state === "saving") && (
        <>
          <Spinner className="size-3.5" /> Saving…
        </>
      )}
      {failed && (
        <>
          <Icon name="error" /> Not saved
          {save.state === "failed" && (
            <Button size="sm" onClick={() => void editor.saveNow()}>
              Try again
            </Button>
          )}
        </>
      )}
    </p>
  );
}
