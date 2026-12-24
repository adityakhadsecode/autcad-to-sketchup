"use client";

import type { Unit } from "@planform/shared";
import { Button } from "@/components/button";
import { LengthField } from "@/components/fields";
import { Icon } from "@/components/icons";
import { Section } from "@/features/drawing/section";
import { setFinish, setHeights } from "@/features/plan/edit";
import type { EditorState, PlanEditor } from "@/features/plan/editor";
import { MaterialSelect } from "@/features/plan/materials-panel";

/** Properties of a selected floor. It is not an element of the plan, but follows from the walls. */
export function FloorPanel({ editor, state, unit, onShow, onClear }: {
  editor: PlanEditor;
  state: EditorState;
  unit: Unit;
  onShow: () => void;
  onClear: () => void;
}) {
  return (
    <Section
      title="Floor"
      aside={
        <span className="flex">
          <Button variant="ghost" size="icon" aria-label="Zoom to selection" title="Zoom to selection" onClick={onShow}>
            <Icon name="fit" />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Clear selection" title="Clear selection (Esc)" onClick={onClear}>
            <Icon name="close" />
          </Button>
        </span>
      }
    >
      <LengthField
        label="Thickness"
        unit={unit}
        value={state.model.heights.slab}
        empty="No floor"
        hint="Of all floors. Empty removes them."
        onChange={(slab) => editor.apply((model) => setHeights(model, { slab }))}
      />
      <MaterialSelect
        editor={editor}
        model={state.model}
        label="Material"
        value={state.model.finishes.slab}
        none="None"
        assign={(model, id) => setFinish(model, "slab", id)}
      />
      <p className="mt-1.5 text-sm text-muted">
        The outline follows the outer faces of the walls. Move those to change it.
      </p>
    </Section>
  );
}
