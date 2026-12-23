# Implementation plan

Status lives in [progress.md](progress.md). This file says what each phase contains and what "done"
means.

## Phase 1: CAD foundation

1. Monorepo, tooling, docs.
2. Shared schemas: IR, API payloads, processor contract.
3. Processor: DXF load → extract → units → diagnostics → IR. Signed endpoint, process isolation.
4. Worker: sessions, projects, streamed upload with validation, queue consumer, job state.
5. Web: dashboard, upload, processing view, 2D plan viewer with layers, issues, properties and unit
   confirmation.
6. End-to-end test through all three services.

**Done when** a DXF uploaded in the browser is displayed as a correct 2D plan, invalid files produce a
clear message, and the IR can be downloaded.

## Phase 2: Architectural detection

1. Linework preparation: build a clean segment graph from the IR (skip duplicates, join gaps, merge
   overlaps), keeping links back to source entity IDs.
2. Deterministic wall detection: pair parallel lines, thickness taken from the pair spacing, centreline
   graph, junctions. Closed wall outlines and hatched walls as separate strategies.
3. Openings from inserts and door-swing arcs. Rooms from bounded faces plus the text inside them.
4. `ArchitecturalModel` schema. Every element carries its source entity IDs, method and confidence.
5. AI pass for what heuristics leave unlabelled. The model sees layer names, block names, text and
   entity summaries, and returns labels for existing IDs, not coordinates.
6. Correction UI and a versioned save of the edited model.

**Done when** walls on the sample plans are detected with measured precision and recall, and a user can
fix every remaining mistake by hand.

## Phase 3: 3D generation

Wall footprints unioned in 2D (Shapely) before extrusion, so junctions are clean; openings cut as solid
segments, not mesh booleans, where possible; slabs from the outer boundary; mesh validation
(watertight, consistent winding, volume equals footprint × height).

## Phase 4: 3D viewer

React Three Fiber scene grouped by element type, selection, properties, parameter edits that
regenerate through the processor.

## Phase 5: Export

GLB, DAE and OBJ, with units, axis (Z-up for SketchUp) and names verified by re-import. **Needs a person
with SketchUp** to run the final import check.

## Phase 6: Advanced

DWG, stairs, roofs, furniture, materials, AI-assisted editing.

## Risks

| Risk | Impact | Response |
|---|---|---|
| Real drawings are messy: walls as loose lines, everything on layer 0 | Detection quality in Phase 2 | Collect 10–20 real student plans early and measure against them. This matters more than any algorithm choice |
| Units missing or wrong in the file | Model at the wrong scale | D7: flag it and ask |
| AutoCAD Architecture objects (`AEC_*`) are proprietary and carry no readable geometry | Walls silently missing | Detected and reported with instructions to use `EXPORTTOAUTOCAD` |
| **ODA File Converter licensing.** ODA's free tools appear restricted to non-commercial use, with SaaS use on a paid membership tier | Blocks Phase 6 DWG as specified | Confirm with ODA before building on it. Users can save as DXF meanwhile |
| **SketchUp edition support.** Desktop SketchUp imports DAE and GLB. Not confirmed for SketchUp Free or Go in the browser, which students may use | Blocks some target users | Test on each edition before Phase 5; GLB may be the better default |
| Client drawings sent to a third-party AI provider | Confidentiality | Send minimal data (names, text, summaries), document it, and make the provider configurable |
| Worker memory limit (128 MB) | Large files crash the API | Files and IR are streamed, never buffered |
| Very large IR in the browser | Slow preview | Entity limit, batched paths, spatial index for picking |
