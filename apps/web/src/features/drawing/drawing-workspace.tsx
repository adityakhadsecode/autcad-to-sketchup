"use client";

import type { DrawingIR, Issue, Project } from "@planform/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/button";
import { Icon, Spinner } from "@/components/icons";
import { Notice } from "@/components/notice";
import { elementsOf } from "@/features/plan/edit";
import type { PlanEditor } from "@/features/plan/editor";
import { ElementPanel } from "@/features/plan/element-panel";
import { HeightsPanel } from "@/features/plan/heights-panel";
import { TOOL_INFO } from "@/features/plan/names";
import { PlanSummary, countElements } from "@/features/plan/plan-summary";
import { type ReviewItem, elementCenter, reviewItems } from "@/features/plan/review";
import { ReviewPanel } from "@/features/plan/review-panel";
import { RolesPanel } from "@/features/plan/roles-panel";
import { SolidPanel } from "@/features/plan/solid-panel";
import { ToolOptions } from "@/features/plan/tool-options";
import { PlanToolbar } from "@/features/plan/toolbar";
import { usePlan } from "@/features/plan/use-plan";
import {
  handlePlanKey,
  useEditorState,
  usePlanOverlay,
  useSaveOnLeave,
} from "@/features/plan/use-plan-view";
import { plural } from "@/lib/format";
import { isActive, useDetectAgain } from "@/lib/queries";
import { CanvasView } from "./canvas-view";
import { DrawingInfo } from "./drawing-info";
import { pointsExtents } from "./geometry";
import { IssueList } from "./issue-list";
import { LayerPanel } from "./layer-panel";
import type { DrawingRenderer } from "./renderer";
import { Scene } from "./scene";
import { SelectionPanel } from "./selection-panel";
import { StatusBar } from "./status-bar";
import { UnitPanel } from "./unit-panel";

type View = "drawing" | "plan";
const AREA_TEXT = /^\s*[\d.,]+\s*(m²|m2|sq\.?\s?m|sq\.?\s?ft|ft²)\.?\s*$/i;
const NO_EDITOR: PlanEditor | null = null;

/** Whether a key belongs to the control that has the focus. */
function isForControl({ target, key, ctrlKey, metaKey }: KeyboardEvent): boolean {
  if (!(target instanceof HTMLElement)) return false;
  // Letters choose an option in a list. Other keys, such as Delete, mean nothing there.
  if (target.closest("select")) return key.length === 1 && !ctrlKey && !metaKey;
  return target.closest("input:not([type=checkbox], [type=radio]), textarea, dialog") !== null;
}

