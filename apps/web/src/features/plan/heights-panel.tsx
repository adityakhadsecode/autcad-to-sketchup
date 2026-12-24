"use client";

import type { Heights, Unit } from "@planform/shared";
import { LengthField } from "@/components/fields";
import { Section } from "@/features/drawing/section";
import { setHeights } from "./edit";
import type { EditorState, PlanEditor } from "./editor";

const FIELDS: { key: keyof Heights; label: string; allowZero?: boolean }[] = [
  { key: "wall", label: "Storey" },
  { key: "door", label: "Doors" },
  { key: "window_sill", label: "Window sills", allowZero: true },
  { key: "window_head", label: "Window tops" },
];

/** Heights for the whole storey. Nothing is filled in, because a plan does not show them. */
export function HeightsPanel({ editor, state, unit }: { editor: PlanEditor; state: EditorState; unit: Unit }) {
  const { heights } = state.model;
  const { window_sill: sill, window_head: head } = heights;
  return (
    <Section title="Heights">
      <p className="mb-1 text-sm text-muted">
        A floor plan does not show heights, so none are assumed. The 3D model will need them.
      </p>
      {FIELDS.map(({ key, label, allowZero }) => (
        <LengthField
          key={key}
          label={label}
          unit={unit}
          value={heights[key]}
          empty="Not set"
          allowZero={allowZero}
          onChange={(value) => editor.apply((model) => setHeights(model, { [key]: value }))}
        />
      ))}
      <p className="mt-1 text-xs text-muted">Measured from the floor. Single elements can differ.</p>
      {sill !== null && head !== null && sill >= head && (
        <p role="alert" className="mt-1 text-sm text-danger">
          The tops of the windows must be above their sills.
        </p>
      )}
    </Section>
  );
}
