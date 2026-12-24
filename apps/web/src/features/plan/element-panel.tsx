"use client";

import {
  type BuildingModel,
  type Column,
  type FinishKind,
  type Furniture,
  type Opening,
  type OpeningKind,
  type Room,
  type Stair,
  type Unit,
  type Wall,
  arcOf,
  openingKindSchema,
} from "@planform/shared";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/button";
import { ChoiceField, CountField, Field, LengthField, SelectField } from "@/components/fields";
import { Icon } from "@/components/icons";
import { Properties, Section } from "@/features/drawing/section";
import { formatArea, formatLength, formatNumber, plural } from "@/lib/format";
import {
  type ModelElement,
  type Side,
  approve,
  assignMaterial,
  bendWall,
  elementsOf,
  findWall,
  moveElement,
  offsetWalls,
  remove,
  resizeFurniture,
  resizeStair,
  setRoofSide,
  setStairForm,
  setSteps,
  setWallLength,
  turnFurniture,
  turnStair,
  updateColumn,
  updateFurniture,
  updateOpenings,
  updateRoof,
  updateRoom,
  updateStair,
  updateWalls,
} from "./edit";
import type { EditorState, PlanEditor } from "./editor";
import { alike, canResize, frontEdge, frontsOf, hasFront, sizeOf } from "./furniture";
import { FurnitureKindField } from "./furniture-kind-field";
import { chordOf, lengthOf } from "./lines";
import { findMaterial, wallKind } from "./materials";
import { MaterialSelect } from "./materials-panel";
import { ELEMENT_NAMES, FURNITURE_NAMES, OPENING_NAMES } from "./names";
import { isUncertain } from "./review";
import { facing, hasSides, isLow, sideAbove } from "./roof";
import { type Edge, STAIR_FORMS, type StairForm, endsOf, sizesOf, stepSize } from "./stairs";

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
      ) : first.kind === "furniture" ? (
        <FurnitureFields {...props} pieces={items.map(({ element }) => element as Furniture)} />
      ) : items.length > 1 ? null : first.kind === "column" ? (
        <ColumnFields {...props} column={first.element} />
      ) : first.kind === "stair" ? (
        <StairFields {...props} stair={first.element} />
      ) : (
        <RoomFields key={first.element.id} {...props} room={first.element} />
      )}
      <MaterialField editor={editor} state={state} items={items} />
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
  if (first.kind === "furniture" && count === 1 && first.element.kind !== "other") {
    return FURNITURE_NAMES[first.element.kind][0];
  }
  const [one, many] = ELEMENT_NAMES[first.kind];
  return count === 1 ? one : `${formatNumber(count)} ${many}`;
}

