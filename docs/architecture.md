# Architecture

Converts 2D CAD floor plans into editable 3D models that open in SketchUp.

The governing rule: **AI interprets, deterministic code builds.** A language model may label what a
piece of linework *is*. It never produces a vertex that ends up in a model. Every coordinate in an
export must be traceable to a DXF entity or to a value a person typed.

## System overview

There are two setups with the same code of the web app, the API and the CAD engine ([Deployment](deploy.md)). The free one needs no
paid plan, and is what `wrangler.jsonc` describes (D29):

```
 Browser ── same origin ──► Cloudflare Worker "planform"
   │                          │  static files: apps/web, exported by Next.js, and the CAD engine
   │                          ▼  /api/*
   │                        Durable Object "Backend": apps/worker
   │                          │  its database: source files, IR, plans, 3D models
   │                          │  D1: users, projects, drawings, jobs
   │   WebSocket: "a task"    │  runs the jobs
   │ ◄────────────────────────┘
   ▼
 services/cad-processor/app as WebAssembly in a Web Worker of the page
   stateless: bytes in → checked JSON or 3D files out
```

The one with a container is for many users, and is in `wrangler.container.jsonc` (D28):

```
 Browser ── same origin ──► Cloudflare Worker "planform-container"
                              │  static files: apps/web
                              │  /api/*: apps/worker
                              │     D1: users, projects, drawings, jobs
                              │     R2: source files, IR, plans, 3D models
                              ▼
                    Cloudflare Queue (with a second one for dead letters)
                              ▼
                    the same Worker as queue consumer
                              │  HMAC-signed HTTP, streamed body
                              ▼
           services/cad-processor (Python container, no internet access)
             stateless: bytes in → checked JSON or 3D files out
```

