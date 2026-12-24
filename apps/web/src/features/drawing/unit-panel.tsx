"use client";

import { type Project, type Unit, type Units, unitSchema } from "@planform/shared";
import { useState } from "react";
import { Button } from "@/components/button";
import { Icon } from "@/components/icons";
import { ReplaceDialog } from "@/features/plan/replace-dialog";
import { UNIT_NAMES, formatNumber } from "@/lib/format";
import { useConfirmUnit } from "@/lib/queries";
import { Section } from "./section";

/** Unit of the drawing. When the file leaves it open, the user decides; it is never assumed. */
export function UnitPanel({ project, units, edited }: {
  project: Project;
  units: Units;
  /** The plan was changed by hand. Another unit means that it is made again. */
  edited: boolean;
}) {
  const confirm = useConfirmUnit(project.id);
  const confirmed = project.drawing?.confirmed_unit ?? null;
  const open = units.needs_confirmation && !confirmed;
  const [editing, setEditing] = useState(false);
  const [choice, setChoice] = useState<Unit | null>(null);
  const [asking, setAsking] = useState(false);
  const current = confirmed ?? units.value;

  if (!open && !editing) {
    return (
      <Section
        title="Unit"
        aside={
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              confirm.reset();
              setChoice(current);
              setEditing(true);
            }}
          >
            Change
          </Button>
        }
      >
        <p className="text-sm">
          1 drawing unit is 1 {current}.{" "}
          <span className="text-muted">{confirmed ? "Confirmed by you." : "Set in the file."}</span>
        </p>
      </Section>
    );
  }

  const candidates = new Map(units.candidates.map((candidate) => [candidate.unit, candidate]));
  // Without evidence from the file nothing is preselected.
  const selected = choice ?? (units.source === "unknown" ? null : units.value);
  const save = () => {
    if (!selected) return;
    confirm.mutate(selected, {
      onSuccess: () => setEditing(false),
      onSettled: () => setAsking(false),
    });
  };
  return (
    <Section title={open ? "Confirm the unit" : "Change the unit"}>
      {open && (
        <p className="mb-2 flex gap-2 text-sm">
          <Icon name="warning" className="mt-0.5 size-4 text-warn" />
          <span>{units.reason}</span>
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (edited && selected !== current) setAsking(true);
          else save();
        }}
      >
        <fieldset disabled={confirm.isPending}>
          <legend className="mb-1 text-sm text-muted">Overall size of the drawing in each unit</legend>
          {unitSchema.options
            .filter((unit) => candidates.has(unit))
            .map((unit) => {
              const { width_m, height_m, plausible } = candidates.get(unit)!;
              return (
                <label
                  key={unit}
                  className={`flex cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1 text-sm hover:bg-raised ${
                    plausible ? "" : "text-faint"
                  }`}
                >
                  <input
                    type="radio"
                    name="unit"
                    value={unit}
                    checked={selected === unit}
                    onChange={() => setChoice(unit)}
                    className="accent-action"
                  />
                  <span className="w-20 capitalize">{UNIT_NAMES[unit]}</span>
                  <span className="ml-auto tabular-nums">
                    {formatSize(width_m)} × {formatSize(height_m)} m
                  </span>
                </label>
              );
            })}
        </fieldset>
        {confirm.error && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {confirm.error.message}
          </p>
        )}
        <div className="mt-2.5 flex gap-2">
          <Button type="submit" size="sm" variant="primary" disabled={!selected || confirm.isPending}>
            {selected ? `Use ${UNIT_NAMES[selected]}` : "Choose a unit"}
          </Button>
          {editing && (
            <Button size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          )}
        </div>
      </form>
      {asking && (
        <ReplaceDialog busy={confirm.isPending} onConfirm={save} onClose={() => setAsking(false)}>
          In another unit, walls are searched for at a different size.
        </ReplaceDialog>
      )}
    </Section>
  );
}

const formatSize = (metres: number) => formatNumber(metres, metres < 1 ? 3 : metres < 100 ? 1 : 0);
