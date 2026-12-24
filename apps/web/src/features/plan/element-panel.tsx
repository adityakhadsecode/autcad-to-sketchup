"use client";

import {
  type BuildingModel,
  type Column,
  type Opening,
  type OpeningKind,
  type Room,
  type Stair,
  type Unit,
  type Wall,
  openingKindSchema,
} from "@planform/shared";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/button";
import { ChoiceField, Field, LengthField, SelectField } from "@/components/fields";
import { Icon } from "@/components/icons";
import { ringArea } from "@/features/drawing/geometry";
import { Properties, Section } from "@/features/drawing/section";
import { formatArea, formatLength, formatNumber, plural } from "@/lib/format";
import {
  type ModelElement,
  type Side,
  approve,
  elementsOf,
  findWall,
  moveElement,
  offsetWalls,
  remove,
  setWallLength,
  updateColumn,
  updateOpenings,
  updateRoom,
  updateWalls,
} from "./edit";
import type { EditorState, PlanEditor } from "./editor";
import { lengthOf } from "./lines";
import { ELEMENT_NAMES, OPENING_NAMES } from "./names";
import { isUncertain } from "./review";

interface Props {
  editor: PlanEditor;
  state: EditorState;
  unit: Unit;
  onShow: () => void;
}

/** The value that all have in common, or undefined when they differ. */
function shared<T, V>(items: readonly T[], read: (item: T) => V): V | undefined {
  const [first, ...rest] = items.map(read);
  return rest.every((value) => value === first) ? first : undefined;
}

/** Properties of what is selected in the plan. Every change is applied at once. */
export function ElementPanel({ editor, state, unit, onShow }: Props) {
  const { model, selection } = state;
  const elements = elementsOf(model);
  const items = [...selection].flatMap((id) => elements.get(id) ?? []);
  const [first] = items;
  if (!first) return null;
  const kinds = new Set(items.map(({ kind }) => kind));
  const props = { editor, state, unit };

  return (
    <Section
      title={titleOf(items)}
      aside={
        <span className="flex">
          <Button variant="ghost" size="icon" aria-label="Zoom to selection" title="Zoom to selection" onClick={onShow}>
            <Icon name="fit" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Delete selection"
            title="Delete (Del)"
            onClick={() => editor.apply((base) => remove(base, selection))}
          >
            <Icon name="trash" />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Clear selection" title="Clear selection (Esc)" onClick={() => editor.select(null)}>
            <Icon name="close" />
          </Button>
        </span>
      }
    >
      {kinds.size > 1 ? (
        <p className="text-sm text-muted">Select elements of one kind to change them together.</p>
      ) : first.kind === "wall" ? (
        <WallFields {...props} walls={items.map(({ element }) => element as Wall)} />
      ) : first.kind === "opening" ? (
        <OpeningFields {...props} openings={items.map(({ element }) => element as Opening)} />
      ) : items.length > 1 ? null : first.kind === "column" ? (
        <ColumnFields {...props} column={first.element} />
      ) : first.kind === "stair" ? (
        <StairFields {...props} stair={first.element} />
      ) : (
        <RoomFields key={first.element.id} {...props} room={first.element} />
      )}
      <Origin editor={editor} items={items} />
    </Section>
  );
}

function titleOf(items: readonly ModelElement[]): string {
  const [first] = items;
  if (!first) return "";
  const count = items.length;
  if (items.some(({ kind }) => kind !== first.kind)) return plural(count, "element");
  if (first.kind === "opening") {
    return count === 1 ? OPENING_NAMES[first.element.kind] : plural(count, "opening");
  }
  const [one, many] = ELEMENT_NAMES[first.kind];
  return count === 1 ? one : `${formatNumber(count)} ${many}`;
}

