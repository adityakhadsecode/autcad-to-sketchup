"use client";

import type { Entity, Point, Unit } from "@planform/shared";
import { Button } from "@/components/button";
import { Icon } from "@/components/icons";
import { formatArea, formatCoordinate, formatLength, formatNumber } from "@/lib/format";
import { entityArea, entityLength } from "./geometry";
import type { Scene } from "./scene";
import { Properties, Section } from "./section";

interface Props {
  entity: Entity;
  scene: Scene;
  unit: Unit | null;
  onSelect: (id: string | null) => void;
  onShow: () => void;
}

const TITLES: Record<Entity["type"], string> = {
  line: "Line",
  polyline: "Polyline",
  arc: "Arc",
  circle: "Circle",
  ellipse: "Ellipse",
  spline: "Spline",
  text: "Text",
  hatch: "Hatch",
  solid: "Filled shape",
  point: "Point",
  insert: "Block",
  dimension: "Dimension",
};

export function SelectionPanel({ entity, scene, unit, onSelect, onShow }: Props) {
  const parent = entity.parent ? scene.get(entity.parent) : undefined;
  const length = entityLength(entity);
  const area = entityArea(entity);
  return (
    <Section
      title={TITLES[entity.type]}
      aside={
        <span className="flex">
          <Button variant="ghost" size="icon" aria-label="Zoom to selection" title="Zoom to selection" onClick={onShow}>
            <Icon name="fit" />
          </Button>
          <Button variant="ghost" size="icon" aria-label="Clear selection" title="Clear selection (Esc)" onClick={() => onSelect(null)}>
            <Icon name="close" />
          </Button>
        </span>
      }
    >
      <Properties
        entries={[
          ["Layer", entity.layer],
          ...details(entity, unit),
          ["Length", length !== null && formatLength(length, unit)],
          ["Area", area !== null && formatArea(area, unit)],
          ["Handle", entity.handle && <span className="font-mono text-xs">{entity.handle}</span>],
        ].map(([label, value]) => [label as string, value === false ? null : value])}
      />
      {entity.duplicate_of && (
        <Reference label="Same geometry as an earlier object." action="Select it" onClick={() => onSelect(entity.duplicate_of)} />
      )}
      {parent && (
        <Reference
          label={
            parent.type === "insert"
              ? `Part of block “${parent.block}”.`
              : parent.type === "dimension"
                ? "Part of a dimension."
                : "Part of another object."
          }
          action={parent.type === "insert" ? "Select block" : "Select it"}
          onClick={() => onSelect(parent.id)}
        />
      )}
    </Section>
  );
}

function Reference({ label, action, onClick }: { label: string; action: string; onClick: () => void }) {
  return (
    <p className="mt-2 text-sm">
      <span className="text-muted">{label}</span>{" "}
      <button type="button" className="text-accent hover:underline" onClick={onClick}>
        {action}
      </button>
    </p>
  );
}

function details(entity: Entity, unit: Unit | null): [string, React.ReactNode][] {
  const at = ([x, y]: Point) => `${formatCoordinate(x, unit)}, ${formatCoordinate(y, unit)}`;
  const degrees = (value: number) => `${formatNumber(value, 2)}°`;
  switch (entity.type) {
    case "line":
      return [
        ["Start", at(entity.start)],
        ["End", at(entity.end)],
      ];
    case "polyline":
      return [
        ["Vertices", formatNumber(entity.coordinates.length)],
        ["Outline", { flag: "Closed", coincident: "Closed (ends meet)", open: "Open" }[entity.closure]],
        ["Width", entity.width && formatLength(entity.width, unit)],
      ];
    case "arc":
      return [
        ["Centre", at(entity.center)],
        ["Radius", formatLength(entity.radius, unit)],
        ["Angles", `${degrees(entity.start_angle)} to ${degrees(entity.end_angle)}`],
      ];
    case "circle":
      return [
        ["Centre", at(entity.center)],
        ["Radius", formatLength(entity.radius, unit)],
      ];
    case "ellipse": {
      const radius = Math.hypot(...entity.major_axis);
      return [
        ["Centre", at(entity.center)],
        ["Radii", `${formatLength(radius, unit)}, ${formatLength(radius * entity.ratio, unit)}`],
      ];
    }
    case "spline":
      return [
        ["Outline", entity.closed ? "Closed" : "Open"],
        ["Degree", entity.degree],
      ];
    case "text":
      return [
        ["Text", <span key="text" className="whitespace-pre-wrap">{entity.text}</span>],
        ["Height", formatLength(entity.height, unit)],
        ["Position", at(entity.position)],
      ];
    case "hatch":
      return [
        ["Pattern", entity.solid ? "Solid" : entity.pattern],
        ["Boundaries", formatNumber(entity.loops.length)],
      ];
    case "solid":
      return [["Corners", entity.coordinates.length]];
    case "point":
      return [["Position", at(entity.position)]];
    case "insert":
      return [
        ["Block", entity.block],
        ["Position", at(entity.position)],
        ["Rotation", degrees(entity.rotation)],
        ["Scale", `${formatNumber(entity.scale[0], 4)}, ${formatNumber(entity.scale[1], 4)}`],
        ["Contents", formatNumber(entity.child_count)],
        ...Object.entries(entity.attributes),
      ];
    case "dimension":
      return [
        ["Kind", <span key="kind" className="capitalize">{entity.kind}</span>],
        [
          "Measured",
          entity.measurement !== null &&
            (entity.kind === "angular" ? degrees(entity.measurement) : formatLength(entity.measurement, unit)),
        ],
        ["Typed text", entity.text_override],
      ];
  }
}
