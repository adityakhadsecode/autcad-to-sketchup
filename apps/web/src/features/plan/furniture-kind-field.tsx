"use client";

import { type FurnitureKind, furnitureKindSchema } from "@planform/shared";
import { SelectField } from "@/components/fields";
import { FURNITURE_NAMES } from "./names";

/** What a piece of furniture is. Undefined: several pieces that differ. */
export function FurnitureKindField({ value, onChange }: {
  value: FurnitureKind | undefined;
  onChange: (kind: FurnitureKind) => void;
}) {
  return (
    <SelectField
      label="Kind"
      value={value ?? "mixed"}
      onChange={(event) => {
        const kind = furnitureKindSchema.safeParse(event.target.value);
        if (kind.success) onChange(kind.data);
      }}
    >
      {!value && <option value="mixed">Different</option>}
      {furnitureKindSchema.options.map((kind) => (
        <option key={kind} value={kind}>
          {FURNITURE_NAMES[kind][0]}
        </option>
      ))}
    </SelectField>
  );
}
