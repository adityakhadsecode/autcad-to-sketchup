"use client";

import type { BuildingModel, DrawingIR, Issue, Project } from "@planform/shared";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/button";
import { Icon } from "@/components/icons";
import { AskPanel } from "@/features/plan/ask-panel";
import { elementsOf } from "@/features/plan/edit";
import type { EditorState, PlanEditor } from "@/features/plan/editor";
import { ElementPanel } from "@/features/plan/element-panel";
import { HeightsPanel } from "@/features/plan/heights-panel";
import { MaterialsPanel } from "@/features/plan/materials-panel";
import { TOOL_INFO } from "@/features/plan/names";
import { PlanProblem, PlanProgress } from "@/features/plan/plan-messages";
import { PlanSummary, countElements } from "@/features/plan/plan-summary";
import { type ReviewItem, elementCenter, reviewItems } from "@/features/plan/review";
import { ReviewPanel } from "@/features/plan/review-panel";
import { RoofPanel } from "@/features/plan/roof-panel";
import { RolesPanel } from "@/features/plan/roles-panel";
import { ToolOptions } from "@/features/plan/tool-options";
import { HistoryButtons, PlanToolbar, SaveState } from "@/features/plan/toolbar";
import { usePlan } from "@/features/plan/use-plan";
import {
  handlePlanKey,
  useEditorState,
  usePlanOverlay,
  useSaveOnLeave,
} from "@/features/plan/use-plan-view";
import { useSolidBuild } from "@/features/solid/build";
import type { Pose } from "@/features/solid/camera";
import { ExportDialog } from "@/features/solid/export-dialog";
import { FloorPanel } from "@/features/solid/floor-panel";
import { endLabels } from "@/features/solid/labels";
import { PartsPanel } from "@/features/solid/parts-panel";
import type { Place } from "@/features/solid/place";
import { SolidMessage } from "@/features/solid/solid-message";
import { SolidPanel } from "@/features/solid/solid-panel";
import { useSolid } from "@/features/solid/use-solid";
import { ViewButtons } from "@/features/solid/view-buttons";
import type { SolidViewer } from "@/features/solid/viewer";
import { type View, ViewSwitch } from "@/features/workspace/view-switch";
import { plural } from "@/lib/format";
import { isActive, useConfig } from "@/lib/queries";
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
import { ZoomButtons } from "./zoom-buttons";

const SolidCanvas = dynamic(() => import("@/features/solid/solid-canvas"), { ssr: false });

const SPACE = ["X", "Y", "Z"];
const AREA_TEXT = /^\s*[\d.,]+\s*(m²|m2|sq\.?\s?m|sq\.?\s?ft|ft²)\.?\s*$/i;
const NO_EDITOR: PlanEditor | null = null;

/** Whether a key belongs to the control that has the focus. */
function isForControl({ target, key, ctrlKey, metaKey }: KeyboardEvent): boolean {
  if (!(target instanceof HTMLElement)) return false;
  // Letters choose an option in a list. Other keys, such as Delete, mean nothing there.
  if (target.closest("select")) return key.length === 1 && !ctrlKey && !metaKey;
  return target.closest("input:not([type=checkbox], [type=radio]), textarea, dialog") !== null;
}