/** What the selected walls, columns, stairs or furniture are made of. */
function MaterialField({ editor, state, items }: { editor: PlanEditor; state: EditorState; items: readonly ModelElement[] }) {
  const { model, resolution } = state;
  const kinds = new Set<FinishKind>();
  const own: (string | null)[] = [];
  for (const { kind, element } of items) {
    if (kind === "wall") kinds.add(wallKind(element, resolution));
    else if (kind === "column" || kind === "stair" || kind === "furniture") kinds.add(kind);
    else return null;
    own.push(element.material);
  }
  const [kind] = kinds;
  const usual = kinds.size === 1 && kind ? findMaterial(model, model.finishes[kind]) : null;
  const ids = new Set(items.map(({ element }) => element.id));
  return (
    <div className="mt-2 border-t border-line pt-2">
      <MaterialSelect
        editor={editor}
        model={model}
        label="Material"
        value={shared(own, (id) => id)}
        none={usual ? `As set (${usual.name})` : kinds.size > 1 ? "As set for its kind" : "None"}
        assign={(base, id) => assignMaterial(base, ids, id)}
      />
    </div>
  );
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
      <RoofFields editor={editor} state={state} walls={walls} />
      {single && (
        <>
          <LengthField
            label="Length"
            unit={unit}
            value={lengthOf(single)}
            max={arcOf(single) ? arcOf(single)!.radius * Math.PI : undefined}
            because="half a circle"
            hint={arcOf(single) ? "Measured along the curve, in the middle of the wall." : "Measured along the centre line."}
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
          <CurveFields editor={editor} unit={unit} wall={single} />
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

/** Bends a wall between its ends, which stay where they are. */
function CurveFields({ editor, unit, wall }: { editor: PlanEditor; unit: Unit; wall: Wall }) {
  const arc = arcOf(wall);
  const half = lengthOf(chordOf(wall)) / 2;
  const bend = (bulge: number) => editor.apply((base) => bendWall(base, wall.id, bulge));
  // Counter-clockwise from A to B means that the middle is on the right.
  const side = wall.bulge > 0 ? -1 : 1;
  return (
    <>
      <LengthField
        label="Curve"
        unit={unit}
        value={arc ? Math.abs(wall.bulge) * half : null}
        empty="Straight"
        allowZero
        max={half}
        because="half a circle"
        hint="How far its middle is from the straight line between A and B."
        onChange={(rise) => bend(-side * ((rise ?? 0) / half))}
      />
      {arc && (
        <>
          <LengthField
            label="Radius"
            unit={unit}
            value={arc.radius}
            min={half}
            because="half a circle"
            onChange={(radius) => {
              if (radius) bend(-side * Math.tan(Math.asin(Math.min(1, half / radius)) / 2));
            }}
          />
          <ChoiceField
            label="Curves to the"
            value={side > 0 ? "left" : "right"}
            options={[
              { value: "left", label: "Left" },
              { value: "right", label: "Right" },
            ]}
            onChange={(value) => {
              if ((value === "left") !== side > 0) bend(-wall.bulge);
            }}
          />
        </>
      )}
    </>
  );
}

/** What the roof does above outer walls. */
function RoofFields({ editor, state, walls }: { editor: PlanEditor; state: EditorState; walls: Wall[] }) {
  const { model, resolution } = state;
  const { roof } = model;
  const sides = walls.flatMap(({ id }) => sideAbove(resolution, id) ?? []);
  const [side] = sides;
  if (!side || sides.length < walls.length) return null;
  if (roof?.form === "shed") {
    if (sides.some((item) => item !== side)) return null;
    return isLow(roof, side) ? (
      <Properties entries={[["Roof above", "Low side"]]} />
    ) : (
      <Button size="sm" className="my-1" onClick={() => editor.apply((base) => updateRoof(base, { direction: facing(side) }))}>
        Make this the low side of the roof
      </Button>
    );
  }
  if (!hasSides(roof)) return null;
  // Walls in one line are under the same slope.
  const ids = new Set(sides.flatMap(({ wall_ids }) => wall_ids));
  const chosen = shared(walls, ({ roof_side }) => roof_side);
  const gable = shared(sides, (item) => item.gable);
  const possible = sides.every(({ can_be_gable }) => can_be_gable);
  return (
    <SelectField
      label="Roof above"
      value={chosen === undefined ? "mixed" : (chosen ?? "form")}
      hint={possible ? undefined : "A gable needs a corner that points outwards at both ends."}
      onChange={(event) => {
        const { value } = event.target;
        if (value === "mixed") return;
        editor.apply((base) => setRoofSide(base, ids, value === "slope" || value === "gable" ? value : null));
      }}
    >
      {chosen === undefined && <option value="mixed">Different</option>}
      <option value="form">
        As the form{chosen === null && gable !== undefined ? ` (${gable ? "gable" : "slope"})` : ""}
      </option>
      <option value="slope">Slope</option>
      <option value="gable" disabled={!possible && chosen !== "gable"}>
        Gable
      </option>
    </SelectField>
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
        moves={axisMoves(column.id)}
      />
    </>
  );
}

/** What the plan can hold for one flight. */
const MAX_STEPS = 200;
const FORM_NAMES: Record<StairForm, string> = { straight: "Straight", corner: "L", turn: "U" };
const EDGE_NAMES: Record<Edge, string> = { left: "Left", right: "Right", top: "Top", bottom: "Bottom" };

function StairFields({ editor, state, unit, stair }: FieldProps & { stair: Stair }) {
  const { model } = state;
  const { flights, up } = stair;
  const shape = sizesOf(stair);
  const ends = endsOf(stair);
  const sides = [
    { value: "first" as const, label: ends ? EDGE_NAMES[ends[0]] : "" },
    { value: "last" as const, label: ends ? EDGE_NAMES[ends[1]] : "" },
  ];
  // The buttons stay in their places when the stair turns.
  if (ends && ["right", "top"].includes(ends[0])) sides.reverse();
  const { rise, going } = stepSize(model, stair);
  const counted = flights.length > 0 && flights.every(({ risers }) => risers !== null);
  const usual = model.heights.stair;
  const climb = stair.height ?? usual;
  // Fields are listed from the bottom to the top.
  const order = [...flights.keys()];
  if (up === "backward") order.reverse();
  const resize = (size: Parameters<typeof resizeStair>[2]) => editor.apply((base) => resizeStair(base, stair.id, size));
  return (
    <>
      <ChoiceField
        label="Form"
        value={shape?.form ?? null}
        options={STAIR_FORMS.map((value) => ({ value, label: FORM_NAMES[value] }))}
        onChange={(form) => form !== shape?.form && editor.apply((base) => setStairForm(base, stair.id, form))}
      />
      {shape && (
        <Button size="sm" className="my-1" onClick={() => editor.apply((base) => turnStair(base, stair.id))}>
          Turn by 90°
        </Button>
      )}
      {!shape && flights.length > 0 && (
        <p className="mb-1 text-xs text-muted">
          {plural(flights.length, "flight")}, as in the drawing. Choosing a form replaces them.
        </p>
      )}
      {ends && (
        <>
          <ChoiceField
            label="Goes up from"
            value={up && (up === "forward" ? "first" : "last")}
            options={sides}
            onChange={(end) =>
              editor.apply((base) => updateStair(base, stair.id, { up: end === "first" ? "forward" : "backward" }))
            }
          />
          <p className="text-xs text-muted">
            {up ? "As seen in the plan, where the arrow points up." : "Not known yet. Look for UP or an arrow in the drawing."}
          </p>
        </>
      )}
      {order.map((index, place) => (
        <CountField
          key={index}
          label={stepsLabel(place, order.length, up !== null)}
          value={flights[index]!.risers}
          min={2}
          max={MAX_STEPS}
          empty="Not counted"
          hint={place === 0 ? "Lines across the flight, with the first and the last one." : undefined}
          onChange={(risers) => editor.apply((base) => setSteps(base, stair.id, index, risers))}
        />
      ))}
      <LengthField
        label="Climbs"
        unit={unit}
        value={stair.height}
        empty={usual === null ? "Not in the drawing" : `As set (${formatNumber(usual, 3)})`}
        hint={climb === null ? "Set it for all stairs under Heights, or here for this one." : undefined}
        onChange={(height) => editor.apply((base) => updateStair(base, stair.id, { height }))}
      />
      <Properties
        entries={[
          ["Step height", rise === null ? "Not known yet" : formatLength(rise, unit)],
          ["Step depth", going !== null ? formatLength(going, unit) : counted ? "Differs" : "Not known yet"],
        ]}
      />
      {shape && (
        <div className="mt-2 border-t border-line pt-2">
          {shape.form === "straight" && (
            <LengthField label="Length" unit={unit} value={shape.size.length} onChange={(length) => length && resize({ length })} />
          )}
          <LengthField
            label={shape.form === "straight" ? "Width" : "Flight width"}
            unit={unit}
            value={shape.size.width}
            max={shape.most.width}
            onChange={(width) => width && resize({ width })}
          />
          {shape.form === "turn" && (
            <LengthField
              label="Landing depth"
              unit={unit}
              value={shape.size.landing}
              max={shape.most.landing}
              onChange={(landing) => landing && resize({ landing })}
            />
          )}
        </div>
      )}
      <MoveFields
        editor={editor}
        unit={unit}
        hint="Along the axes of the drawing. Y goes up in the plan."
        moves={axisMoves(stair.id)}
      />
    </>
  );
}

function stepsLabel(place: number, count: number, sorted: boolean): string {
  if (count === 1) return "Steps";
  if (sorted && count === 2) return place ? "Steps, upper" : "Steps, lower";
  return `Steps, flight ${place + 1}`;
}

function FurnitureFields({ editor, state, unit, pieces }: FieldProps & { pieces: Furniture[] }) {
  const { model } = state;
  const ids = new Set(pieces.map(({ id }) => id));
  const single = pieces.length === 1 ? pieces[0]! : null;
  const kind = shared(pieces, (piece) => piece.kind);
  const height = shared(pieces, (piece) => piece.height);
  const usual = kind ? model.heights.furniture[kind] : null;
  const same = single ? alike(model, single) : [];
  return (
    <>
      <FurnitureKindField value={kind} onChange={(value) => editor.apply((base) => updateFurniture(base, ids, { kind: value }))} />
      <LengthField
        label="Height"
        unit={unit}
        value={height ?? null}
        empty={
          height === undefined
            ? "Different"
            : !kind
              ? "As set for its kind"
              : usual === null
                ? "Not in the drawing"
                : `As set (${formatNumber(usual, 3)})`
        }
        hint={
          height === null && kind && usual === null
            ? "Set it for the whole kind under Heights, or here. It is left out of the 3D model without one."
            : undefined
        }
        onChange={(value) => {
          if (value !== null || height !== undefined) {
            editor.apply((base) => updateFurniture(base, ids, { height: value }));
          }
        }}
      />
      {single && <PieceFields editor={editor} unit={unit} piece={single} />}
      {same.length > 1 && (
        <Button size="sm" className="mt-1.5" onClick={() => editor.selectAll(same.map(({ id }) => id))}>
          Select all {same.length} of this kind and size
        </Button>
      )}
    </>
  );
}

/** Size, front and place of one piece. */
function PieceFields({ editor, unit, piece }: { editor: PlanEditor; unit: Unit; piece: Furniture }) {
  const { id, kind, shape } = piece;
  const { width, depth } = sizeOf(piece);
  const fronts = frontsOf(piece);
  const resize = (size: Parameters<typeof resizeFurniture>[2]) => editor.apply((base) => resizeFurniture(base, id, size));
  return (
    <>
      {hasFront(kind) && (
        <>
          <ChoiceField
            label="Front"
            value={frontEdge(piece)}
            options={(["left", "right", "top", "bottom"] as const).map((value) => ({ value, label: EDGE_NAMES[value] }))}
            onChange={(edge) => {
              const front = fronts.find((side) => side.edge === edge)!.direction;
              editor.apply((base) => updateFurniture(base, new Set([id]), { front }));
            }}
          />
          <p className="text-xs text-muted">
            {piece.front === null
              ? "Not known yet. Until it is, this becomes a plain block in 3D."
              : "The side it is used from, as seen in the plan."}
          </p>
        </>
      )}
      {shape.type === "circle" ? (
        <LengthField label="Diameter" unit={unit} value={width} onChange={(value) => value && resize({ width: value })} />
      ) : canResize(piece) ? (
        <>
          <LengthField label="Width" unit={unit} value={width} onChange={(value) => value && resize({ width: value })} />
          <LengthField label="Depth" unit={unit} value={depth} onChange={(value) => value && resize({ depth: value })} />
        </>
      ) : (
        <Properties
          entries={[
            ["Width", formatLength(width, unit)],
            ["Depth", formatLength(depth, unit)],
          ]}
        />
      )}
      {shape.type === "polygon" && (
        <Button size="sm" className="my-1" onClick={() => editor.apply((base) => turnFurniture(base, id))}>
          Turn by 90°
        </Button>
      )}
      <MoveFields
        editor={editor}
        unit={unit}
        hint="Along the axes of the drawing. Y goes up in the plan."
        moves={axisMoves(id)}
      />
    </>
  );
}

/** Buttons that move an element along the axes of the drawing. */
const axisMoves = (id: string) => [
  { label: "−X", move: (base: BuildingModel, by: number) => moveElement(base, id, [-by, 0]) },
  { label: "+X", move: (base: BuildingModel, by: number) => moveElement(base, id, [by, 0]) },
  { label: "−Y", move: (base: BuildingModel, by: number) => moveElement(base, id, [0, -by]) },
  { label: "+Y", move: (base: BuildingModel, by: number) => moveElement(base, id, [0, by]) },
];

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
