# Progress

| Phase | Status |
|---|---|
| 1 CAD foundation | **Done**, 23 December 2026 |
| 2 Architectural detection | Not started |
| 3 3D generation | Not started |
| 4 3D viewer | Not started |
| 5 Export | Not started |
| 6 Advanced features, including DWG | Not started |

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

- **No real student or office plans.** The samples are generated, and the other files are test files of
  CAD libraries. Real plans are the most useful thing to add before Phase 2.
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

### Decisions needed

1. Sign-in: which identity provider, and whether guests stay possible.
2. Where to host the web app: OpenNext on Workers, or Vercel.
3. DWG: the licence of the ODA converter for a commercial service (see the
   [plan](implementation-plan.md#risks)).
4. The product name.