/** The canvas with three views: the drawing as it is, the plan read from it, and the 3D model built from that. */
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

  const { data: config } = useConfig();
  const plan = usePlan(project);
  const loaded = isActive(project.job) ? undefined : plan.data;
  const view: View = loaded ? (chosenView ?? "plan") : "drawing";
  const editor = (view !== "drawing" && loaded?.editor) || NO_EDITOR;
  const state = useEditorState(editor);
  useSaveOnLeave(loaded?.editor ?? null);
  const detected = loaded?.document;
  // The plan writes the names and areas of rooms itself.
  const roomTexts = useMemo(() => {
    const names = detected?.model.rooms.flatMap(({ source }) => source.entity_ids) ?? [];
    const areas = ir.entities.filter((entity) => entity.type === "text" && AREA_TEXT.test(entity.text));
    return new Set([...names, ...areas.map(({ id }) => id)]);
  }, [detected, ir]);
  const overlay = usePlanOverlay(renderer, view === "plan" ? editor : null, underlay ? 0.5 : 0, roomTexts, () => {
    setSheet("right");
    // The field appears with the panel of the new room.
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>("[data-room-name]")?.focus());
  });

  const report = detected?.report;
  const review = useMemo(
    () => (state && report ? reviewItems(state.model, state.resolution, report) : []),
    [state, report],
  );

  const [viewer, setViewer] = useState<SolidViewer | null>(null);
  const [exporting, setExporting] = useState(false);
  const pose = useRef<Pose | null>(null);
  const [hiddenParts, setHiddenParts] = useState<ReadonlySet<string>>(new Set());
  /** Floors and roofs are not elements of the plan, so the editor cannot select them. */
  const [derived, setDerived] = useState<{ key: string; kind: "slab" | "roof" } | null>(null);
  const build = useSolidBuild(project, state, view === "solid");
  const solidFile = useSolid(project, view === "solid");
  const solidModel = project.solid ? solidFile.data : undefined;
  const solidParts = solidModel?.parts;
  const offset = project.solid?.summary.offset;
  const modelUnit = state?.model.unit;
  const place = useMemo<Place | null>(
    () => (modelUnit && offset ? { unit: modelUnit, offset: [offset[0], offset[1]] } : null),
    // The numbers, because every answer of the server has a new array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [modelUnit, offset?.[0], offset?.[1]],
  );
  const planModel = state?.model;
  const planSelection = state?.selection;
  const labels = useMemo(
    () => (planModel && planSelection && solidParts && place ? endLabels(planModel, planSelection, solidParts, place) : []),
    [planModel, planSelection, solidParts, place],
  );
  const selectedParts = useMemo(
    () => new Set([...(planSelection ?? []), ...(derived ? [derived.key] : [])]),
    [planSelection, derived],
  );
  const selectPart = (key: string | null, extend: boolean) => {
    const kind = solidParts?.find((part) => part.key === key)?.kind;
    setDerived(key !== null && (kind === "slab" || kind === "roof") ? { key, kind } : null);
    // The plan may already be without an element that is still in the 3D model.
    const known = key !== null && state !== null && elementsOf(state.model).has(key);
    if (known || !extend) editor?.select(known ? key : null, extend);
  };
  const changeView = (next: View) => {
    if (next !== "plan") editor?.setTool("select");
    setDerived(null);
    setSheet(null);
    setChosenView(next);
  };

  /** For the panel of the selected floor or roof. */
  const derivedActions = derived && {
    onShow: () => {
      viewer?.fit(new Set([derived.key]));
      setSheet(null);
    },
    onClear: () => setDerived(null),
  };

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

  const showElements = (model: BuildingModel, ids: ReadonlySet<string>) => {
    setSheet(null);
    if (view === "solid") {
      viewer?.fit(ids);
      return;
    }
    const elements = elementsOf(model);
    const points = [...ids].flatMap((id) => {
      const found = elements.get(id);
      if (found?.kind === "wall") return [found.element.start, found.element.end];
      const center = found && elementCenter(model, found);
      return center ? [center] : [];
    });
    const extents = pointsExtents(points);
    if (extents) renderer?.show(extents, diagonal * 0.15);
  };

  useEffect(() => {
    const camera = view === "solid" ? viewer : renderer;
    const onKey = (event: KeyboardEvent) => {
      if (isForControl(event)) return;
      if (editor && handlePlanKey(event, editor, overlay.current)) {
        if (event.key === "Escape") {
          setActiveReview(null);
          setDerived(null);
          setSheet(null);
        }
        event.preventDefault();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "f" || event.key === "F") camera?.fit();
      else if (event.key === "+" || event.key === "=") camera?.zoom(1.25);
      else if (event.key === "-") camera?.zoom(0.8);
      else if (event.key === "Escape") {
        setSelectedId(null);
        setActiveIssue(null);
        setSheet(null);
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [renderer, viewer, view, editor, overlay]);

  const selected = selectedId ? scene.get(selectedId) : undefined;
  const panel = (name: "left" | "right") =>
    `min-h-0 flex-col overflow-y-auto bg-panel max-lg:absolute max-lg:inset-y-0 max-lg:z-20 max-lg:w-[min(20rem,88vw)] max-lg:shadow-2xl lg:flex ${
      sheet === name ? "flex" : "hidden"
    }`;
  const names = {
    drawing: { left: "Layers", right: "Details" },
    plan: { left: "Check", right: "Properties" },
    solid: { left: "Elements", right: "Properties" },
  }[view];

  return (
    <>
      <div className="flex min-h-11 shrink-0 items-center gap-3 border-b border-line bg-panel px-3 max-md:flex-wrap max-md:py-1.5">
        <ViewSwitch view={view} ready={Boolean(loaded)} onChange={changeView} />
        {editor && state && view === "solid" ? (
          <div className="flex min-w-0 flex-1 items-center gap-2 max-md:contents">
            <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto max-md:order-last max-md:w-full">
              <ViewButtons onLook={viewer && ((name) => viewer.look(name))} />
              <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-line" />
              <HistoryButtons editor={editor} state={state} />
            </div>
            <SaveState editor={editor} state={state} />
            <Button size="sm" className="shrink-0" disabled={!project.solid} onClick={() => setExporting(true)}>
              <Icon name="download" /> Export
            </Button>
          </div>
        ) : editor && state ? (
          <PlanToolbar editor={editor} state={state} underlay={underlay} onUnderlay={setUnderlay} />
        ) : (
          <PlanProgress project={project} loading={plan.isFetching} hasUnit={unit !== null} ready={Boolean(loaded)} />
        )}
      </div>
      <main className="relative grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[17rem_minmax(0,1fr)_20rem]">
        <aside id="left" aria-label={names.left} className={`${panel("left")} border-r border-line max-lg:left-0`}>
          {editor && state && loaded ? (
            <>
              {view === "solid" && solidParts && (
                <PartsPanel
                  parts={solidParts}
                  model={state.model}
                  hidden={hiddenParts}
                  onHidden={setHiddenParts}
                  selection={selectedParts}
                  onSelect={selectPart}
                />
              )}
              <ReviewPanel
                items={review}
                active={activeReview}
                onShow={(item, index) => {
                  // Some problems, such as loose lines, are only visible in the plan.
                  changeView("plan");
                  showReview(item, index);
                }}
                onSelectAll={(item) => {
                  editor.selectAll(item.places.flatMap(({ elementIds }) => elementIds));
                  renderer?.fit();
                  setSheet("right");
                }}
                onClear={() => setActiveReview(null)}
              />
              {view === "plan" && (
                <RolesPanel
                  project={project}
                  report={loaded.document.report}
                  questions={loaded.document.questions}
                  ai={loaded.document.ai}
                  edited={state.edited}
                />
              )}
            </>
          ) : (
            <LayerPanel layers={ir.layers} hidden={hidden} onChange={setHidden} />
          )}
        </aside>

        <div className="relative min-h-0 min-w-0">
          {/* Stays below the 3D view, so that the plan is still in the same place afterwards. */}
          <div className={view === "solid" ? "invisible" : undefined}>
            <CanvasView
              scene={scene}
              unit={unit}
              label={`${editor ? "Plan" : "Drawing"} ${project.drawing?.filename ?? ""}`}
              renderer={renderer}
              onRenderer={setRenderer}
              onSelect={setSelectedId}
            />
          </div>
          {view === "solid" && build && (
            <>
              {solidModel && place && (
                <SolidCanvas
                  model={solidModel}
                  place={place}
                  selection={selectedParts}
                  hidden={hiddenParts}
                  labels={labels}
                  label={`3D model of ${project.drawing?.filename ?? ""}`}
                  pose={pose}
                  viewer={viewer}
                  onViewer={setViewer}
                  onSelect={selectPart}
                />
              )}
              {viewer && <ZoomButtons view={viewer} />}
              <SolidMessage
                build={build}
                exists={project.solid !== null}
                shown={viewer !== null}
                loading={solidFile.isPlaceholderData}
                loadError={solidFile.error}
                onReload={() => void solidFile.refetch()}
              />
            </>
          )}
          {view === "plan" && editor && state && (
            <ToolOptions editor={editor} state={state} unit={state.model.unit} />
          )}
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
                <Icon name={name === "right" ? "info" : view === "plan" ? "check" : view === "solid" ? "cube" : "layers"} />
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
              {config?.ai_host && (
                <AskPanel
                  key={project.job?.id}
                  editor={editor}
                  open={state.suggested}
                  projectId={project.id}
                  host={config.ai_host}
                  in3d={view === "solid"}
                  onShow={() => showElements(editor.plan, editor.getState().selection)}
                />
              )}
              {/* While the user decides about a suggestion, nothing else can be changed. */}
              {!state.suggested && (
                <>
                  <ElementPanel
                    key={[...state.selection].join()}
                    editor={editor}
                    state={state}
                    unit={state.model.unit}
                    onShow={() => showElements(state.model, state.selection)}
                  />
                  {derivedActions && derived.kind === "slab" && (
                    <FloorPanel editor={editor} state={state} unit={state.model.unit} {...derivedActions} />
                  )}
                  {derivedActions && derived.kind === "roof" && (
                    <RoofPanel editor={editor} state={state} unit={state.model.unit} selected={derivedActions} />
                  )}
                  {view === "plan" && state.selection.size === 0 && (
                    <PlanSummary model={state.model} resolution={state.resolution} />
                  )}
                  {view === "solid" && (
                    <MaterialsPanel editor={editor} model={state.model} resolution={state.resolution} />
                  )}
                  <HeightsPanel editor={editor} state={state} unit={state.model.unit} />
                  {derived?.kind !== "roof" && <RoofPanel editor={editor} state={state} unit={state.model.unit} />}
                  {build && (view === "plan" || project.solid) && (
                    <SolidPanel
                      project={project}
                      build={build}
                      others={view === "solid" ? null : { open: () => changeView("solid"), export: () => setExporting(true) }}
                    />
                  )}
                  {view === "plan" && <UnitPanel project={project} units={ir.units} edited={state.edited} />}
                </>
              )}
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
        view={view === "solid" ? viewer : renderer}
        axes={view === "solid" ? SPACE : undefined}
        unit={unit}
        summary={state ? planSummary(state) : plural(scene.drawn.length, "drawn object")}
        hint={hintFor(view, state)}
      />
      {exporting && build && project.solid && (
        <ExportDialog
          projectId={project.id}
          solid={project.solid}
          build={build}
          onClose={() => setExporting(false)}
        />
      )}
    </>
  );
}

function hintFor(view: View, state: EditorState | null): string {
  if (view === "solid") return "Drag to turn · Right-drag to move · Scroll to zoom · Click to select, Shift+click for more";
  if (!state) return "Drag to move · Scroll to zoom · Click to select · Esc to clear";
  return state.tool === "select" ? TOOL_INFO.select.hint : "Scroll to zoom · Esc to go back to Select";
}

function planSummary({ model, resolution }: EditorState): string {
  const { external, internal, door, window } = countElements(model, resolution);
  return [
    plural(external + internal, "wall"),
    plural(door, "door"),
    plural(window, "window"),
  ].join(" · ");
}
