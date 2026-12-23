"use client";

import type { DrawingIR, Issue, Project } from "@planform/shared";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/button";
import { Icon } from "@/components/icons";
import { CanvasView } from "./canvas-view";
import { DrawingInfo } from "./drawing-info";
import { IssueList } from "./issue-list";
import { LayerPanel } from "./layer-panel";
import type { DrawingRenderer } from "./renderer";
import { Scene } from "./scene";
import { SelectionPanel } from "./selection-panel";
import { StatusBar } from "./status-bar";
import { UnitPanel } from "./unit-panel";

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.closest("input, textarea, select, dialog") !== null;

/** Drawing view with layers on the left and details on the right. */
export function DrawingWorkspace({ project, ir }: { project: Project; ir: DrawingIR }) {
  const scene = useMemo(() => new Scene(ir), [ir]);
  const [renderer, setRenderer] = useState<DrawingRenderer | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(
    () => new Set(ir.layers.filter(({ visible }) => !visible).map(({ name }) => name)),
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeIssue, setActiveIssue] = useState<{ issue: Issue; index: number } | null>(null);
  /** The panel shown over the canvas on small screens. */
  const [sheet, setSheet] = useState<"layers" | "details" | null>(null);
  const unit = project.drawing?.confirmed_unit ?? (ir.units.needs_confirmation ? null : ir.units.value);

  useEffect(() => renderer?.setHiddenLayers(hidden), [renderer, hidden]);
  useEffect(() => renderer?.setSelection(selectedId), [renderer, selectedId]);
  useEffect(
    () => renderer?.setMarkers(activeIssue?.issue.locations ?? [], activeIssue?.index),
    [renderer, activeIssue],
  );

  const showLocation = (issue: Issue, index: number) => {
    setActiveIssue({ issue, index });
    setSheet(null);
    const location = issue.locations[index];
    if (!location) return;
    const { min, max } = scene.extents;
    renderer?.show({ min: location, max: location }, Math.hypot(max[0] - min[0], max[1] - min[1]) * 0.04);
  };

  useEffect(() => {
    if (!renderer) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return;
      if (event.key === "f" || event.key === "F") renderer.fit();
      else if (event.key === "+" || event.key === "=") renderer.zoom(1.25);
      else if (event.key === "-") renderer.zoom(0.8);
      else if (event.key === "Escape") {
        setSelectedId(null);
        setActiveIssue(null);
        setSheet(null);
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [renderer]);

  const selected = selectedId ? scene.get(selectedId) : undefined;
  const panel = (name: "layers" | "details") =>
    `min-h-0 flex-col overflow-y-auto bg-panel max-lg:absolute max-lg:inset-y-0 max-lg:z-20 max-lg:w-[min(20rem,88vw)] max-lg:shadow-2xl lg:flex ${
      sheet === name ? "flex" : "hidden"
    }`;

  return (
    <>
      <main className="relative grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[17rem_minmax(0,1fr)_20rem]">
        <aside
          id="layers"
          aria-label="Layers"
          className={`${panel("layers")} border-r border-line max-lg:left-0`}
        >
          <LayerPanel layers={ir.layers} hidden={hidden} onChange={setHidden} />
        </aside>

        <div className="relative min-h-0 min-w-0">
          <CanvasView
            scene={scene}
            unit={unit}
            label={`Drawing ${project.drawing?.filename ?? ""}`}
            renderer={renderer}
            onRenderer={setRenderer}
            onSelect={setSelectedId}
          />
          <div className="absolute top-3 right-3 flex gap-1.5 lg:hidden">
            {(["layers", "details"] as const).map((name) => (
              <Button
                key={name}
                size="sm"
                className="bg-panel"
                aria-expanded={sheet === name}
                aria-controls={name}
                onClick={() => setSheet(sheet === name ? null : name)}
              >
                <Icon name={name === "layers" ? "layers" : "info"} />
                {name === "layers" ? "Layers" : "Details"}
              </Button>
            ))}
          </div>
        </div>

        {sheet && (
          <button
            type="button"
            aria-label="Close panel"
            className="absolute inset-0 z-10 bg-black/40 lg:hidden"
            onClick={() => setSheet(null)}
          />
        )}

        <aside
          id="details"
          aria-label="Details"
          className={`${panel("details")} border-l border-line max-lg:right-0`}
        >
          {selected && (
            <SelectionPanel
              entity={selected}
              scene={scene}
              unit={unit}
              onSelect={setSelectedId}
              onShow={() => {
                const extents = scene.extentsOf([selected.id]);
                if (extents) renderer?.show(extents);
                setSheet(null);
              }}
            />
          )}
          <UnitPanel project={project} units={ir.units} />
          <IssueList
            // The unit has its own section.
            issues={ir.issues.filter(({ code }) => code !== "units_unconfirmed")}
            active={activeIssue}
            onShow={showLocation}
            onClear={() => setActiveIssue(null)}
          />
          <DrawingInfo project={project} ir={ir} unit={unit} />
        </aside>
      </main>
      <StatusBar renderer={renderer} unit={unit} entityCount={scene.drawn.length} />
    </>
  );
}
