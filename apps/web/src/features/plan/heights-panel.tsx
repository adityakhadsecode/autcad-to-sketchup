"use client";

import { type Heights, type MissingHeight, type Unit, furnitureKindSchema } from "@planform/shared";
import { LengthField } from "@/components/fields";
import { Section } from "@/features/drawing/section";
import { plural } from "@/lib/format";
import { setHeights } from "./edit";
import type { EditorState, PlanEditor } from "./editor";
import { FURNITURE_NAMES } from "./names";

interface HeightField {
  key: MissingHeight["height"];
  label: string;
  /** What needs this height. */
  noun: string;
  allowZero?: boolean;
}

const FIELDS: HeightField[] = [
  { key: "wall", label: "Storey", noun: "element" },
  { key: "door", label: "Doors", noun: "door" },
  { key: "window_sill", label: "Window sills", noun: "window", allowZero: true },
  { key: "window_head", label: "Window tops", noun: "window" },
  { key: "opening", label: "Passages", noun: "passage" },
];

/** Heights for the whole storey. Nothing is filled in, because a plan does not show them. */
export function HeightsPanel({ editor, state, unit }: { editor: PlanEditor; state: EditorState; unit: Unit }) {
  const { heights, openings, stairs, furniture } = state.model;
  const { window_sill: sill, window_head: head } = heights;
  const change = (values: Partial<Heights>) => editor.apply((model) => setHeights(model, values));
  // Most plans have no passages. Their field appears with the first one.
  const hasPassages = heights.opening !== null || openings.some(({ kind }) => kind === "opening");
  const needed = (key: HeightField["key"], noun: string) => {
    const missing = heights[key] === null && state.resolution.missing.find(({ height }) => height === key);
    return missing ? `Needed for ${plural(missing.element_ids.length, noun)}.` : undefined;
  };
  const kinds = furnitureKindSchema.options
    .map((kind) => ({ kind, pieces: furniture.filter((piece) => piece.kind === kind) }))
    .filter(({ kind, pieces }) => pieces.length > 0 || heights.furniture[kind] !== null);
  return (
    <Section title="Heights">
      <p className="mb-1 text-sm text-muted">
        A floor plan does not show heights, so none are assumed. The 3D model needs them.
      </p>
      {FIELDS.filter(({ key }) => key !== "opening" || hasPassages).map(({ key, label, noun, allowZero }) => (
        <LengthField
          key={key}
          label={label}
          unit={unit}
          value={heights[key]}
          empty="Not set"
          allowZero={allowZero}
          hint={needed(key, noun)}
          onChange={(value) => change({ [key]: value })}
        />
      ))}
      <p className="mt-1 text-xs text-muted">Measured from the floor. Single elements can differ.</p>
      {sill !== null && head !== null && sill >= head && (
        <p role="alert" className="mt-1 text-sm text-danger">
          The tops of the windows must be above their sills.
        </p>
      )}
      {(stairs.length > 0 || heights.stair !== null) && (
        <div className="mt-2 border-t border-line pt-2">
          <LengthField
            label="Stairs climb"
            unit={unit}
            value={heights.stair}
            empty="Not set"
            hint={
              heights.stair === null && stairs.some(({ height }) => height === null)
                ? "From this floor to the next one. Stairs are left out of the 3D model without it."
                : "From this floor to the next one."
            }
            onChange={(stair) => change({ stair })}
          />
          <LengthField
            label="Stair slab"
            unit={unit}
            value={heights.stair_slab}
            empty="Solid"
            hint="Thickness, optional. Without it, stairs are solid down to the floor."
            onChange={(stair_slab) => change({ stair_slab })}
          />
        </div>
      )}
      {kinds.length > 0 && (
        <div className="mt-2 border-t border-line pt-2">
          {kinds.map(({ kind }) => (
            <LengthField
              key={kind}
              label={FURNITURE_NAMES[kind][1]}
              unit={unit}
              value={heights.furniture[kind]}
              empty="Not set"
              hint={kind === "shower" ? "Of the tray, not of the screen." : undefined}
              onChange={(value) =>
                editor.apply((model) =>
                  setHeights(model, { furniture: { ...model.heights.furniture, [kind]: value } }),
                )
              }
            />
          ))}
          <p className="mt-1 text-xs text-muted">
            Up to the highest point of each piece. Furniture without a height is left out of the 3D model.
          </p>
        </div>
      )}
      <div className="mt-2 border-t border-line pt-2">
        <LengthField
          label="Floor slab"
          unit={unit}
          value={heights.slab}
          empty="No floor"
          hint="Thickness, optional. It lies below the walls."
          onChange={(slab) => change({ slab })}
        />
      </div>
    </Section>
  );
}