In both, the server also asks the AI service about unclear layer and block names, if a key is set.
In development, `next dev` serves the web app and passes /api/* on to the Worker of the free setup, and the processor runs
as a program of its own, so that changes in it take effect at once.

| Component | Responsibility | Must not |
|---|---|---|
| `apps/web` | Upload, 2D/3D inspection, correction UI. In the free setup, it also runs the CAD engine, apart from the page | Hold secrets, have a second version of the CAD code |
| `apps/worker` | Sessions, ownership checks, storage, job state, retries, AI calls | Do CPU-heavy CAD work |
| `services/cad-processor` | Parse DXF, diagnose geometry, detect walls and rooms, build 3D models | Know about users, storage keys or AI |
| `packages/shared` | Zod schemas for the IR and every API payload; request-signing contract | Contain runtime I/O |

## Pipeline and where each stage lives

| Stage | Runs in | Output | Phase |
|---|---|---|---|
| 1 Upload + validation | Worker | stored file, D1 job | 1 |
| 2 CAD parsing | Processor | `DrawingIR` JSON | 1 |
| 3 Interpretation | Processor rules first, then Worker → AI for names that are left | `BuildingModel` JSON | 2 |
| 4 Human correction | Web, saved through Worker, checked by the processor | edited `BuildingModel` | 2 |
| 5 Geometry engine | Processor | one closed solid per element | 3 |
| 6 3D editor | Web | parameter edits → stage 5 again | 4 |
| 7 Export | Processor | GLB, DAE and OBJ, made together with stage 5 and stored | 3, 5 |

"Processor" is `services/cad-processor` in both setups, in a container or in the browser.

Each stage reads one document and writes another, so each can be tested on its own with fixture files.

## Decisions

### D1. Zod is the source of truth for schemas; Python mirrors it and is contract-tested
The IR is produced by Python and consumed by TypeScript. `packages/shared` defines it in Zod and
generates `packages/shared/json-schema/*.json`. The Python side has equivalent Pydantic models, and a
Python test validates real parser output against the generated JSON Schema. If either side drifts, a
test fails.

### D2. The processor is stateless and has no storage credentials
The Worker streams the file to the processor and streams the result back into R2. A compromised or
crashed parser therefore cannot reach other users' files. The processor never sees a storage key,
file name or user ID.

### D3. Requests to the processor are HMAC-signed over the body hash
The Worker already computes the SHA-256 of an upload while streaming it to R2. It signs
`timestamp, method, path, body hash`. The processor recomputes the hash, so one mechanism gives
authentication, a replay window and an end-to-end integrity check. The secret never travels.

### D4. Every parse runs in a disposable child process
Uploaded CAD is hostile input: nested blocks can expand exponentially, and malformed files can exhaust
memory. Each parse runs in its own OS process with a wall-clock timeout, an address-space limit and an
entity limit, and with no secrets in its environment. A bad file kills only its own process.

This contains crashes and resource exhaustion. It is not a sandbox against code execution inside the
parser: the child shares the container's file system. The container has no access to the internet (D28).

### D5. Parsing never moves a coordinate
Duplicates, gaps, overlaps and open outlines are *reported*, with entity IDs and locations, and
duplicates are *flagged*. Nothing is snapped or merged at this stage. Closing a 3 mm gap is an
interpretation; it belongs to wall detection (Phase 2), where it can be shown to the user and undone.

### D6. Inserts are kept and also expanded
A block insert (often a door or window) is emitted as an `insert` entity with its name, transform and
attributes, and its contents are emitted as ordinary world-coordinate entities that point to it with
`parent`. Detection needs the semantics; preview and geometry need the coordinates. The entity limit
bounds the expansion.

### D7. Units are never silently assumed
`$INSUNITS` is often missing or left at a template default. The IR records the unit, where it came
from, and whether a person must confirm it. The confirmed unit is stored next to the drawing, not
baked into coordinates, so changing it never needs a re-parse.

### D8. Sessions without accounts, for now
There is no sign-in yet. The Worker issues each browser a random 256-bit session token (HttpOnly
cookie, stored only as a hash) that owns its projects, and every read and write is checked against
that owner. This gives real isolation between users without locking in an identity provider. The
limits: clearing cookies loses access, and there is no cross-device use.

As anyone can be a guest any number of times, limits per user do not protect what is shared. New sessions, uploads
and jobs are therefore also limited for each network address (60 in a minute; IPv6 addresses count by their /64
network), and all uploaded drawings together have a limit. Accounts are still needed before many people depend on their projects.

### D9. The API is same-origin
The browser only calls `/api/*` on the web origin. In production, the same Worker serves both (D28). In development,
Next.js rewrites the address to the Worker. There is no CORS surface, and the session cookie stays `SameSite=Lax`.

In development, Next.js holds the whole body of a rewritten request in memory and cuts it off at 10 MB unless
`proxyClientMaxBodySize` is raised, which `next.config.ts` does.

### D10. The 2D preview uses Canvas 2D, not Three.js
Plans are flat linework with text. Canvas 2D gives exact line widths and text, and double-precision
pan and zoom. Three.js is only used for the 3D view (D20).

### D11. In detection, the AI names layers and blocks, and nothing else
The rules know layer names in several languages, but not an office's own codes. That is the one question
about a drawing that a language model answers better than geometry can, so it is the only one it gets: names
and counts go out, roles from a fixed list come back. It never sees or returns a coordinate, an ID or a
dimension. The other use of the AI is to understand what a person asks for in words (D26). What the
user says about a name wins over the name itself, and the name wins over the AI. Detection works without
a key, and a failing or nonsensical AI answer cannot fail a job. See [API](api.md#ai-service).

### D12. What is not in the drawing is null
A wall drawn as a single line has no thickness, and a floor plan shows no heights. The model holds null for
these until a person fills them in, and the interface says so. Search ranges such as "a wall is 40 to
650 mm thick" limit what is considered, but never become a value.

### D13. The model holds decisions, the resolution what follows from them
The `BuildingModel` stores centre lines, thicknesses, and openings by their distance along a wall. Joined
wall corners, the shape and area of rooms, and which walls are external are computed from it as a
`Resolution`. Only the processor computes it, again after every save, so the plan on screen and the
later 3D model come from the same code. While a wall is dragged, the browser draws a simple band and
takes the exact corners from the next answer.

### D14. Edits are saved as whole models with a revision
Every save sends the complete model and the revision it is based on, so two windows cannot overwrite each
other. Each revision is a new object in R2; the row in D1 moves to it only after it has been written. A
plan is at most a few megabytes, and one format for saving, checking and generating is simpler and safer
than a list of operations. Undo lives in the browser and ends with the page.

### D15. Detecting again replaces the plan
Merging a new detection with manual edits would need guesses about which wall is "the same". Instead,
the interface asks before it replaces a plan that was edited.

### D16. Solids are assembled from exact cells, not with mesh booleans
A wall is a pile of horizontal layers, each covering one area of the plan. The areas are cut into cells
that share their corners exactly, and a face is wherever a filled cell meets an empty one. The surface is
therefore closed by construction. Subtracting door shapes from wall meshes would depend on tolerances and
leave cracks or paper-thin leftovers now and then. Faces in one plane are joined, so the side of a wall is
one face with a hole for each window, which is what a person would draw. See
[Geometry](geometry.md#3d-models).

### D17. Rather no model than a wrong one
Every solid is checked before it is written: closed, facing outwards, properly divided into triangles, and
with the volume that the plan gives. If one fails, the job fails and names the wall and its place. The same holds
for a plan with missing heights or with errors: nothing is filled in to get a result. The interface lists
what is missing before a model can be asked for.

### D18. Every element is its own named object
Each wall, column and floor is a separate solid that shares no space with the others. In the file, they are
grouped by kind and carry the ID they have in the plan. That keeps them editable one by one in SketchUp,
and leads from a 3D object back to its wall. A door or window is a hole, not an object, so its wall also
lists where each one was cut. The 3D view uses that to select them.

### D19. A 3D model belongs to one revision of the plan
Building is a job, and it only reads the plan, so the plan stays editable meanwhile. The result remembers
its revision. In the plan view, the interface says when the 3D model is out of date and offers to create it
again. In the 3D view, a person expects to see what they change, so an existing model is made again after
every saved change. Each revision is tried once: a failure is shown and waits for "Try again" or the next
change. Until the new model is there, the last one stays on screen, marked as out of date if something in the
plan prevents a new one. The first model is always asked for. Only the last model of a drawing is kept.

### D20. The 3D view is plain Three.js and changes nothing by itself
The view shows the GLB file that is also downloaded, and all formats are made from the same solids. It never
calculates geometry: every edit goes into the plan, and the processor builds the result. Selection, undo,
saving and the property panel are the same ones as in the plan view.

React Three Fiber was planned, but not used. The scene comes from a file and has no parts that React could
describe, and the editor's state already lives outside of React. A class that draws only when something has
changed (`apps/web/src/features/solid/viewer.ts`) is smaller, uses no power while nothing happens, and works
like the renderer of the 2D view. Three.js is loaded when the 3D view is opened for the first time.

### D21. All export formats are made together and stored as one file
Every build writes GLB, DAE and OBJ, one after another, into one file. The summary holds the length of each,
and the Worker reads the part that is asked for. So all formats show the same plan as the screen, a model is
replaced in one step, and there is no second kind of job. Writing the files takes about a fifth of the
time that building the solids does.

DAE is the format for SketchUp, because more editions import it than GLB, and because its import joins
triangles in one plane to one face. The plan was to write whole faces instead of triangles. COLLADA can do
that, but several programs leave out faces with holes, which is every wall with a window. SketchUp's own files
would be best, but its library for writing them does not exist for Linux.

### D22. The direction and the steps of a stair are read or asked for, never assumed
An arrow means "up" in one country and "this way" in another, so an arrow alone only gives a suggestion. The number
of steps comes from the lines, and their height from the storey. What is missing stays null (D12). The stair is then
left out of the 3D model instead of stopping it, because the rest of the building does not depend on it.

A stair is one element in the plan and in the viewer, but each flight and landing is a solid of its own in the files.
Steps that share only an edge with the flight next to them would not be a valid solid otherwise.

### D23. A material is set for a kind, and an element can differ
Setting it on every wall would be work for people and would miss walls that are drawn later. So `finishes` in the
building model names the material of each kind, and an element has a material only where it differs. Both refer to a
list of materials by ID, so renaming or recolouring one is a single change, in the page as well as in SketchUp. The fields have
defaults: plans that were stored before still open.

A material is chosen by a person and never guessed from hatches or layer names. There are no textures: their scale and
direction on a wall would have to be set as well, and SketchUp does that better.

### D24. The form and the pitch of a roof are asked for, its slopes are worked out
A floor plan does not show a roof, or only its edge. So the model holds what a person decides: form, pitch, overhang,
thickness, the low side of a single slope, and for each outer wall whether it is a gable (`roof_side`). None of the
sizes has a default (D12). Ridges, hips and valleys follow from the outer walls (D13), so they move along when a wall is
moved, and are shown in the plan before anything is built. The roof is not an element of the plan: like a floor it has
no ID, and the page finds it by its name.

The slopes come from a straight skeleton of our own (`slopes.py`), because gables and corners that are not exact have to
be part of it. No library was measured against it. It is tested against two other definitions of the same surface.

### D25. Furniture: the plan gives place, outline and kind, a person gives the height
What a piece is comes only from the name of its block or layer. A rectangle of 1.8 × 2 m can be a bed or a table, so
without a name it is "other furniture", and size is never used to guess. Which way it faces comes from its lines, such as
the pillows of a bed. Where they leave a doubt it is not known: a chair the wrong way round is worse than a plain block.

Heights are asked for by kind and have no default (D12). A piece without one is left out of the 3D model, and the result
says so. It does not stop the walls from being built. The same holds for drawings with more lines of furniture than can be
sorted out: that furniture is left out and named, so a plan never fails because of it.

The 3D forms are symbols. They divide the outline and the height in fixed shares and never go beyond either. They are not
models of real products, and people who need those can replace each component in SketchUp.

### D26. The AI says which elements and what to do, never a size
A person can say what should change, such as "bedroom doors 90 cm wide". Understanding that is a question of
language, and everything else is not. So the work is split:

1. The Worker reads the numbers from the request itself and gives them names. "1,200" can mean two things in two
   countries, so it is refused before the AI is asked.
2. The AI gets the request, the names of the numbers, and a description of the plan: short names for the elements,
   their kind and size, the rooms beside them, and their place on a scale of 0 to 100. It answers with entries from a
   fixed list of changes. A size can only be one of the named numbers: set to it, larger by it, smaller by it.
3. The Worker checks every entry on its own. One with an unknown element, an unknown key or a written number is
   dropped and counted. The rest is translated to real IDs and amounts.
4. The browser works out the result with the functions that manual edits use (`suggestion.ts`), so the same limits
   hold: a door stays in its wall, a wall takes its neighbours along. What cannot be done is said for each entry.
5. The plan shows the result, deletions included. Nothing is saved until the person accepts all or some of it. That is
   one step to undo, and it goes through the same checks when it is saved as any other change.

So the AI can misunderstand a request, but it cannot invent a dimension, move something by a coordinate, or change a
plan by itself. If something is unclear or a size is missing, it is told to ask back. Adding elements, percentages and
the shape of rooms are not on the list: they would need numbers that nobody wrote.

A suggestion belongs to one revision of the plan, and the answer is 409 when that is not the saved one. Each user can ask
ten times a minute, because every question costs money. That does not stop somebody who starts new guest sessions all the
time, so a public site with a key needs real accounts first (D8).

### D27. A curved wall is one wall with one more number
The centre line of a wall is straight or an arc of up to half a circle. The arc is one number, `bulge`, as in DXF: the
tangent of a quarter of its angle, positive for counter-clockwise. The ends stay what they are, so joints, moving and
saving work as before, and plans from before have the value 0. A list of short straight walls would have needed no
change to the model, but then a person would edit thirty walls, and a window could not be wider than one of them.
Places on a curved wall are measured along its centre line.

Files for SketchUp hold flat faces only. So the footprint has corners on the exact curve, close enough that it is never
more than 2 mm beside it. Everything after that, such as solids, openings and exports, only sees corners. What is
measured, shown and edited is the exact arc. The formulas are in two places that have to agree: `axis.py` in the
processor and `arc.ts` in the shared package, for the browser and the Worker.

Ellipses and free curves are not walls of one arc. They are read as several arcs where that fits.

### D28. One Worker serves everything, and the processor has no internet
The part about the container is about the setup with one. The free setup is in D29.

The web app has no code that must run on a server: every page is the same for everybody, and loads its data from the API.
So it is exported as static files, which the Worker serves without running. That needs one file for all projects, so a
project has the address `/project?id=…`. The ID comes from a link and is put into addresses of the API, so only a UUID is accepted.

The alternatives were Next.js on Workers through an adapter, or a second host. Both are one more thing to run and to keep up to date,
without a use for it today. If pages need a server later, only `next.config.ts` and the address change.

The processor runs in a container that belongs to the Worker (`CadProcessor` in `apps/worker/src/container.ts`):

- **No way out.** It reads files from strangers, and everything it needs comes with the request, so its access to the
  internet is turned off. It has no public address either.
- **One for everybody**, with two jobs at a time, as many as the queue runs. More of them would cost more, and the queue
  already lets jobs wait.
- **Asleep when not used.** It is paid for by time. It starts with the first job and stops after five minutes without one.
- **Replaced after an update.** Cloudflare lets a container run on with its old image, so the class remembers the
  image, and starts the container anew when the image has changed.

The Wrangler files hold the settings for production, and `.dev.vars` what differs in development. This way, a forgotten setting
is the strict one.

### D29. In the free setup, the browser of the user is the CAD processor
Containers need a paid plan, R2 needs a way to pay, and a Worker on the free plan may compute for 10 milliseconds per request. That is
too little for CAD in any language. The browser of the user has the time and the memory, and
[Pyodide](https://pyodide.org) runs Python there, with the same libraries. So the engine is **the same Python code**, not a second one
in TypeScript that would slowly drift away from the first.

- **Same versions.** `uv.lock` holds the versions of NumPy, Shapely, Pydantic and fontTools that Pyodide has, so the tests of the
  processor cover what runs in the browser. `apps/web/scripts/build-engine.mts` stops when they differ. It downloads the engine
  once, checks every file against its hash, and puts all of it (23 MB) next to the web app. Nothing comes from another
  server while the app is used.
- **The server stays in charge.** It decides what is done and when, holds the files, and checks each answer against the same schemas and
  hashes as in the other setup. What a user could change by tampering with the engine is only their own projects, which
  they can edit anyway.
- **Isolated from the page.** The engine runs in a Web Worker. If it takes too long or runs out of memory, that is ended, and the next task
  gets a new one. A drawing is read by its owner's browser only, inside of the sandbox for WebAssembly.
- **A WebSocket says that there is work**, and ordinary requests carry the data. A task belongs to one user, and nobody else can
  get or answer it.
- **Jobs wait for their user.** Without an open page nothing is processed. When the page is closed in the middle, the job starts again as
  soon as the user is back, at most four times. The interface says that the tab has to stay open.

The API runs in one **Durable Object**. On the free plan it may compute for 30 seconds per request, and its database holds the files,
in pieces of 1 MB. The free plan allows 1 GB for each object, so uploads end at 800 MB for everybody together. It also runs the jobs. A
queue was tried first and removed: jobs that waited for browsers that were gone took all of its places, and other users had to wait
for them.

The price is that large drawings take up to twice as long as in the container, that the first visit loads the engine, and that the tab
has to stay open. For a few users that is a good exchange. For many it is not: one object answers all requests and holds all files.

## Trust boundaries

1. **Browser → Worker.** Session cookie, Origin check on writes, Zod-validated bodies, ownership check
   in every query. Unowned and missing resources both return 404.
2. **Upload → storage.** Extension, declared and actual size, and leading bytes are checked before a
   file is kept. The object key is generated; the user's file name is only ever metadata.
3. **Worker → processor.** Signed (D3). Error bodies are `{code, message}`, never a traceback. In the free setup, the way goes through
   the session of the user, and every answer counts as untrusted input: size, schema and hash are checked before it is stored (D29).
4. **CAD file → parser.** Isolated, in a process of its own (D4) or in the sandbox of the browser (D29).
5. **AI → pipeline.** The key is a Worker secret. Names of layers and rooms come from an uploaded file, so they
   could try to instruct the model. In detection, the worst they can achieve is a wrong role for a layer: the answer is
   checked against the schema and the list of names that were asked, and nothing else in it is used (D11). In editing,
   it is a suggestion that nobody asked for. It can only be one from the fixed list, and the person sees it before it
   takes effect (D26). A question of the AI is shown as plain text.
6. **Edited plan → storage.** Checked against the schema in the Worker, and for consistency in the
   processor. The resolution that a browser sends along would be ignored; it is always computed.

## Job lifecycle

```
queued ──► processing ──► succeeded
  ▲            │
  └─ retry ────┤  (transient: processor unreachable or closed, busy, 5xx)
               └────────► failed   (permanent: invalid file, too complex, timed out; or retries used up)
```

Permanent failures are not retried. Transient ones are, after 5, 20 and 60 seconds. With a container this is done by the queue.
Messages that still fail land in the dead-letter queue, whose consumer marks the job failed so no job hangs. In the free setup
the Durable Object does it. If it is restarted, it takes up unfinished jobs when their user connects. Every
transition is written to `job_events`.

## Deployment

One Worker with what belongs to it, in one Cloudflare account. See [Deployment](deploy.md) for the steps, the costs and the
limits of both setups.