/** Where a result comes from, and a way to say that it is right. */
function Origin({ editor, items }: { editor: PlanEditor; items: readonly ModelElement[] }) {
  const uncertain = items.filter(isUncertain);
  const [only] = items;
  const source = items.length === 1 && only ? only.element.source : null;
  if (!uncertain.length && !source) return null;
  return (
    <div className="mt-2 border-t border-line pt-2 text-sm">
      {source &&
        (source.method === "user" ? (
          <p className="text-muted">Checked or changed by you.</p>
        ) : (
          <>
            <p className="text-muted">
              Found in the drawing{source.method === "ai" && ", with layer names explained by the AI"} (
              {formatNumber(source.confidence * 100)}% sure)
            </p>
            {source.evidence.length > 0 && (
              <ul className="mt-1 list-disc pl-4 text-muted">
                {source.evidence.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            )}
          </>
        ))}
      {uncertain.length > 0 && (
        <Button
          size="sm"
          className="mt-2"
          onClick={() => editor.apply((model) => approve(model, new Set(uncertain.map(({ element }) => element.id))))}
        >
          <Icon name="check" /> {uncertain.length === 1 ? "This is right" : `These ${uncertain.length} are right`}
        </Button>
      )}
    </div>
  );
}

type FieldProps = Omit<Props, "onShow">;

function WallFields({ editor, state, unit, walls }: FieldProps & { walls: Wall[] }) {
  const { model, resolution } = state;
  const [moving, setMoving] = useState<Side>("end");
  const ids = new Set(walls.map(({ id }) => id));
  const [wall] = walls;
  const single = walls.length === 1 ? wall! : null;
  const thickness = shared(walls, (item) => item.thickness);
  const height = shared(walls, (item) => item.height);
  const classification = shared(walls, (item) => item.classification);
  const exposure = shared(walls, ({ id }) => resolution.walls.find((item) => item.wall_id === id)?.exposure ?? null);
  const alike = typeof thickness === "number" ? model.walls.filter((item) => item.thickness === thickness) : [];

  return (
    <>
      <SelectField
        label="Position"
        value={classification === undefined ? "mixed" : (classification ?? "plan")}
        onChange={(event) => {
          const value = event.target.value;
          if (value === "mixed") return;
          editor.apply((base) =>
            updateWalls(base, ids, {
              classification: value === "plan" ? null : (value as "external" | "internal"),
            }),
          );
        }}
      >
        {classification === undefined && <option value="mixed">Different</option>}
        <option value="plan">
          From the plan{exposure ? ` (${exposure})` : single ? " (unclear)" : ""}
        </option>
        <option value="external">External</option>
        <option value="internal">Internal</option>
      </SelectField>
      <LengthField
        label="Thickness"
        unit={unit}
        value={thickness ?? null}
        empty={thickness === undefined ? "Different" : "Not in the drawing"}
        onChange={(value) => {
          // Clearing the field of walls that differ leaves them as they are.
          if (value !== null || thickness !== undefined) {
            editor.apply((base) => updateWalls(base, ids, { thickness: value }));
          }
        }}
      />
      <LengthField
        label="Height"
        unit={unit}
        value={height ?? null}
        empty={
          height === undefined
            ? "Different"
            : model.heights.wall === null
              ? "Same as the storey"
              : `Storey (${formatNumber(model.heights.wall, 3)})`
        }
        onChange={(value) => {
          if (value !== null || height !== undefined) {
            editor.apply((base) => updateWalls(base, ids, { height: value }));
          }
        }}
      />
      {single && (
        <>
          <LengthField
            label="Length"
            unit={unit}
            value={lengthOf(single)}
            hint="Measured along the centre line."
            onChange={(value) => {
              if (value) editor.apply((base) => setWallLength(base, single.id, value, moving));
            }}
          />
          <ChoiceField
            label="Length moves"
            value={moving}
            options={[
              { value: "start", label: "End A" },
              { value: "end", label: "End B" },
            ]}
            onChange={setMoving}
          />
        </>
      )}
      {single && (
        <MoveFields
          editor={editor}
          unit={unit}
          hint="Left and right as seen from end A to end B. Walls that meet it follow."
          moves={[
            { label: "Left", move: (base, by) => offsetWalls(base, ids, by) },
            { label: "Right", move: (base, by) => offsetWalls(base, ids, -by) },
          ]}
        />
      )}
      {alike.length > walls.length && (
        <Button size="sm" className="mt-1.5" onClick={() => editor.selectAll(alike.map(({ id }) => id))}>
          Select all {alike.length} walls of this thickness
        </Button>
      )}
    </>
  );
}

interface Move {
  label: string;
  /** Gives back the same model when the element cannot go there. */
  move: (model: BuildingModel, by: number) => BuildingModel;
}

/** Moves an element by an exact distance, in the plan as well as in 3D. */
function MoveFields({ editor, unit, hint, moves }: {
  editor: PlanEditor;
  unit: Unit;
  hint: string;
  moves: readonly Move[];
}) {
  const [distance, setDistance] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const label = useId();
  return (
    <>
      <LengthField
        label="Move by"
        unit={unit}
        value={distance}
        empty="Distance"
        hint={hint}
        onChange={(value) => {
          setDistance(value);
          setProblem(null);
        }}
      />
      <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-3 py-1">
        <span id={label} className="text-sm text-muted">
          Direction
        </span>
        <span role="group" aria-labelledby={label} className="flex gap-1.5">
          {moves.map(({ label: name, move }) => (
            <Button
              key={name}
              size="sm"
              className="min-w-0 flex-1"
              onClick={() => {
                if (!distance) {
                  setProblem("Enter a distance first.");
                  return;
                }
                const before = editor.getState().model;
                editor.apply((base) => move(base, distance));
                setProblem(editor.getState().model === before ? "It cannot go that far." : null);
              }}
            >
              {name}
            </Button>
          ))}
        </span>
        {/* Below the buttons: a text above them would push them away from under the pointer. */}
        {problem && <p role="alert" className="col-start-2 mt-1 text-xs text-danger">{problem}</p>}
      </div>
    </>
  );
}

function OpeningFields({ editor, state, unit, openings }: FieldProps & { openings: Opening[] }) {
  const { model } = state;
  const ids = new Set(openings.map(({ id }) => id));
  const single = openings.length === 1 ? openings[0]! : null;
  const wall = single && findWall(model, single.wall_id);
  const kind = shared(openings, (item) => item.kind);
  const width = shared(openings, (item) => item.width);
  const height = shared(openings, (item) => item.height);
  const sill = shared(openings, (item) => item.sill);
  const change = (values: Parameters<typeof updateOpenings>[2]) =>
    editor.apply((base) => updateOpenings(base, ids, values));
  const { door, opening, window_head: head } = model.heights;
  const usual = {
    door: door === null ? null : `As set (${formatNumber(door, 3)})`,
    window: head === null ? null : `Up to ${formatNumber(head, 3)}`,
    opening: opening === null ? null : `As set (${formatNumber(opening, 3)})`,
  };

  return (
    <>
      <SelectField
        label="Kind"
        value={kind ?? "mixed"}
        onChange={(event) => {
          const parsed = openingKindSchema.safeParse(event.target.value);
          if (parsed.success) change({ kind: parsed.data });
        }}
      >
        {!kind && <option value="mixed">Different</option>}
        {(Object.entries(OPENING_NAMES) as [OpeningKind, string][]).map(([value, name]) => (
          <option key={value} value={value}>
            {name}
          </option>
        ))}
      </SelectField>
      <LengthField
        label="Width"
        unit={unit}
        value={width ?? null}
        empty={width === undefined ? "Different" : undefined}
        onChange={(value) => value && change({ width: value })}
      />
      {single && wall && (
        <LengthField
          label="From end A"
          unit={unit}
          allowZero
          value={Math.max(0, single.position - single.width / 2)}
          hint={`${formatLength(Math.max(0, lengthOf(wall) - single.position - single.width / 2), unit)} left to end B. Both along the centre line of the wall.`}
          onChange={(value) => value !== null && change({ position: value + single.width / 2 })}
        />
      )}
      <LengthField
        label={kind === "window" ? "Window height" : "Height"}
        unit={unit}
        value={height ?? null}
        empty={height === undefined ? "Different" : ((kind && usual[kind]) ?? "Not in the drawing")}
        onChange={(value) => {
          if (value !== null || height !== undefined) change({ height: value });
        }}
      />
      {kind === "window" && (
        <LengthField
          label="Sill height"
          unit={unit}
          allowZero
          value={sill ?? null}
          empty={
            sill === undefined
              ? "Different"
              : model.heights.window_sill === null
                ? "Not in the drawing"
                : `As set (${formatNumber(model.heights.window_sill, 3)})`
          }
          onChange={(value) => {
            if (value !== null || sill !== undefined) change({ sill: value });
          }}
        />
      )}
      {single?.kind === "door" && (
        <>
          <ChoiceField
            label="Hinges"
            value={single.swing?.hinge ?? null}
            options={[
              { value: "start", label: "At A" },
              { value: "end", label: "At B" },
              { value: "both", label: "Both" },
            ]}
            onChange={(hinge) => change({ swing: { side: single.swing?.side ?? "left", hinge } })}
          />
          <ChoiceField
            label="Opens to the"
            value={single.swing?.side ?? null}
            options={[
              { value: "left", label: "Left" },
              { value: "right", label: "Right" },
            ]}
            onChange={(side) => change({ swing: { hinge: single.swing?.hinge ?? "start", side } })}
          />
          <p className="mt-0.5 text-xs text-muted">Left and right as seen from end A of the wall to end B.</p>
        </>
      )}
      {wall && (
        <Button size="sm" className="mt-1.5" onClick={() => editor.select(wall.id)}>
          Select its wall
        </Button>
      )}
    </>
  );
}

function ColumnFields({ editor, state, unit, column }: FieldProps & { column: Column }) {
  const { shape } = column;
  const size = (axis: 0 | 1) => {
    if (shape.type === "circle") return shape.radius * 2;
    const values = shape.points.map((point) => point[axis]);
    return Math.max(...values) - Math.min(...values);
  };
  return (
    <>
      {shape.type === "circle" ? (
        <LengthField
          label="Diameter"
          unit={unit}
          value={shape.radius * 2}
          onChange={(value) =>
            value && editor.apply((base) => updateColumn(base, column.id, { shape: { ...shape, radius: value / 2 } }))
          }
        />
      ) : (
        <Properties
          entries={[
            ["Width", formatLength(size(0), unit)],
            ["Depth", formatLength(size(1), unit)],
          ]}
        />
      )}
      <LengthField
        label="Height"
        unit={unit}
        value={column.height}
        empty={state.model.heights.wall === null ? "Same as the storey" : `Storey (${formatNumber(state.model.heights.wall, 3)})`}
        onChange={(height) => editor.apply((base) => updateColumn(base, column.id, { height }))}
      />
      <MoveFields
        editor={editor}
        unit={unit}
        hint="Along the axes of the drawing. Y goes up in the plan."
        moves={[
          { label: "−X", move: (base, by) => moveElement(base, column.id, [-by, 0]) },
          { label: "+X", move: (base, by) => moveElement(base, column.id, [by, 0]) },
          { label: "−Y", move: (base, by) => moveElement(base, column.id, [0, -by]) },
          { label: "+Y", move: (base, by) => moveElement(base, column.id, [0, by]) },
        ]}
      />
    </>
  );
}

function StairFields({ unit, stair }: FieldProps & { stair: Stair }) {
  return (
    <>
      <Properties
        entries={[
          ["Area", formatArea(ringArea(stair.outline), unit)],
          ["Step lines", stair.step_lines],
        ]}
      />
      <p className="mt-1.5 text-sm text-muted">Only the place of the stair is recorded. Steps are not modelled yet.</p>
    </>
  );
}

function RoomFields({ editor, state, unit, room }: FieldProps & { room: Room }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const dropped = useRef(false);
  const space = state.resolution.rooms.find((item) => item.room_id === room.id);
  const save = () => {
    const name = dropped.current ? null : draft?.trim();
    dropped.current = false;
    setDraft(null);
    if (name && name !== room.name) editor.apply((base) => updateRoom(base, room.id, { name }));
  };
  return (
    <>
      <Field label="Name" htmlFor={id}>
        <input
          id={id}
          value={draft ?? room.name}
          maxLength={120}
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
          data-room-name
        />
      </Field>
      <Properties
        entries={[["Floor area", space ? formatArea(space.area, unit, 2) : "Not enclosed by walls"]]}
      />
    </>
  );
}
