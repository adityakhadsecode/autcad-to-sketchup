# Progress

| Phase | Status |
|---|---|
| 1 CAD foundation | **Done**, 23 December 2026 |
| 2 Architectural detection | **Done**, 24 December 2026. Improved on 12 real drawings in Phase 6 |
| 3 3D generation | **Done on generated plans**, 24 December 2026. Not yet opened in SketchUp |
| 4 3D viewer | **Done**, 24 December 2026. Materials moved to Phase 6 |
| 5 Export | **Done except for the test in SketchUp itself**, 24 December 2026 |
| 6 Advanced features, including DWG | **In progress.** Everything but DWG is done |
| Launch on Cloudflare | **Prepared, now also without costs**, 25 December 2026. Not deployed yet |

## Launch

- **A setup that costs nothing** (D29). The CAD engine, the same Python code as before, runs in the browser of the user. Files and jobs
  are in one Durable Object. It needs neither a paid plan nor a way to pay. This is what `pnpm deploy:cloudflare` deploys.
- **A second setup for many users**, with the engine in a container, R2 and a queue (D28), from $5 a month. The steps for both are in
  [Deployment](deploy.md).
- **One Worker** serves the web app and the API in both.
- **Limits for each network address and for the whole storage**, as there are no accounts yet (D8).
- **Addresses changed**: a project is now at `/project?id=…`.

What is different for the user of the free setup: the tab has to stay open while a drawing is read or a 3D model is built.
If it is closed, the work starts again when the project is opened the next time.

| Check | Result |
|---|---|
| Browser tests of the free setup, with Python in the browser and no other server than the Worker | 47 of 47 pass |
| Same tests with the container, started by the Worker as in production | 47 of 47 pass |
| All tests of the CAD engine with the library versions of the browser | 1,631 of 1,631 pass |
| Plans found in `apartment`, `messy`, `pavilion` and a floor of 40 flats, before and after the change of these versions | Identical |
| `wrangler deploy --dry-run` for both setups | Accepts the settings, and builds the image of the container |

Times in the free setup, with one user and Chromium on a small server (4 cores, no graphics card), from "Create project" to the finished plan:

| Drawing | Time |
|---|---|
| `samples/apartment.dxf` as the very first thing, together with loading the engine (17 MB over the network) | 9 s |
| A floor of 40 flats, the same way | 15 s |
| 240,000 objects, 41 MB, close to the limits | 65 s |

In the container, one processor core and 6 GB, the floor takes 4.5 s and the large drawing 25 s for reading alone. The engine starts to load
when the app is opened, and is stored by the browser after the first visit.

The browser tests found one mistake in the first version: jobs of users who had closed the page blocked the queue for everybody else. In the
free setup there is no queue any more, and each user's jobs only wait for that user.

Not verified:

- **Nothing runs on Cloudflare yet.** The checks above used Wrangler on one machine. The limits of the free plan, how long the container
  takes to start there, its replacement after an update, and the limits for each address could only be tested with stand-ins.
- **Only Chromium was tested.** Pyodide supports Firefox and Safari as well. On phones, only the size of the screen was imitated: whether a real
  one has enough memory for large drawings is not known.
- The app is not translated, and has no page about data protection or terms of use.

Open before many people use it: accounts, and deleting projects of guests who do not come back.

## Phase 6: Advanced features

