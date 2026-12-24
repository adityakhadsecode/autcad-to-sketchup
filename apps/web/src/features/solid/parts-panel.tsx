"use client";

import type { BuildingModel, SolidKind } from "@planform/shared";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/button";
import { Icon } from "@/components/icons";
import { Section } from "@/features/drawing/section";
import { findWall } from "@/features/plan/edit";
import { lengthOf } from "@/features/plan/lines";
import { OPENING_NAMES } from "@/features/plan/names";
import { formatNumber, lengthInput } from "@/lib/format";
import { KIND_NAMES } from "./names";
import type { Part } from "./read";

interface Props {
  parts: readonly Part[];
  model: BuildingModel;
  /** Keys of parts that are not shown. */
  hidden: ReadonlySet<string>;
  onHidden: (hidden: ReadonlySet<string>) => void;
  selection: ReadonlySet<string>;
  onSelect: (key: string, extend: boolean) => void;
}

/** All objects of the 3D model by kind: what is shown, and another way to select them. */
export function PartsPanel({ parts, model, hidden, onHidden, selection, onSelect }: Props) {
  const kinds = (Object.keys(KIND_NAMES) as SolidKind[])
    .map((kind) => ({ kind, members: parts.filter((part) => part.kind === kind) }))
    .filter(({ members }) => members.length > 0);
  const isHidden = ({ key }: Part) => hidden.has(key);
  const change = (members: readonly Part[], show: boolean) => {
    const next = new Set(hidden);
    for (const { key } of members) {
      if (show) next.delete(key);
      else next.add(key);
    }
    onHidden(next);
  };
  const chosen = parts.filter(({ key }) => selection.has(key));

  return (
    <Section title="Elements" aside={<span className="text-sm text-muted">{formatNumber(parts.length)}</span>}>
      <div className="mb-2 flex gap-1.5">
        <Button size="sm" disabled={!parts.some(isHidden)} onClick={() => onHidden(new Set())}>
          Show all
        </Button>
        <Button size="sm" disabled={!chosen.length || chosen.every(isHidden)} onClick={() => change(chosen, false)}>
          Hide selected
        </Button>
      </div>
      <ul className="-mx-1.5">
        {kinds.map(({ kind, members }) => (
          <Kind
            key={kind}
            name={KIND_NAMES[kind]}
            colors={[...new Set(members.map(({ color }) => color))]}
            members={members}
            shown={members.filter((part) => !isHidden(part)).length}
            hasSelection={members.some(
              ({ key, openings }) => selection.has(key) || openings.some((opening) => selection.has(opening.key)),
            )}
            onShow={(show) => change(members, show)}
            onOnly={() =>
              onHidden(new Set(parts.filter((part) => part.kind !== kind).map(({ key }) => key)))
            }
          >
            {members.map((part) => (
              <Row
                key={part.key}
                part={part}
                model={model}
                hidden={isHidden(part)}
                selection={selection}
                onShow={(show) => change([part], show)}
                onSelect={onSelect}
              />
            ))}
          </Kind>
        ))}
      </ul>
    </Section>
  );
}

/** Shows the first two colours side by side, as there is no room for more. */
const swatch = ([first, second]: readonly string[]) =>
  second ? `linear-gradient(135deg, ${first} 50%, ${second} 50%)` : first;

function Kind({ name, colors, members, shown, hasSelection, onShow, onOnly, children }: {
  name: string;
  /** More than one if not all have the same material. */
  colors: readonly string[];
  members: readonly Part[];
  shown: number;
  hasSelection: boolean;
  onShow: (show: boolean) => void;
  onOnly: () => void;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const all = shown === members.length;
  return (
    <li>
      <div className="group relative flex items-center gap-2 rounded-sm px-1.5 py-1 focus-within:bg-raised hover:bg-raised">
        <button
          type="button"
          aria-expanded={open}
          aria-label={`List ${name.toLowerCase()}`}
          onClick={() => setOpen(!open)}
          className="-m-1 rounded-xs p-1 text-muted hover:text-ink"
        >
          <Icon name="right" className={`size-3.5 ${open ? "rotate-90" : ""}`} />
        </button>
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={all}
            ref={(input) => {
              if (input) input.indeterminate = shown > 0 && !all;
            }}
            onChange={() => onShow(!all)}
            className="size-3.5 shrink-0 accent-action"
          />
          <span aria-hidden="true" className="size-3.5 shrink-0 rounded-xs border border-edge" style={{ background: swatch(colors) }} />
          <span className={`min-w-0 flex-1 text-sm leading-5.5 ${shown ? "" : "text-faint"} ${hasSelection ? "text-accent" : ""}`}>
            {name}
          </span>
          <span className="text-xs leading-5.5 text-muted tabular-nums group-focus-within:invisible group-hover:invisible">
            {formatNumber(members.length)}
          </span>
        </label>
        <button
          type="button"
          aria-label={`Show only ${name.toLowerCase()}`}
          className="absolute top-1 right-1.5 rounded-xs px-1 text-xs leading-5.5 text-accent opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:underline"
          onClick={onOnly}
        >
          Only
        </button>
      </div>
      {open && <ul className="mb-1 ml-3.5 border-l border-line pl-2">{children}</ul>}
    </li>
  );
}

function Row({ part, model, hidden, selection, onShow, onSelect }: {
  part: Part;
  model: BuildingModel;
  hidden: boolean;
  selection: ReadonlySet<string>;
  onShow: (show: boolean) => void;
  onSelect: Props["onSelect"];
}) {
  const wall = findWall(model, part.key);
  return (
    <li>
      <div className="flex items-center gap-2">
        <input
          type="checkbox"
          aria-label={`Show ${part.name}`}
          checked={!hidden}
          onChange={() => onShow(hidden)}
          className="size-3.5 shrink-0 accent-action"
        />
        <Name selected={selection.has(part.key)} dim={hidden} onSelect={(extend) => onSelect(part.key, extend)}>
          <span className="min-w-0 flex-1 truncate">{part.name}</span>
          {wall && (
            <span className="text-xs text-muted tabular-nums" title="Length along the centre line">
              {lengthInput(lengthOf(wall), model.unit)} {model.unit}
            </span>
          )}
        </Name>
      </div>
      {part.openings.map((opening) => (
        <div key={opening.key} className="flex pl-5.5">
          <Name
            selected={selection.has(opening.key)}
            dim={hidden}
            onSelect={(extend) => onSelect(opening.key, extend)}
            label={`${OPENING_NAMES[opening.kind]} in ${part.name}`}
          >
            {OPENING_NAMES[opening.kind]}
          </Name>
        </div>
      ))}
    </li>
  );
}

function Name({ selected, dim, label, onSelect, children }: {
  selected: boolean;
  dim: boolean;
  label?: string;
  onSelect: (extend: boolean) => void;
  children: React.ReactNode;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected) button.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  return (
    <button
      ref={button}
      type="button"
      aria-label={label}
      aria-pressed={selected}
      onClick={(event) => onSelect(event.shiftKey || event.ctrlKey || event.metaKey)}
      className={`flex min-w-0 flex-1 items-center gap-2 rounded-sm px-1.5 py-0.5 text-left text-sm focus-visible:-outline-offset-2 ${
        selected ? "bg-action text-white [&_*]:text-white" : dim ? "text-faint hover:bg-raised" : "hover:bg-raised"
      }`}
    >
      {children}
    </button>
  );
}
