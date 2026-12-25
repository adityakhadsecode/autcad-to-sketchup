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
4. `BuildingModel` schema. Every element carries its source entity IDs, method and confidence.
5. AI pass for names that the rules do not know. The model sees layer and block names with entity counts,
   and returns roles, not coordinates.
6. Correction UI and a versioned save of the edited model.

**Done when** walls on the sample plans are detected with measured precision and recall, and a user can
fix every remaining mistake by hand.

## Phase 3: 3D generation

1. Heights as part of the plan, and a list of those that are still missing.
2. Walls, columns and floors as closed solids from the joined footprints, with openings cut out, without
   mesh booleans.
3. Checks on every solid: closed, facing outwards, volume equals area × height. No model if one fails.
4. GLB with one named object per element.
5. Build job, storage and a panel to create and download the model.

**Done when** a corrected plan with all heights gives a file whose measured geometry matches the plan, and a
plan with something missing gives a clear request instead of a guess.

## Phase 4: 3D viewer

1. A Three.js view of the GLB file with orbit, pan, zoom, fixed views and a keyboard alternative.
2. Selecting walls, doors, windows, columns and floors, with the same selection and properties as in the plan.
3. A list of all elements by kind, to select and hide them.
4. Changes to heights, thicknesses, sizes and positions that make the 3D model again through the processor.

**Done when** every element can be selected and changed in 3D and the new model follows without a further step.
Materials moved to Phase 6.

## Phase 5: Export

DAE and OBJ beside the GLB of Phase 3, with units, axis (Z-up for SketchUp) and names verified by
re-import, and a page to choose the right one. DAE holds triangles, which SketchUp joins to whole faces (D21).
**Needs a person with SketchUp** to run the [final import check](sketchup-test.md).

## Phase 6: Advanced

One feature at a time, each finished with tests and documentation before the next one starts:

1. **Stairs** (done): flights, landings, direction, steps. Found in the drawing, corrected in the plan, built in 3D.
2. **Materials** (done): assign them to elements, show them in 3D, and write them into the exported files.
3. **Roofs** (done): flat, one slope, gable and hip over any outline. Chosen in the plan, built in 3D and exported.
4. **Furniture** (done): outline, kind and front found in the drawing, corrected in the plan, built in 3D as simple forms.
5. **Better recognition** (done for a first set of [12 real plans](progress.md#better-recognition)): corners, doors, columns,
   room names, units. Then [curved walls](progress.md#curved-walls) (done): found, bent in the plan, built in 3D.
6. **AI-assisted editing** (done): the AI proposes changes to the plan, which are checked
   like those of a person. It picks elements and kinds of changes, and never a size.
7. **DWG**: waits for a decision about the licence, see the risks below.

## Launch

Everything runs as [one Worker on Cloudflare](deploy.md), with guest sessions and limits for each network address. The free setup, with the CAD
engine in the browser, is for one person or a few. For many people there is the setup with a container, and before that:
accounts, deleting abandoned projects, and a page about data protection.

## Risks

| Risk | Impact | Response |
|---|---|---|
| Real drawings are messy: walls as loose lines, everything on layer 0 | Accuracy is only known for generated plans. On 12 real ones, many rooms still have to be closed by hand | Collect 10–20 real student plans and measure against them. This matters more than any algorithm choice. Until then, everything uncertain is shown for checking and can be corrected |
| Units missing or wrong in the file | Model at the wrong scale | D7: flag it and ask |
| AutoCAD Architecture objects (`AEC_*`) are proprietary and carry no readable geometry | Walls silently missing | Detected and reported with instructions to use `EXPORTTOAUTOCAD` |
| **ODA File Converter licensing.** The [agreement for the free tools](https://www.opendesign.com/files/2025-09/ODA%20Community%20User%20Agreement%2009-2025.pdf) rules out using them as part of a commercial application. Use on the web is listed for the [Sustaining membership](https://www.opendesign.com/pricing), $7,500 in the first year and $4,500 after that (December 2026) | Blocks DWG as specified | Needs a decision, and a confirmation from ODA that a converter on a server is covered. Users can save as DXF meanwhile |
| **SketchUp Free cannot import any of our files.** It only opens SketchUp files and pictures | Blocks students without a licence | The export page says so. SketchUp files (SKP) can only be written on Windows or macOS, so they would need a service of their own. To be decided |
| Client drawings sent to a third-party AI provider | Confidentiality | Never the drawing: names and counts of layers, and for changes in words a description without coordinates. The pages say so, and the provider can be changed or left out |
| Worker memory limit (128 MB) | Large files crash the API | Files and IR are streamed, never buffered |
| Python in the browser needs much memory for very large drawings (1 GB for 240,000 objects) | They fail on phones and old computers in the free setup | The engine is started anew after large tasks, and a failure is explained. The setup with a container does not have this limit |
| Very large IR in the browser | Slow preview | Entity limit, batched paths, spatial index for picking |
