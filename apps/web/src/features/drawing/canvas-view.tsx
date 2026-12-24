"use client";

import type { Unit } from "@planform/shared";
import { useCallback, useSyncExternalStore } from "react";
import { formatNumber } from "@/lib/format";
import { DrawingRenderer } from "./renderer";
import type { Scene } from "./scene";
import { scaleBar } from "./viewport";
import { ZoomButtons } from "./zoom-buttons";

interface Props {
  scene: Scene;
  unit: Unit | null;
  label: string;
  renderer: DrawingRenderer | null;
  onRenderer: (renderer: DrawingRenderer | null) => void;
  onSelect: (id: string | null) => void;
}

const PAN_STEP = 60;

export function CanvasView({ scene, unit, label, renderer, onRenderer, onSelect }: Props) {
  const attach = useCallback(
    (canvas: HTMLCanvasElement) => {
      const created = new DrawingRenderer(canvas, scene, onSelect);
      onRenderer(created);
      return () => {
        created.destroy();
        onRenderer(null);
      };
    },
    [scene, onSelect, onRenderer],
  );

  return (
    <div className="absolute inset-0 bg-canvas">
      <canvas
        ref={attach}
        tabIndex={0}
        role="application"
        aria-label={`${label}. Arrow keys move the view, plus and minus zoom, F shows everything.`}
        className="block size-full cursor-crosshair touch-none outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--color-accent)]"
        onKeyDown={(event) => {
          const step = {
            ArrowLeft: [PAN_STEP, 0],
            ArrowRight: [-PAN_STEP, 0],
            ArrowUp: [0, PAN_STEP],
            ArrowDown: [0, -PAN_STEP],
          }[event.key];
          if (!step) return;
          event.preventDefault();
          renderer?.pan(step[0]!, step[1]!);
        }}
      />
      {renderer && (
        <>
          <ZoomButtons view={renderer} />
          <ScaleBar renderer={renderer} unit={unit} />
        </>
      )}
    </div>
  );
}

function ScaleBar({ renderer, unit }: { renderer: DrawingRenderer; unit: Unit | null }) {
  const { view } = useSyncExternalStore(renderer.subscribe, renderer.getState);
  if (!view.width) return null;
  const { length, pixels } = scaleBar(view.scale, 140);
  return (
    <div className="pointer-events-none absolute bottom-3 left-3 text-xs text-muted" aria-hidden="true">
      <span className="mb-1 block tabular-nums">
        {formatNumber(length, 6)} {unit ?? "units"}
      </span>
      <span className="block h-1.5 border border-t-0 border-muted" style={{ width: pixels }} />
    </div>
  );
}
