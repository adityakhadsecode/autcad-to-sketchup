"use client";

import type { Unit } from "@planform/shared";
import { useSyncExternalStore } from "react";
import { formatCoordinate } from "@/lib/format";
import type { DrawingRenderer, RendererState } from "./renderer";

interface Props {
  renderer: DrawingRenderer | null;
  unit: Unit | null;
  /** What is on screen, such as "214 drawn objects". */
  summary: string;
  hint: string;
}

const noSubscription = () => () => {};
const noState = (): RendererState | null => null;

export function StatusBar({ renderer, unit, summary, hint }: Props) {
  const state = useSyncExternalStore<RendererState | null>(
    renderer?.subscribe ?? noSubscription,
    renderer?.getState ?? noState,
    noState,
  );
  const coordinate = (axis: 0 | 1) => (state?.cursor ? formatCoordinate(state.cursor[axis], unit) : "–");
  return (
    <footer className="flex h-7 shrink-0 items-center gap-5 overflow-hidden border-t border-line bg-panel px-3.5 text-xs whitespace-nowrap text-muted">
      <span className="font-mono text-ink">
        X <span className="inline-block min-w-22 text-right">{coordinate(0)}</span>
        <span className="ml-3">Y </span>
        <span className="inline-block min-w-22 text-right">{coordinate(1)}</span>
      </span>
      <span className={unit ? "" : "text-warn"}>{unit ? `Unit: ${unit}` : "Unit not confirmed"}</span>
      <span className="hidden sm:inline">{summary}</span>
      <span className="ml-auto hidden truncate text-faint lg:inline">
        {hint}
      </span>
    </footer>
  );
}
