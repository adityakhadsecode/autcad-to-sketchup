"use client";

import type { Unit } from "@planform/shared";
import { Choice, LengthField } from "@/components/fields";
import type { EditorState, PlanEditor } from "./editor";
import { FurnitureKindField } from "./furniture-kind-field";
import { TOOL_INFO } from "./names";

/** Settings and a short instruction for the active tool. */
export function ToolOptions({ editor, state, unit }: { editor: PlanEditor; state: EditorState; unit: Unit }) {
  const { tool, settings } = state;
  if (tool === "select") return null;
  return (
    <div className="absolute top-3 left-1/2 z-10 -translate-x-1/2 rounded-sm border border-line bg-panel px-3 py-2 max-lg:top-14 max-lg:w-[calc(100%-1.5rem)] lg:w-max lg:max-w-[calc(100%-15rem)]">
      <p className="text-sm">{TOOL_INFO[tool].hint}</p>
      {tool === "wall" && (
        <div className="gap-4 xl:flex xl:items-center">
          <LengthField
            label="Thickness"
            unit={unit}
            value={settings.thickness}
            empty="Not known yet"
            onChange={(thickness) => editor.configure({ thickness })}
          />
          <div className="flex-1 py-1">
            <Choice
              label="Edge of the wall to draw along"
              value={settings.edge}
              options={[
                { value: "left", label: "Left face" },
                { value: "center", label: "Centre line" },
                { value: "right", label: "Right face" },
              ]}
              onChange={(edge) => editor.configure({ edge })}
            />
          </div>
        </div>
      )}
      {(tool === "door" || tool === "window" || tool === "opening") && (
        <LengthField
          label="Width"
          unit={unit}
          value={settings.widths[tool]}
          empty="Enter the width first"
          onChange={(width) => editor.configure({ widths: { ...settings.widths, [tool]: width } })}
        />
      )}
      {tool === "furniture" && (
        <FurnitureKindField value={settings.furniture} onChange={(furniture) => editor.configure({ furniture })} />
      )}
      {(tool === "column" || tool === "furniture") && (
        <div className="py-1">
          <Choice
            label={tool === "column" ? "Shape of the column" : "Shape of the piece"}
            value={settings.shapes[tool]}
            options={[
              { value: "rectangle", label: "Rectangle" },
              { value: "circle", label: "Circle" },
            ]}
            onChange={(shape) => editor.configure({ shapes: { ...settings.shapes, [tool]: shape } })}
          />
        </div>
      )}
    </div>
  );
}
