# Progress

| Phase | Status |
|---|---|
| 1 CAD foundation | **Done**, 23 December 2026 |
| 2 Architectural detection | **Done on generated plans**, 24 December 2026. Not yet measured on real ones |
| 3 3D generation | Not started |
| 4 3D viewer | Not started |
| 5 Export | Not started |
| 6 Advanced features, including DWG | Not started |

## Phase 2: Architectural detection

### What works

- **Walls** from pairs of lines, closed outlines, hatches, wide polylines, cavity walls and plaster lines,
  with the thickness measured in the drawing. A wall drawn as one line gets no thickness until the user
  gives it one.
- **Doors, windows and passages** with their place, width and swing. **Columns, stairs, room names**, the
  enclosed rooms with their area, and which walls are external.
- **Layer names** in several languages. For names the rules do not know, an optional AI service
  (DeepSeek by default) suggests a meaning. It sees names and counts only, and never supplies geometry.
- **Correction** in a plan view over the drawing: select one or more elements; change thickness, height,
  length, position, kind and swing; move, delete and draw every kind of element; undo and redo. A list
  shows what to check and leads to each place. Changes save by themselves, and a second window cannot
  overwrite them.
- **Say what a layer holds** and detect again. The interface asks before it replaces a corrected plan.
- **Nothing is assumed**: heights stay empty, unexplained gaps are marked, and detection waits until the
  unit is certain.

### How it was verified

| Check | Result |
|---|---|
| Unit and integration tests | 431 pass: 224 processor, 75 Worker, 117 web, 15 shared |
| Browser tests against all three services and a production build | 20 pass |
| Accuracy on 720 generated drawings that were not used for tuning | See below |
| 36 awkward files, 35 from the ezdxf test suite | None crash, no false walls |
| 100,000 random lines | Drawing after 13 s, plan after 19 s, then 60 frames per second |

Accuracy on 40 random plans, each drawn in 18 styles (`uv run python -m evaluation --plans 40 --first 1001`):

| Found correctly | Recall | Precision | Weakest style |
|---|---|---|---|
| Walls (by length) | 99.9 % | 100.0 % | 98.7 / 99.8 %: everything on one layer, plain lines |
| External or internal | 99.5 % | 99.5 % | 96.8 %: the same |
| Doors, windows, passages | 99.6 % | 99.8 % | 96.5 / 98.3 %: the same |
| Rooms | 98.6 % | 99.5 % | 88.1 / 94.9 %: the same |
| Columns | 96.2 % | 100.0 % | 86.2 / 100.0 %: layers without helpful names |
| Stairs, room names, door swings | 100.0 % | 100.0 % | |

**Read these numbers with care.** The plans come from our own generator, so they contain only the ways of
drawing that we thought of. They show that the method works and guard against regressions. They do not
predict the result on a student's drawing.

### Not verified

- **No real student or office plans.** This is the most useful thing to add. A handful is enough to start:
  correcting their plans by hand gives the answers to measure against.
- **The AI service was only tested against a stand-in.** No request has been sent to DeepSeek, so the
  quality of its answers is unknown.
- Nothing has been deployed, and only Chromium was tested. The phone layout was tested in a small window,
  not on a phone.

### Known limits

- Curved walls are not detected. They are reported where they are recognised, and can be drawn as straight
  pieces.
- One floor per file. Several plans side by side end up in one plan.
- Stairs are only an outline, and a rectangular column can be moved but not resized: draw it again.
- Undo ends when the page is closed. Only the current version of a plan is kept.
- Furniture is recognised to keep it out of the walls, but it is not part of the plan.

## Phase 1: CAD foundation

### What works

- **Upload** of ASCII and binary DXF up to 50 MB, checked in the browser and again on the server. DWG
  and other files are refused with an explanation.
- **Parsing** in an isolated process, with a time, memory and size limit, automatic retries for
  temporary failures and a clear message for permanent ones.
- **Drawing IR** with layers, blocks, dimensions, texts, hatches and curves in original coordinates.
- **Unit detection** that asks when the file is unclear.
- **Drafting checks**: duplicates, overlaps, gaps, open and self-crossing outlines, invalid and
  unsupported content, each with its place in the drawing.
- **Web app**: project list, upload with progress, processing status and log, and a 2D workspace with
  layers, selection, measurements, unit confirmation, located problems and downloads. Usable on a phone.
- **Isolation between users** through guest sessions.

### How it was verified

| Check | Result |
|---|---|
| Unit and integration tests | 264 pass: 146 processor, 46 Worker, 57 web, 15 shared |
| Browser tests against all three services and a production build | 10 pass |
| Display compared by eye with ezdxf's own renderer, on 7 files | Geometry agrees, including bulges, mirrored and stretched blocks, ellipses and hatch holes |
| 36 awkward files, 35 from the ezdxf test suite | 27 give a drawing, 9 without geometry give a clear error, none crash |
| 240,000 objects, 19.5 MB | Parsed in about 15 to 23 s, opened in 3.5 s |
| Setup from a clean clone | Works as described in the README |
| Processor container | Builds, runs without root, parses both a small and the 240,000-object file. Built with one extra line for the test machine's proxy certificate |

### Not verified

- Nothing has been deployed. The Worker ran against local versions of D1, R2 and Queues.
- Tested in Chromium only.

### Known limits

- Guest sessions only: clearing cookies loses access to projects. **Accounts and rate limiting are needed
  before a public launch.**
- A replaced drawing stays in storage until its project is deleted. There is no automatic clean-up of
  abandoned guest projects.
- Only model space is read. Paper-space layouts and external references are not.
- Line types, line weights and fonts are not reproduced. Text uses one font, so its width differs a little
  from AutoCAD. Mirrored text is shown readable. Patterned hatches appear as a tint, and notes with
  several columns as one long column.
- One object far away from the plan makes "Show everything" zoom out too far.
- The Worker test log shows "Network connection lost" twice for the two tests that interrupt an upload. A
  minimal script without our code logs the same, so it appears to come from the local storage simulator.

## Decisions needed

1. Sign-in: which identity provider, and whether guests stay possible.
2. Where to host the web app: OpenNext on Workers, or Vercel.
3. DWG: the licence of the ODA converter for a commercial service (see the
   [plan](implementation-plan.md#risks)).
4. The product name.
5. AI service: a DeepSeek key for a first live test, or another provider. Without one, unclear layer names are
   left to the user.