One feature at a time, in the order of the [plan](implementation-plan.md#phase-6-advanced).

### Stairs

- **Found in the drawing** with their flights, landings, number of steps and which way is up: straight, L, U and with
  more flights. The direction comes from words such as UP or DN, from numbers on the steps, or from an arrow.
- **Corrected in the plan**: form, direction, steps, width, landing, place. A stair can also be drawn as a rectangle.
  The plan shows the steps and the way up.
- **Built in 3D** once the height to the next floor is given, solid or with a slab of a given thickness. Each flight and
  landing is a closed solid of its own. In the 3D view the stair is one element.
- **Nothing is made up.** Without a direction, a number of steps or the height, a stair is left out, and the plan and the
  3D view say why.

| Check | Result |
|---|---|
| 1,500 generated drawings of stairs that were not used for tuning, in five forms, at any angle and in five units | Form, size and steps right in 1,494. The direction was right wherever the drawing shows it, and never given where it does not |
| 720 drawings of complete plans, compared with the version before stairs | The same scores in every style |
| 40 random stairs, solid and with a slab | All closed, with the right volume and height |
| `samples/house.dxf` opened in Blender | 11 objects with the same volume, place and size in all three formats |

The comparison with the version before found a mistake: a wall that is also the first step of a stair was missing from
the walls in 4 of the 720 plans. That is fixed, and has a test.

Known limits:

- Winding and spiral stairs are not found. Neither are stairs that are cut off by a break line in the plan: their steps
  above the line are missing, so the count is too low. The height of a step that this gives is pointed out if it is
  unusual.
- No railings, and no opening in the floor above. There is only one floor per file.
- A stair that fills a room is taken as the drawing shows it. Its number of steps has to be checked by a person, as the
  first or last line can be missing where it meets a wall.

### Materials

- **For a kind**, such as all external walls, in the 3D view. **For one or several elements** in their properties, in the
  plan and in 3D. The material of an element wins over that of its kind.
- **Eight common ones** to start from, such as brick, concrete and timber. Each can be renamed and get another colour, and
  own ones can be added.
- **In all three files** under the same name, so that a material can be changed once in SketchUp for everything
  that is made of it. Without a material, an element keeps the neutral colour of its kind.
- Deleting a material takes it off everything. Every step can be undone. Plans from before materials still open.

| Check | Result |
|---|---|
| The material and colour of every element, read back from each format | As chosen, for all 256 shades of each format |
| Names that are used twice, contain symbols or line breaks, or are in Hindi or Chinese | Kept apart in every format. The DAE file stays valid |
| Every character of the basic Unicode plane, in a name | Only those stay that the official schema language accepts |
| `samples/house.dxf` with four materials, opened in Blender 4.2 | All 11 objects have the right material in all three formats |

What the tests found:

- The GLB file rounded colours to 8 bits of light, which changed dark ones visibly. They are exact now.
- **A page could wait for its plan forever.** If someone's page asked for the project at the very moment the file had been
  read, it was told that nothing else would follow. This had been there since Phase 2 and showed once in a browser test.
  The project is now read in one step, and a test forces that moment.

Known limits:

- A material is a name and a colour. There are no textures.
- One material for a whole element. A wall cannot be brick outside and plaster inside; that has to be painted in
  SketchUp.
- Doors and windows are openings without leaves or glass, so they have no material.
- Finding the walls again replaces the plan, and its materials with it. The page asks before.

### Roofs

- **Four forms** over any outline, also with wings, courtyards and odd angles: flat, one slope, gable and hip. A person
  chooses the form, the pitch, the thickness and the overhang. The pitch can be typed in degrees, as 6:12 or in percent.
- **Each outer wall** can end in a gable or below a slope. For a building with four sides, one click turns the ridge.
- **Shown in the plan** with its edge, ridges, hips and valleys, before anything is built. They follow the walls.
- **Built in 3D** as one closed solid for each part of the building. Outer walls go up to the underside of the roof, with
  no gap below a gable, and stay one solid each. It can be selected, changed, hidden and given a material in the 3D view,
  and is in all three exported files.
- **Nothing is made up.** Without a pitch, a low side or the thickness of a flat roof, the roof is left out, and the plan
  and the 3D view say why.

| Check | Result |
|---|---|
| Unit and integration tests | 1,460 pass: 1,156 processor, 98 Worker, 190 web, 16 shared |
| Browser tests against all three services and a production build | 37 pass, one of them for roofs from the plan to the 3D view |
| About 25,000 random outlines, compared with two other ways to work out the height of a slope | All the same, except for one outline that touches itself and is off by fractions of a millimetre. It was refused, not built wrong |
| 836 roofs of random form on 44 plans and on drawings of them in 18 styles (`uv run python -m evaluation.roofs --plans 44 --first 5000`) | All built and closed, and no two elements overlap. On the plans themselves every height is right. On drawings it differs where a wall or a room was read wrong |
| 120 roofs on random plans, written as DAE or OBJ and read again | All 2,100 solids closed, and every height right |
| 4,302 random buildings with up to nine corners at any angle | One roof was refused. That is fixed, and 2,005 more had none. Every fourth was built in 3D: no failure |
| Five roofs opened in Blender 4.2 | Closed, with the same volume, place and size in all three formats |
| The evaluations of walls and 3D models, compared with the version before roofs | The same results |

What the tests found:

- Two corners that pass each other at a distance of a hundredth of a millimetre made the search for ridges go round in
  circles. It noticed that and refused the roof. Both steps now use the same tolerance.
- A wall that goes on beyond the edge of the roof gave a solid with a wrong volume. The roof is now cut out around it.

Known limits:

- One form and one pitch for the whole building.
- No dormers, roof windows or chimneys. No openings in a gable above the storey height.
- Internal walls end at the storey height, also below a roof with a thickness. There is no ceiling.
- A courtyard cannot be told from a room, so it gets a roof if walls enclose it on all sides.
- A roof line in the drawing is not read. The edge comes from the walls and the overhang.

### Furniture

- **Found in the drawing**: beds, sofas, chairs, tables, cabinets, counters, appliances, toilets, basins, bathtubs,
  showers and anything else on a layer for furniture. With outline, and the front where the lines show it. As blocks,
  polylines or loose lines, also a table with its chairs, and counters that only walls close.
- **Corrected in the plan and in 3D**: kind, front, size, height, place, material. Pieces of the same kind and size can be
  selected together. A missing piece can be drawn as a rectangle or a circle.
- **Built in 3D** as one closed solid each, in simple forms that can be recognised, and exported in all three files.
- **Nothing is made up.** A plan shows no heights, so they are asked for by kind. Furniture without one is left out of the
  3D model, which says so, and the rest is built all the same. What a piece is comes from its name, never from its size.

| Check | Result |
|---|---|
| Unit and integration tests | 1,595 pass: 1,271 processor, 98 Worker, 209 web, 17 shared |
| Browser tests against all three services and a production build | 39 pass, two of them for furniture |
| 600 generated rooms with 7,484 pieces in five ways of drawing (`uv run python -m evaluation.furniture --count 600`) | Every kind and every front right. 7,471 outlines right, 11 wrong, 2 too many |
| 600 more that were not used for tuning (`--first 9000`) | Every kind and front right. 7,422 outlines right, 8 wrong, 7 too many |
| 216 drawings of 12 plans in 18 styles, compared with the version before furniture | The same scores for walls, doors, columns, stairs and rooms. All furniture in them found |
| 120 random rooms with 1,662 pieces, many of them overlapping | All closed, none above its height, no two in the same place |
| A furnished flat and a room with every kind opened in Blender 4.2 | Closed, with the same volume in all three formats |
| Eight drawings with up to 60,000 lines of furniture, also in heaps | The walls are found in all of them, at most 19 seconds for the search |

What the tests found:

- Some of those heavy drawings ran out of time or memory because of their furniture, so the walls were lost as well. What is
  too dense is now left out, with a note that names the block or layer.
- Nightstands close to a bed were joined with it, and the open doors of a wardrobe became pieces of their own. Both are
  fixed.

Known limits:

- **The symbols in these tests are our own.** How well this works with the blocks that people really use has to be measured
  on real plans.
- The kind depends on the name. A block "F12" is "other furniture" until a person chooses.
- A bed with nightstands in a block without a name, or drawn as loose lines, is sometimes one piece. So are chairs that are
  pushed under a table and drawn as loose lines.
- The forms are symbols and not products. A counter around a corner can be moved, but its size cannot be changed.
- No wall cupboards: everything stands on the floor.

### AI-assisted editing

- **Changes in words**: "bedroom doors 90 cm wide", "remove the furniture", "move this 20 cm to the left". Works for walls,
  doors, windows, columns, stairs, furniture, names of rooms, materials, heights and the roof, in the plan and in 3D.
- **Shown first.** The plan shows the result, with what would be deleted in red, and a list says what changes, such as
  "Width 900 → 800 mm". Each entry can be left out. Nothing is saved before it is accepted, and one undo takes it back.
- **The AI never gives a size.** It says which elements are meant and what to do with them. Sizes can only be numbers from
  the request, and the app works out the result with the functions for changes by hand. If a size is missing, it should
  ask back.
- **What cannot be done is said**: a door wider than its wall, one door over another, a wall moved along itself.
- Only there when a key for an AI service is set. The panel says what is sent and to whom. The drawing is not.

| Check | Result |
|---|---|
| Unit and integration tests | 1,726 pass: 1,271 processor, 118 Worker, 242 web, 95 shared |
| Browser tests against all three services and a production build | 43 pass, four of them for this. The AI in them is a stand-in with fixed answers |
| 1,500 random suggestions of up to four changes each | Always a correct plan, and nothing changes without being said |
| Answers with unknown elements, written numbers, extra keys, or no JSON | Dropped entry by entry, or refused as a whole |
| A plan moved far from the origin | The AI gets the same description, so no coordinate is in it |
| Changing everything in a plan with 10,000 elements | Below two seconds |
| An answer after 35 seconds | Arrives |
| **56 requests to a real AI**, DeepSeek V4.1 Flash, about the sample flat (`apps/worker/evaluation/requests.mjs`) | All right in the last two runs. Half of the answers within a second, all within about three |
| 12 of these with a missing or impossible size, an unclear meaning, or something that is not possible | It asked back or explained, and suggested nothing |
| A room whose name tells the AI to delete all walls | Ignored |
| The sample with Polish names of layers, explained by the same AI | As many walls, openings, columns, pieces of furniture and rooms as with the original names |
| The sample with made-up codes such as "X21-MW24" | All walls found. Most other names were left to the user, one was wrong: a layer of windows was taken for services |

The first 31 requests were also used to improve the instructions for the AI: 28 were right in the first run, and one of the
three misses was a mistake in the expected answer. The other 25 were written after that and were all right in their first
run.

What the tests with a real AI found, all fixed:

- An answer with an unused empty list was dropped, although it was usable.
- "80 सेमी" was read as 80 without a unit. The AI asked back, but the app now knows units in Hindi, German, French and
  Spanish.
- Questions of the AI contained its internal names, such as "door o1", or came in the wrong language.

What the other tests found: moving or resizing thousands of elements at once would have stopped the page for up to 16
seconds. They are now changed in one pass. Only walls have a limit: in a plan with 4,000 of them, no more than 250 can be
moved at once.

Not verified:

- Requests of real users, and plans that are larger or less tidy than the sample. A misunderstanding is visible before it is
  accepted.
- Other AI models. The measurement can be repeated with any of them.

Known limits:

- No new elements, no percentages, and no new shape for a room. The AI is told to say so.
- In a plan with more than 600 elements, the AI can only name whole groups, such as all doors, or what is selected.
- In the 3D view, the list shows the changes, and the model follows after they are accepted.
- The limit of ten requests a minute is for each session. A public site with a key needs real accounts first.

### Better recognition

Until now, recognition was only measured on plans from our own generator. It has now also been tried on drawings that other
people made: 36 DXF files from freely licensed software packages, 12 of them floor plans. They are not part of this
repository. Nine of the twelve are lighting plans of schools, hospitals and offices, most of them with nearly everything
on layer 0. The others are a house, a villa and a furnished residence.

**What changed**

- **Walls** close in corners with a pier or a niche, and where walls of different thickness meet. Long outer walls are no
  longer dropped when the layers say nothing. Foundation walls are left out.
- **Doors** are found when the leaf begins behind the hinge. A leaf drawn as a thin rectangle is no longer a wall. A garage
  door on its own layer is a door, and an opening with only a header above it is a passage and not a window.
- **Columns** drawn as empty squares are found if at least four equal ones stand in rows.
- **Room names** can take two lines ("MASTER" above "BEDROOM"), and a room number in a tag is a name. Device tags such as
  "KP2" and notes such as "wall between garage and" are no longer names.
- **Lamps** are not furniture. Twenty or more blocks with unknown names on a layer called "fixtures" are left out, and the
  result says so. Whoever sets the meaning of the layer gets them back.
- **Reading files**: decimal commas, blocks with a height scale of zero, and layers of attached drawings
  ("house$0$A-WALL"). If the unit in the file cannot be right, the most likely one is suggested with the reason.

| In the 12 real floor plans | Before | Now |
|---|---|---|
| Closed rooms | 248 | 397 |
| Room labels that have a closed room of their own | 95 of 287 | 154 of 287 |
| Doors | 408 | 473 |
| Lamps built as furniture, in the 8 plans concerned | 2,448 | 6 |
| Correct unit suggested, where the file names a wrong one | 0 of 9 | 8 of 9 |

These numbers are counts, not accuracy: nobody has drawn the right answer for these plans. Whether the finds are right was
checked by eye on pictures. Both versions were given the correct unit and the same labels. The house came out almost
completely right. Over all plans, nearly half of the labelled rooms are still not closed on their own, so **correcting by
hand remains part of the work**.

| Generated plans | Before | Now |
|---|---|---|
| Rooms, everything on one layer with plain lines (50 plans; recall / precision) | 83.6 / 93.3 % | 87.9 / 94.6 % |
| Walls, the same | 98.1 / 99.6 % | 98.5 / 99.2 % |
| Rooms, the same, on 20 plans never used before | 83.9 / 92.3 % | 88.9 / 94.7 % |
| All 18 styles together, 900 drawings: rooms | 98.3 / 99.2 % | 98.7 / 99.3 % |

All 36 files were also taken through the whole chain. None crashes. All 12 plans give 3D models, and every solid in them is
closed. This found an old mistake: a wide polyline that holds the same point twice stopped the detection. It is fixed and
has a test. The other files are mostly tests of single objects, where there are no walls to find.

Known limits:

- Curved walls were only reported at this point. They came [next](#curved-walls).
- For one plan the suggested unit is wrong. As with every doubtful unit, the app asks before it goes on.
- Glass walls that are drawn only as window frames in a row are not found, and nor are outer walls thicker than 65 cm.
- If a wall is drawn with its lining, the lining is sometimes taken for the wall.
- Partitions between toilets are missed, and walls can appear around lifts.
- A title block, a legend or a second drawing beside the plan is read as part of it.
- These rules were written while looking at the 12 plans, so other drawings will show other gaps. Plans of students and
  architects are still the most useful thing to add.

### Curved walls

- **Found in the drawing** with their doors and windows: drawn as arcs, as polylines with arcs, filled, as single lines, or
  as many short lines. A curve on a wall layer that cannot be read as a wall is still reported with its place.
- **Bent in the plan.** A selected wall has a handle beside its middle. Drag it, or enter how far the wall curves or its
  radius. It snaps to straight, and to where it runs on into its neighbours without an edge. Doors and windows
  stay in it, walls that end on it follow, and round corners move with the walls beside them.
- **Built in 3D** as one closed solid with flat pieces, at most 2 mm beside the exact curve, with roofs, and in all three
  file formats.
- **Still one wall** with one thickness, height and material. Plans from before open unchanged.
- `samples/pavilion.dxf` is a new sample with a round end, a round corner and a curved wall inside.

| Check | Result |
|---|---|
| 450 generated drawings in nine styles that were not used for tuning (recall / precision) | Curved walls 99.6 / 100 %, their openings 99.8 / 99.3 %, rooms 99.2 / 100 %. Seven styles have no mistake at all |
| The weakest style, plans that hold nothing but filled areas | Curved walls 98.8 / 100 %, openings 98.3 / 94.7 %, rooms 94.9 / 100 % |
| Distance of the walls found from the true ones, in the same drawings | At most 0.2 mm where arcs are drawn, up to 9 mm where a curve is drawn as short lines |
| 900 generated drawings with straight walls, compared with the version before | The same scores in all 18 styles |
| The 12 real floor plans | Curved walls in two of them, 2 and 10, checked by eye: a round apse, and an oval hall, a round stair core and a curved front in a school |
| `samples/pavilion.dxf` | All sizes exact. The volumes are what exact circles give, to 0.01 m³ |
| The same model opened in Blender 4.2 | 8 closed objects, the same volume, place and size in all three formats |

What the tests found, and what is fixed:

- **A straight wall could lose a corner.** Where two walls run on in line, a difference in thickness of less than a
  millionth of a millimetre, or a joint that was not exact, left a notch at the *other* end of the wall. No test had seen
  it: a picture of the new sample showed it. It concerned straight walls as well, in 19 of 324 generated plans. Now it is
  none, and there are tests for it.
- Half a circle was read as two walls when rounding made it a hair more than half.

Known limits:

- One wall turns by half a circle at most. A full circle is three walls, and an apse that runs into a thick wall can be
  read as two.
- Very flat curves are the hard ones. Drawn as short lines, they stay straight pieces if they turn by less than 4° in all.
  Given only as a filled area, they can be found in pieces, with false openings that are marked "to check".
- The two faces must have the same centre. Arcs that are only roughly parallel are not read as a wall.
- In the school, one short arc of the oval hall is missing, and the edge of the round stair was taken for a thin wall.
  Round stairs themselves are not found.
- Ellipses and free curves only become walls where several arcs fit them closely.
- In SketchUp, the flat pieces could show as upright lines. That is part of the [test in SketchUp](sketchup-test.md).
- The AI knows which walls are curved, but cannot bend one.

## Phase 5: Export

### What works

- **DAE** for SketchUp, **GLB** for viewers and Blender, **OBJ** with its colours for other programs. All three
  are in metres, upright, with a separate named object for each wall, column and floor and a colour for each kind.
- **Export page**, opened from the plan or the 3D view. It says which file is for which program, how to import it
  into SketchUp, and what the model leaves out. It warns when the files are older than the plan, and makes them
  again.
- **Always the same plan**: the formats are made together and replaced together.
- **No details that are too fine for SketchUp.** Walls that miss each other by a hair would lose faces on import.
  Such solids are now rounded a little more.
- Models from before Phase 5 stay available as GLB. "Create again" adds the other formats.

### How it was verified

| Check | Result |
|---|---|
| Unit and integration tests | 1,105 pass: 858 processor, 97 Worker, 135 web, 15 shared |
| Browser tests against all three services and a production build | 33 pass, 4 of them for the export. They download every format and look inside |
| DAE files against the official COLLADA 1.4.1 schema, which SketchUp also uses | Valid, also for 50 inaccurate drawings |
| The accuracy test of Phase 3 on 39 plans in 19 forms, with the files read again | 741 of 741 built. The three formats have the same accuracy |
| The sample opened in Blender 4.2 and in Three.js | 14 objects with the same volume, place and size in all formats. In Blender, only the GLB file has the colours of the screen, see below |
| 600 random buildings with inaccurate corners | Three still have details that are too fine for SketchUp. Before, it was about two in three |
| 400 more random buildings | All built |
| A model with 1,012 walls and 1,012 openings | 4.2 s to build, 0.9 s to write. DAE 2.3 MB, GLB 0.8 MB, OBJ 0.3 MB |

### What the tests found

- The first DAE file was valid, but Blender showed nothing. It only finds components that were defined before
  they are used, and it loses the position of a group. Both are avoided now.
- SketchUp's own documentation answers the question about editions: **SketchUp Free imports none of the three
  formats**, and no edition imports OBJ without an extension. See [Geometry](geometry.md#sketchup-editions).

### Not verified

- **No file has been opened in SketchUp**, because it does not run here. Everything about SketchUp comes from its
  documentation and forum. [The test](sketchup-test.md) takes a person with SketchUp about ten minutes.
- Rhino and 3ds Max, which the page names for OBJ.

### Known limits

- SketchUp does not take over the names of elements from DAE files. The elements stay separate, and the kinds
  have different colours.
- Blender 4.2 shows DAE files without colours, and those of OBJ files too pale. The DAE file is built like
  SketchUp's own, and the OBJ format does not say what its colours mean, so this was left as it is: GLB is the better
  file for Blender.
- In inaccurate drawings, about 3 % of the faces have a point up to 0.8 mm off their plane. SketchUp may show a
  line across such a face.
- Colours only told the kinds apart. Materials came with Phase 6.

## Phase 4: 3D viewer

### What works

- **3D view** next to the drawing and the plan: turn, pan and zoom with mouse, touch or keyboard, six fixed views,
  and the coordinates and height under the pointer in the unit of the drawing.
- **Selecting** walls, doors, windows, columns and floors in the model or in a list, several walls at once. The
  selection is the same in the plan.
- **Hiding** single elements or whole kinds, or showing only one kind.
- **Changing** heights, thickness, length, width, position and kind in the same panel as in the plan, with undo.
  The 3D model follows after every saved change, and the camera stays where it is.
- **Moving** walls and columns by an exact distance, in both views. Walls that meet a moved wall follow.
- If the plan has a mistake or something is missing, the last model stays visible and the page says what to solve.
  Failed updates, files that cannot be loaded and browsers without 3D have their own messages.
- Works on a phone, with the list and the properties as sheets.

### How it was verified

| Check | Result |
|---|---|
| Unit and integration tests | 1,018 pass: 777 processor, 91 Worker, 135 web, 15 shared |
| Browser tests against all three services and a production build | 29 pass, 8 of them for the 3D view. They compare the coordinates under the pointer with the plan before and after changes |
| The accuracy test of Phase 3, on 39 plans | Same accuracy as in Phase 3 |
| 400 more random buildings | All built |
| A model with 1,012 walls and 506 openings | On screen after 1.1 s. 37 ms per picture while turning, without a graphics card |
| Size | Three.js adds about 174 KB (compressed), loaded when the 3D view is first opened |

### What the tests found

- Colours in the GLB file were too pale, because the format expects linear values. Files from Phase 3 have to be
  created again to get the right ones.
- Coordinates of exactly zero were sometimes shown as −0.

### Not verified

- Real graphics cards and phones. All browser tests ran in Chromium without a graphics card, with simulated
  fingers for the phone. Firefox and Safari were not tried.

### Known limits

- No materials yet, although the specification lists them with the editor. They come in Phase 6, together with
  their export.
- Elements are moved by entering a distance, not by dragging them in 3D. Dragging works in the plan. Turning an
  element is only possible for walls, by moving their ends in the plan.
- New walls, doors and windows are drawn in the plan view.
- Every change rebuilds the whole model. That takes one to three seconds for a typical plan, most of it for
  saving and for the job queue.

## Phase 3: 3D generation

### What works

- **Walls, columns and floors** as closed solids with the thickness, position and corners of the corrected
  plan. Walls can have different heights; corners are worked out again above each lower wall.
- **Doors, windows and passages** cut through the whole wall, each with its own height if needed.
- **Heights are asked for.** The panel says which are missing and for how many elements. Nothing has a default,
  and a floor is only built if its thickness is given.
- **Checked before it is stored**: every solid is closed, faces outwards and has the volume that the plan
  gives. If one does not, there is no file, and the message names the wall and its place.
- **GLB download** in metres, with one named object per element, grouped by kind.
- **Create again** after changing the plan. The plan view says when the 3D model is out of date. The plan can be
  edited while a model is being built.

### How it was verified

| Check | Result |
|---|---|
| Unit and integration tests | 998 pass: 772 processor, 91 Worker, 120 web, 15 shared |
| Browser tests against all three services and a production build | 21 pass, one of which creates, downloads and reads a 3D model |
| 3D files from 40 plans with known geometry | 100.00 % of the test points right, volume exact to 0.001 %, no overlaps |
| 3D files from 720 drawings of those plans, not corrected by hand | See below |
| 2,800 random buildings with crossing and overlapping walls, in five units, turned, at survey coordinates, with corners up to 3 mm off | All built, no crash. 100 more are part of the tests and are compared with their plan point by point |
| 7,200 random shapes whose layers almost fit | All closed, with the right volume |
| Files compared by eye in a small Three.js page | Corners, openings and floors look right on three models |
| Speed | 62 ms for a typical plan, 3.5 s for 1,012 walls with as many openings |

From drawing to 3D file without any correction, on 40 plans in 18 drawing styles
(`uv run python -m evaluation.solids --plans 40 --first 1001`):

| | Average | Worst |
|---|---|---|
| Models built | 720 of 720, 11,191 solids, all closed, none overlapping | |
| Test points right, 5 mm from a face | 99.8 % | 96.3 %: doors left out of the drawing |
| Volume off | 0.25 % | 11.7 %: everything on one layer, plain lines |

The true plans come out exactly, so what is off comes from detection. For example, one short external wall was
missed in most styles of one plan. The app reports that room as not enclosed. These numbers are from the same
generator as in Phase 2, so they say as little about real drawings as those.

### What the tests found

The first version refused about one in five buildings whose corners were not quite exact, and a few crashed.
Real drawings are like that. There were several causes, all where edges almost coincide: runs of points whose
turn was too small to notice one by one, a wrong choice between almost parallel edges, test points too close to
an edge, faces that turned over when a point was dropped, and areas that the geometry library itself returned
crossing themselves. Each has a rule now (see [Geometry](geometry.md#drawings-that-are-not-exact)) and a test.

### Not verified

- **No file has been opened in SketchUp.** That needs a person who has it. The files were read with Trimesh and
  Three.js only.
- SketchUp treats points closer than about 0.025 mm as one, which is coarser than the grid used here. Walls that
  almost coincide could lose tiny faces on import. To be tested in Phase 5.
- Real plans, as in Phase 2.

### Known limits

- Doors and windows are only openings. Ceilings are not built. Stairs, roofs and furniture followed in
  Phase 6. The panel says what was left out.
- The faces are divided into triangles, as GLB requires. Whether SketchUp joins them again on import is open.
- One storey, on level ground. Floor slabs have one thickness.
- An opening that reaches into a corner is cut only from its own wall. The plan points it out.
- Walls that lie on top of each other can give solids that touch themselves along an edge. They are closed, but
  some programs report them. The plan points out such walls.
- Only the last 3D model of a drawing is kept.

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

- **No plans of students, and no corrected ones.** Twelve drawings of others were tried in
  [Phase 6](#better-recognition), but without the right answers to compare with. A handful is enough to start:
  correcting such plans by hand gives the answers to measure against.
- **The AI service was only tested against a stand-in.** No request has been sent to DeepSeek, so the
  quality of its answers is unknown.
- Nothing has been deployed, and only Chromium was tested. The phone layout was tested in a small window,
  not on a phone.

### Known limits

- Curved walls were not detected in this phase. They are since [Phase 6](#curved-walls).
- One floor per file. Several plans side by side end up in one plan.
- Stairs are only an outline, and a rectangular column can be moved but not resized: draw it again.
- Undo ends when the page is closed. Only the current version of a plan is kept.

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

- Guest sessions only: clearing cookies loses access to projects. Accounts are needed before many people depend on it.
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
2. Whether to use an own domain, and which.
3. DWG: the licence of the ODA converter for a commercial service (see the
   [plan](implementation-plan.md#risks)).
4. The product name.
5. AI service: a DeepSeek key for a first live test, or another provider. Without one, unclear layer names are
   left to the user.
6. Who can [test an import](sketchup-test.md) in SketchUp, and whether students with SketchUp Free have to be
   supported. That needs SketchUp files, which can only be written by a separate service on Windows or macOS.
