"use client";

import type { BuildingModel, Material, Resolution } from "@planform/shared";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/button";
import { SelectField } from "@/components/fields";
import { Icon } from "@/components/icons";
import { Section } from "@/features/drawing/section";
import { addMaterial, chooseMaterial, removeMaterial, setFinish, updateMaterial } from "./edit";
import type { PlanEditor } from "./editor";
import { AS_KIND, FINISH_NAMES, finishKinds, freeName, isFull, presetValue, presetsLeft, usesOf } from "./materials";

/** Chooses one of the materials of the plan, or adds a common one and chooses that. */
export function MaterialSelect({ editor, model, label, value, none, assign }: {
  editor: PlanEditor;
  model: BuildingModel;
  label: string;
  /** Undefined: several elements with different materials. */
  value: string | null | undefined;
  /** What it means to have no material. */
  none: string;
  assign: (model: BuildingModel, id: string | null) => BuildingModel;
}) {
  const presets = isFull(model) ? [] : presetsLeft(model);
  return (
    <SelectField
      label={label}
      value={value === undefined ? "mixed" : (value ?? AS_KIND)}
      onChange={(event) => editor.apply((base) => chooseMaterial(base, event.target.value, assign))}
    >
      {value === undefined && (
        <option value="mixed" disabled>
          Different
        </option>
      )}
      <option value={AS_KIND}>{none}</option>
      {model.materials.length > 0 && (
        <optgroup label="In this plan">
          {model.materials.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </optgroup>
      )}
      {presets.length > 0 && (
        <optgroup label="Add">
          {presets.map((preset) => (
            <option key={preset.name} value={presetValue(preset)}>
              {preset.name}
            </option>
          ))}
        </optgroup>
      )}
    </SelectField>
  );
}

/** What each kind of element is made of, and the materials themselves. */
export function MaterialsPanel({ editor, model, resolution }: {
  editor: PlanEditor;
  model: BuildingModel;
  resolution: Resolution;
}) {
  const { materials, finishes } = model;
  return (
    <Section title="Materials">
      {finishKinds(model, resolution).map((kind) => (
        <MaterialSelect
          key={kind}
          editor={editor}
          model={model}
          label={FINISH_NAMES[kind]}
          value={finishes[kind]}
          none="None"
          assign={(base, id) => setFinish(base, kind, id)}
        />
      ))}
      <p className="mt-1 text-xs text-muted">
        Select an element to give it another one. The exported files use the same names and colours.
      </p>
      {materials.length > 0 && (
        <ul className="mt-2 border-t border-line pt-2">
          {materials.map((material) => (
            <MaterialRow key={material.id} editor={editor} model={model} material={material} />
          ))}
        </ul>
      )}
      <Button
        size="sm"
        className="mt-2"
        disabled={isFull(model)}
        onClick={() => editor.apply((base) => addMaterial(base, { name: "Material", color: "#b0b0b0" })?.model ?? base)}
      >
        <Icon name="plus" className="size-3.5" />
        Own material
      </Button>
    </Section>
  );
}

function MaterialRow({ editor, model, material }: { editor: PlanEditor; model: BuildingModel; material: Material }) {
  const { id, name } = material;
  const [draft, setDraft] = useState<string | null>(null);
  const dropped = useRef(false);
  const uses = usesOf(model, id);
  const save = () => {
    const text = dropped.current ? null : draft?.trim();
    dropped.current = false;
    setDraft(null);
    if (text && text !== name) editor.apply((base) => updateMaterial(base, id, { name: freeName(base, text, id) }));
  };
  return (
    <li className="flex items-center gap-1.5 py-1">
      <ColorInput
        label={`Colour of ${name}`}
        value={material.color}
        onChange={(color) => editor.apply((base) => updateMaterial(base, id, { color }))}
      />
      <input
        value={draft ?? name}
        aria-label={`Name of ${name}`}
        maxLength={50}
        autoComplete="off"
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.target.select()}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") {
            event.stopPropagation();
            dropped.current = true;
            event.currentTarget.blur();
          }
        }}
        className="h-8 w-full min-w-0 rounded-sm border border-edge bg-canvas px-2 text-sm"
      />
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Delete ${name}`}
        title={uses ? `Delete. Used in ${uses} place${uses === 1 ? "" : "s"}.` : "Delete"}
        onClick={() => editor.apply((base) => removeMaterial(base, id))}
      >
        <Icon name="trash" />
      </Button>
    </li>
  );
}

/** Shows every colour while the picker is open, but only the last one is a change of the plan. */
function ColorInput({ label, value, onChange }: { label: string; value: string; onChange: (color: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  useEffect(() => {
    const element = input.current;
    // React's onChange is the browser's "input" event. This one comes when the picker is closed.
    const commit = () => {
      if (!element) return;
      latest.current(element.value.toLowerCase());
      setDraft(null);
    };
    element?.addEventListener("change", commit);
    return () => element?.removeEventListener("change", commit);
  }, []);
  return (
    <input
      ref={input}
      type="color"
      aria-label={label}
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      className="size-8 shrink-0 cursor-pointer rounded-sm border border-edge bg-canvas p-1"
    />
  );
}
