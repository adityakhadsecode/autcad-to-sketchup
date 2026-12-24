"use client";

import type { Unit } from "@planform/shared";
import { useSyncExternalStore } from "react";
import { formatCoordinate } from "@/lib/format";

/** Where the pointer is, in drawing units. The 3D view has a height as well. */
interface CursorState {
  cursor: readonly number[] | null;
}

interface Props {
  view: { subscribe: (listener: () => void) => () => void; getState: () => CursorState } | null;
  axes?: readonly string[];
  unit: Unit | null;
  /** What is on screen, such as "214 drawn objects". */
  summary: string;
  hint: string;
}

const noSubscription = () => () => {};
const noState = (): CursorState | null => null;
const PLANE = ["X", "Y"];

export function StatusBar({ view, axes = PLANE, unit, summary, hint }: Props) {
  const state = useSyncExternalStore<CursorState | null>(
    view?.subscribe ?? noSubscription,
    view?.getState ?? noState,
    noState,
  );
  const coordinate = (axis: number) => {
    const value = state?.cursor?.[axis];
    return value === undefined ? "–" : formatCoordinate(value, unit);
  };
  return (
    <footer className="flex h-7 shrink-0 items-center gap-5 overflow-hidden border-t border-line bg-panel px-3.5 text-xs whitespace-nowrap text-muted">
      <span className="font-mono text-ink">
        {axes.map((name, axis) => (
          <span key={name} className="mr-3 last:mr-0">
            {name} <span className="inline-block min-w-22 text-right">{coordinate(axis)}</span>
          </span>
        ))}
      </span>
      <span className={unit ? "" : "text-warn"}>{unit ? `Unit: ${unit}` : "Unit not confirmed"}</span>
      <span className="hidden sm:inline">{summary}</span>
      <span className="ml-auto hidden truncate text-faint lg:inline">
        {hint}
      </span>
    </footer>
  );
}
