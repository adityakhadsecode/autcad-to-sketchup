"use client";

import { type RoofForm, type Unit, roofSchema } from "@planform/shared";
import { Button } from "@/components/button";
import { ChoiceField, LengthField, SelectField, SlopeField } from "@/components/fields";
import { Icon } from "@/components/icons";
import { Section } from "@/features/drawing/section";
import { setFinish, setRoofForm, turnRidge, updateRoof } from "./edit";
import type { EditorState, PlanEditor } from "./editor";
import { MaterialSelect } from "./materials-panel";
import { ROOF_NAMES, hasSides, lowSide, lowSides, turnable } from "./roof";

const EDGE_NAMES = { left: "Left", right: "Right", top: "Top", bottom: "Bottom" };

/** The roof over the whole building. Nothing is filled in, because a plan does not show how steep it is. */
export function RoofPanel({ editor, state, unit, selected }: {
  editor: PlanEditor;
  state: EditorState;
  unit: Unit;
  /** The roof was clicked in the 3D model. */
  selected?: { onShow: () => void; onClear: () => void };
}) {
  const { model, resolution } = state;
  const { roof } = model;
  const change = (values: Parameters<typeof updateRoof>[1]) => editor.apply((base) => updateRoof(base, values));
  return (
    <Section
      title="Roof"
      aside={
        selected && (
          <span className="flex">
            <Button variant="ghost" size="icon" aria-label="Zoom to selection" title="Zoom to selection" onClick={selected.onShow}>
              <Icon name="fit" />
            </Button>
            <Button variant="ghost" size="icon" aria-label="Clear selection" title="Clear selection (Esc)" onClick={selected.onClear}>
              <Icon name="close" />
            </Button>
          </span>
        )
      }
    >
      <SelectField
        label="Form"
        value={roof?.form ?? "none"}
        onChange={(event) => {
          const form = roofSchema.shape.form.safeParse(event.target.value);
          editor.apply((base) => setRoofForm(base, form.success ? form.data : null));
        }}
      >
        <option value="none">No roof</option>
        {(Object.entries(ROOF_NAMES) as [RoofForm, string][]).map(([form, name]) => (
          <option key={form} value={form}>
            {name}
          </option>
        ))}
      </SelectField>
      {roof && (
        <>
          {roof.form !== "flat" && (
            <SlopeField
              label="Pitch"
              value={roof.pitch}
              min={1}
              max={80}
              empty="Not set"
              hint={roof.pitch === null ? "In degrees, or like 6:12 or 50%." : undefined}
              onChange={(pitch) => change({ pitch })}
            />
          )}
          {roof.form === "shed" && (
            <>
              <ChoiceField
                label="Low side"
                value={lowSide(model)}
                options={lowSides(model)
                  .map(({ edge }) => ({ value: edge, label: EDGE_NAMES[edge] }))
                  .reverse()}
                onChange={(edge) =>
                  editor.apply((base) =>
                    updateRoof(base, { direction: lowSides(base).find((side) => side.edge === edge)!.direction }),
                  )
                }
              />
              <p className="mb-1 text-xs text-muted">As seen in the plan. An outer wall can be made the low side as well.</p>
            </>
          )}
          <LengthField
            label="Thickness"
            unit={unit}
            value={roof.thickness}
            empty={roof.form === "flat" ? "Not set" : "Solid"}
            hint={
              roof.form === "flat"
                ? undefined
                : "Optional, at right angles to the slope. Without it, the roof is solid down to the walls."
            }
            onChange={(thickness) => change({ thickness })}
          />
          <LengthField
            label="Overhang"
            unit={unit}
            allowZero
            value={roof.overhang}
            hint="Beyond the outer walls, seen from above."
            onChange={(overhang) => overhang !== null && change({ overhang })}
          />
          {turnable(model, resolution).length > 0 && (
            <Button size="sm" className="my-1" onClick={() => editor.apply((base) => turnRidge(base, resolution))}>
              Turn the ridge by 90°
            </Button>
          )}
          {selected && (
            <MaterialSelect
              editor={editor}
              model={model}
              label="Material"
              value={model.finishes.roof}
              none="None"
              assign={(base, id) => setFinish(base, "roof", id)}
            />
          )}
          <p className="mt-1 text-xs text-muted">
            {hasSides(roof) && "Select an outer wall to choose a slope or a gable above it. "}
            The roof begins at the storey height, above the outer faces of the walls.
          </p>
        </>
      )}
    </Section>
  );
}