/** The canvas with two views of the same place: the drawing as it is, and the plan read from it. */
export function DrawingWorkspace({ project, ir }: { project: Project; ir: DrawingIR }) {
  const scene = useMemo(() => new Scene(ir), [ir]);
  const [renderer, setRenderer] = useState<DrawingRenderer | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(
    () => new Set(ir.layers.filter(({ visible }) => !visible).map(({ name }) => name)),
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeIssue, setActiveIssue] = useState<{ issue: Issue; index: number } | null>(null);
  const [activeReview, setActiveReview] = useState<{ key: string; index: number } | null>(null);
  /** The panel shown over the canvas on small screens. */
  const [sheet, setSheet] = useState<"left" | "right" | null>(null);
  const [chosenView, setChosenView] = useState<View | null>(null);
  const [underlay, setUnderlay] = useState(true);
  const unit = project.drawing?.confirmed_unit ?? (ir.units.needs_confirmation ? null : ir.units.value);

  const plan = usePlan(project);
  const loaded = isActive(project.job) ? undefined : plan.data;
  const view: View = loaded ? (chosenView ?? "plan") : "drawing";
  const editor = (view === "plan" && loaded?.editor) || NO_EDITOR;
  const state = useEditorState(editor);
  useSaveOnLeave(loaded?.editor ?? null);
  const detected = loaded?.document;
  // The plan writes the names and areas of rooms itself.
  const roomTexts = useMemo(() => {
    const names = detected?.model.rooms.flatMap(({ source }) => source.entity_ids) ?? [];
    const areas = ir.entities.filter((entity) => entity.type === "text" && AREA_TEXT.test(entity.text));
    return new Set([...names, ...areas.map(({ id }) => id)]);
  }, [detected, ir]);
  const overlay = usePlanOverlay(renderer, editor, underlay ? 0.5 : 0, roomTexts, () => {
    setSheet("right");
    // The field appears with the panel of the new room.
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>("[data-room-name]")?.focus());
  });

  const report = detected?.report;
  const review = useMemo(
    () => (state && report ? reviewItems(state.model, state.resolution, report) : []),
    [state, report],
  );
  const reviewed = activeReview && review.find(({ key }) => key === activeReview.key);

  useEffect(() => renderer?.setHiddenLayers(hidden), [renderer, hidden]);
  useEffect(() => renderer?.setSelection(selectedId), [renderer, selectedId]);
  useEffect(() => {
    if (view === "drawing") renderer?.setMarkers(activeIssue?.issue.locations ?? [], activeIssue?.index);
    else renderer?.setMarkers(reviewed?.places.map(({ point }) => point) ?? [], activeReview?.index);
  }, [renderer, view, activeIssue, reviewed, activeReview]);

  const { min, max } = scene.extents;
  const diagonal = Math.hypot(max[0] - min[0], max[1] - min[1]);
  const showIssue = (issue: Issue, index: number) => {
    setActiveIssue({ issue, index });
    setSheet(null);
    const location = issue.locations[index];
    if (location) renderer?.show({ min: location, max: location }, diagonal * 0.04);
  };
  const showReview = (item: ReviewItem, index: number) => {
    setActiveReview({ key: item.key, index });
    setSheet(null);
    const place = item.places[index];
    if (!place) return;
    editor?.setTool("select");
    editor?.selectAll(place.elementIds);
    renderer?.show({ min: place.point, max: place.point }, diagonal * 0.35);
  };

  useEffect(() => {
    if (!renderer) return;
    const onKey = (event: KeyboardEvent) => {
      if (isForControl(event)) return;
      if (editor && handlePlanKey(event, editor, overlay.current)) {
        if (event.key === "Escape") {
          setActiveReview(null);
          setSheet(null);
        }
        event.preventDefault();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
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
  }, [renderer, editor, overlay]);

  const selected = selectedId ? scene.get(selectedId) : undefined;
  const panel = (name: "left" | "right") =>
    `min-h-0 flex-col overflow-y-auto bg-panel max-lg:absolute max-lg:inset-y-0 max-lg:z-20 max-lg:w-[min(20rem,88vw)] max-lg:shadow-2xl lg:flex ${
      sheet === name ? "flex" : "hidden"
    }`;
  const names = editor ? { left: "Check", right: "Properties" } : { left: "Layers", right: "Details" };

  return (
    <>
      <div className="flex min-h-11 shrink-0 items-center gap-3 border-b border-line bg-panel px-3 max-md:flex-wrap max-md:py-1.5">
        <ViewSwitch view={view} ready={Boolean(loaded)} onChange={setChosenView} />
        {editor && state ? (
          <PlanToolbar editor={editor} state={state} underlay={underlay} onUnderlay={setUnderlay} />
        ) : (
          <PlanProgress project={project} loading={plan.isFetching} hasUnit={unit !== null} ready={Boolean(loaded)} />
        )}
      </div>
      <main className="relative grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[17rem_minmax(0,1fr)_20rem]">
        <aside id="left" aria-label={names.left} className={`${panel("left")} border-r border-line max-lg:left-0`}>
          {editor && state && loaded ? (
            <>
              <ReviewPanel
                items={review}
                active={activeReview}
                onShow={showReview}
                onSelectAll={(item) => {
                  editor.selectAll(item.places.flatMap(({ elementIds }) => elementIds));
                  renderer?.fit();
                  setSheet("right");
                }}
                onClear={() => setActiveReview(null)}
              />
              <RolesPanel
                project={project}
                report={loaded.document.report}
                questions={loaded.document.questions}
                ai={loaded.document.ai}
                edited={state.edited}
              />
            </>
          ) : (
            <LayerPanel layers={ir.layers} hidden={hidden} onChange={setHidden} />
          )}
        </aside>

        <div className="relative min-h-0 min-w-0">
          <CanvasView
            scene={scene}
            unit={unit}
            label={`${editor ? "Plan" : "Drawing"} ${project.drawing?.filename ?? ""}`}
            renderer={renderer}
            onRenderer={setRenderer}
            onSelect={setSelectedId}
          />
          {editor && state && <ToolOptions editor={editor} state={state} unit={state.model.unit} />}
          <PlanProblem project={project} failure={plan.error} state={state?.save ?? null} hasUnit={unit !== null} />
          <div className="absolute top-3 right-3 flex gap-1.5 lg:hidden">
            {(["left", "right"] as const).map((name) => (
              <Button
                key={name}
                size="sm"
                className="bg-panel"
                aria-expanded={sheet === name}
                aria-controls={name}
                onClick={() => setSheet(sheet === name ? null : name)}
              >
                <Icon name={name === "right" ? "info" : editor ? "check" : "layers"} />
                {names[name]}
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

        <aside id="right" aria-label={names.right} className={`${panel("right")} border-l border-line max-lg:right-0`}>
          {editor && state ? (
            <>
              <ElementPanel
                key={[...state.selection].join()}
                editor={editor}
                state={state}
                unit={state.model.unit}
                onShow={() => {
                  const elements = elementsOf(state.model);
                  const points = [...state.selection].flatMap((id) => {
                    const found = elements.get(id);
                    if (found?.kind === "wall") return [found.element.start, found.element.end];
                    const center = found && elementCenter(state.model, found);
                    return center ? [center] : [];
                  });
                  const extents = pointsExtents(points);
                  if (extents) renderer?.show(extents, diagonal * 0.15);
                  setSheet(null);
                }}
              />
              {state.selection.size === 0 && <PlanSummary model={state.model} resolution={state.resolution} />}
              <HeightsPanel editor={editor} state={state} unit={state.model.unit} />
              <SolidPanel project={project} state={state} />
              <UnitPanel project={project} units={ir.units} edited={state.edited} />
            </>
          ) : (
            <>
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
              <UnitPanel
                project={project}
                units={ir.units}
                edited={loaded?.editor.getState().edited ?? project.model?.edited ?? false}
              />
              <IssueList
                // The unit has its own section.
                issues={ir.issues.filter(({ code }) => code !== "units_unconfirmed")}
                active={activeIssue}
                onShow={showIssue}
                onClear={() => setActiveIssue(null)}
              />
              <DrawingInfo project={project} ir={ir} unit={unit} />
            </>
          )}
        </aside>
      </main>
      <StatusBar
        renderer={renderer}
        unit={unit}
        summary={state ? planSummary(state) : plural(scene.drawn.length, "drawn object")}
        hint={
          state
            ? state.tool === "select"
              ? TOOL_INFO.select.hint
              : "Scroll to zoom · Esc to go back to Select"
            : "Drag to move · Scroll to zoom · Click to select · Esc to clear"
        }
      />
    </>
  );
}

function planSummary({ model, resolution }: NonNullable<ReturnType<typeof useEditorState>>): string {
  const { external, internal, door, window } = countElements(model, resolution);
  return [
    plural(external + internal, "wall"),
    plural(door, "door"),
    plural(window, "window"),
  ].join(" · ");
}

function ViewSwitch({ view, ready, onChange }: { view: View; ready: boolean; onChange: (view: View) => void }) {
  return (
    <div role="group" aria-label="View" className="flex shrink-0 self-stretch">
      {(["drawing", "plan"] as const).map((name) => (
        <button
          key={name}
          type="button"
          aria-pressed={view === name}
          disabled={name === "plan" && !ready}
          onClick={() => onChange(name)}
          className={`-mb-px min-h-8 border-b-2 px-3 font-medium focus-visible:-outline-offset-2 disabled:cursor-not-allowed disabled:text-faint ${
            view === name ? "border-accent text-ink" : "border-transparent text-muted enabled:hover:text-ink"
          }`}
        >
          {name === "drawing" ? "Drawing" : "Plan"}
        </button>
      ))}
    </div>
  );
}

/** What has to happen before there is a plan. */
function PlanProgress({ project, loading, hasUnit, ready }: {
  project: Project;
  loading: boolean;
  hasUnit: boolean;
  ready: boolean;
}) {
  const active = isActive(project.job);
  if (ready) return null;
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-muted">
      {active || loading ? (
        <>
          <Spinner className="size-3.5" /> Looking for walls, doors, windows and rooms…
        </>
      ) : hasUnit ? null : (
        <>
          <Icon name="warning" className="size-4 text-warn" /> Confirm the unit, then the walls are searched for.
        </>
      )}
    </p>
  );
}

/** Problems that need a decision, shown over the canvas. */
function PlanProblem({ project, failure, state, hasUnit }: {
  project: Project;
  failure: Error | null;
  state: { state: string } | null;
  hasUnit: boolean;
}) {
  const client = useQueryClient();
  const detect = useDetectAgain(project.id);
  const { job, model, drawing } = project;
  if (isActive(job)) return null;

  const reload = () => void client.resetQueries({ queryKey: ["plan", project.id] });
  const search = (label: string) => (
    <Button
      variant="primary"
      disabled={detect.isPending}
      onClick={() => detect.mutate(drawing?.user_roles ?? { layers: {}, blocks: {} })}
    >
      {label}
    </Button>
  );
  let content: React.ReactNode = null;
  if (state?.state === "conflict") {
    content = (
      <Notice tone="error" title="This plan was changed somewhere else" actions={<Button variant="primary" onClick={reload}>Load the current plan</Button>}>
        Your last change here could not be saved. Load the current plan to go on.
      </Notice>
    );
  } else if (failure) {
    content = (
      <Notice tone="error" title="The plan could not be loaded" actions={<Button onClick={reload}>Try again</Button>}>
        {failure.message}
      </Notice>
    );
  } else if (job?.type === "detect" && job.status === "failed") {
    content = (
      <Notice tone="error" title="The walls could not be searched for" actions={search("Try again")}>
        <p>{job.error?.message}</p>
        {detect.error && <p className="mt-1 text-danger">{detect.error.message}</p>}
      </Notice>
    );
  } else if (!model && hasUnit) {
    content = (
      <Notice tone="warning" title="There is no plan yet" actions={search("Find walls")}>
        <p>The drawing was read, but the walls were not searched for.</p>
        {detect.error && <p className="mt-1 text-danger">{detect.error.message}</p>}
      </Notice>
    );
  }
  return (
    content && (
      <div className="absolute inset-x-3 top-14 z-10 mx-auto max-w-md shadow-2xl lg:top-3">{content}</div>
    )
  );
}
