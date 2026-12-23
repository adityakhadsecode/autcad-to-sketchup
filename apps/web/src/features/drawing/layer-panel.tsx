"use client";

import type { Layer } from "@planform/shared";
import { useState } from "react";
import { Button } from "@/components/button";
import { formatNumber } from "@/lib/format";
import { Section } from "./section";

interface Props {
  layers: readonly Layer[];
  hidden: ReadonlySet<string>;
  onChange: (hidden: ReadonlySet<string>) => void;
}

const FILTER_FROM = 12;

export function LayerPanel({ layers, hidden, onChange }: Props) {
  const [filter, setFilter] = useState("");
  // Layers without content are listed last: they only matter as information about the file.
  const sorted = [...layers].sort(
    (a, b) =>
      Number(a.entity_count === 0) - Number(b.entity_count === 0) ||
      a.name.localeCompare(b.name, "en", { numeric: true }),
  );
  const shown = sorted.filter(({ name }) => name.toLowerCase().includes(filter.trim().toLowerCase()));
  const names = layers.map(({ name }) => name);

  const toggle = (name: string) => {
    const next = new Set(hidden);
    if (!next.delete(name)) next.add(name);
    onChange(next);
  };

  return (
    <Section title="Layers" aside={<span className="text-sm text-muted">{layers.length}</span>}>
      <div className="mb-2 flex gap-1.5">
        <Button size="sm" disabled={hidden.size === 0} onClick={() => onChange(new Set())}>
          Show all
        </Button>
        <Button size="sm" disabled={hidden.size >= names.length} onClick={() => onChange(new Set(names))}>
          Hide all
        </Button>
      </div>
      {layers.length >= FILTER_FROM && (
        <input
          type="search"
          value={filter}
          placeholder="Find a layer"
          aria-label="Find a layer"
          onChange={(event) => setFilter(event.target.value)}
          className="mb-2 h-8 w-full rounded-sm border border-edge bg-canvas px-2 text-sm placeholder:text-faint"
        />
      )}
      <ul className="-mx-1.5">
        {shown.map((layer) => (
          <li
            key={layer.name}
            className="group relative flex items-start rounded-sm px-1.5 focus-within:bg-raised hover:bg-raised"
          >
            <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 py-1">
              <input
                type="checkbox"
                checked={!hidden.has(layer.name)}
                onChange={() => toggle(layer.name)}
                className="mt-1 size-3.5 shrink-0 accent-action"
              />
              <span
                aria-hidden="true"
                className="mt-1 size-3.5 shrink-0 rounded-xs border border-edge"
                style={{ background: layer.color }}
              />
              <span className={`min-w-0 flex-1 ${hidden.has(layer.name) ? "text-faint" : ""}`}>
                <span className="block text-sm leading-5.5 break-words">{layer.name}</span>
                {layer.category_hint && (
                  <span
                    className="block text-xs text-muted"
                    title={`Guessed from the layer name (${layer.category_evidence.join(", ")})`}
                  >
                    Probably {layer.category_hint}
                  </span>
                )}
              </span>
              <span className="text-xs leading-5.5 text-muted tabular-nums group-focus-within:invisible group-hover:invisible">
                {formatNumber(layer.entity_count)}
              </span>
            </label>
            <button
              type="button"
              aria-label={`Show only ${layer.name}`}
              className="absolute top-1 right-1.5 rounded-xs px-1 text-xs leading-5.5 text-accent opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:underline"
              onClick={() => onChange(new Set(names.filter((name) => name !== layer.name)))}
            >
              Only
            </button>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p className="py-2 text-sm text-muted">No layer matches “{filter}”.</p>}
    </Section>
  );
}
