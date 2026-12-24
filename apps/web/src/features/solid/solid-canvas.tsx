"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Notice } from "@/components/notice";
import type { Pose } from "./camera";
import type { Place } from "./place";
import type { SolidModel } from "./read";
import { type Label, SolidViewer } from "./viewer";

interface Props {
  model: SolidModel;
  place: Place;
  selection: ReadonlySet<string>;
  hidden: ReadonlySet<string>;
  labels: readonly Label[];
  label: string;
  /** Remembers the place of the camera while the view is closed. */
  pose: React.RefObject<Pose | null>;
  viewer: SolidViewer | null;
  onViewer: (viewer: SolidViewer | null) => void;
  onSelect: (key: string | null, extend: boolean) => void;
}

const TURN = Math.PI / 24;
const PAN = 60;
const ARROWS: Record<string, [x: number, y: number]> = {
  ArrowLeft: [1, 0],
  ArrowRight: [-1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
};

/** The 3D picture. Loaded on demand, together with Three.js. */
export default function SolidCanvas(props: Props) {
  const { model, place, selection, hidden, labels, label, pose, viewer, onViewer, onSelect } = props;
  const [failed, setFailed] = useState(false);
  const select = useRef(onSelect);
  useEffect(() => {
    select.current = onSelect;
  }, [onSelect]);

  const attach = useCallback(
    (container: HTMLDivElement) => {
      let created: SolidViewer;
      try {
        created = new SolidViewer(container, {
          pose: pose.current,
          onSelect: (key, extend) => select.current(key, extend),
        });
      } catch (error) {
        console.error("WebGL is not available", error);
        setFailed(true);
        return;
      }
      onViewer(created);
      return () => {
        pose.current = created.pose;
        created.destroy();
        onViewer(null);
      };
    },
    [pose, onViewer],
  );

  useEffect(() => viewer?.setModel(model, place), [viewer, model, place]);
  useEffect(() => viewer?.setSelection(selection), [viewer, selection]);
  useEffect(() => viewer?.setHidden(hidden), [viewer, hidden]);
  useEffect(() => viewer?.setLabels(labels), [viewer, labels]);

  if (failed) {
    return (
      <div className="absolute inset-0 grid place-items-center bg-canvas p-4">
        <Notice tone="error" title="This browser cannot show 3D">
          WebGL is switched off or not supported here. You can still change the plan and download the model.
        </Notice>
      </div>
    );
  }
  return (
    <div
      ref={attach}
      tabIndex={0}
      role="application"
      aria-label={`${label}. Arrow keys turn the view, with Shift they move it. Plus and minus zoom, F shows everything.`}
      className="absolute inset-0 overflow-hidden bg-canvas outline-none focus-visible:after:pointer-events-none focus-visible:after:absolute focus-visible:after:inset-0 focus-visible:after:shadow-[inset_0_0_0_2px_var(--color-accent)]"
      onKeyDown={(event) => {
        const arrow = ARROWS[event.key];
        if (!arrow || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        if (event.shiftKey) viewer?.pan(arrow[0] * PAN, arrow[1] * PAN);
        else viewer?.turn(arrow[0] * TURN, arrow[1] * TURN);
      }}
    />
  );
}
