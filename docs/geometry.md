# Geometry

How a drawing is represented, and what is checked. The schema with field descriptions is
[`packages/shared/src/schemas/ir.ts`](../packages/shared/src/schemas/ir.ts).

## The drawing IR

The intermediate representation is the content of the file's model space, not interpreted. It answers
"what is drawn", never "what does it mean".

- **Coordinates** are 64-bit, in drawing units, in world coordinates, exactly as stored. Nothing is
  snapped, merged, rounded or rescaled.
- **Elevation is dropped.** The IR is a plan. Objects away from Z = 0 are reported (`nonzero_elevation`).
- **Blocks** appear twice: as an `insert` with its name, transform and attributes, and as their contents
  in world coordinates, linked by `parent`. Dimensions work the same way. Draw the contents, read the
  meaning from the container.
- **Curves stay curves** (arc, circle, ellipse, bulge) where the plan projection allows it. Splines, and
  curves tilted out of the plane, become polylines whose error is at most 0.001 of the curve's own size.

### Conventions

| Thing | Convention |
|---|---|
| Arc | Counter-clockwise from `start_angle` to `end_angle`, in degrees |
| Ellipse | Counter-clockwise from `start_param` to `end_param`, in radians of the ellipse parameter, not the angle |
| Bulge | Tangent of a quarter of the arc's angle. Positive: counter-clockwise. 1 is a half circle |
| Closed polyline | `closure: "flag"` has an implied last segment; `"coincident"` repeats the first vertex |
| Hatch | Loops filled with the even-odd rule, per hatch |
| Text in mirrored blocks | Given the rotation and alignment that put readable text in the same box |
| Wrapped notes | `wrap_width` is stored, the line breaks are not: they depend on the font |
| Dimension | `measurement` is the measured geometry. The text shown in the drawing can differ, through typed text (`text_override`) or a scale factor in the dimension style |

## Units

`$INSUNITS` is often missing or a leftover from a template, so a declared unit is checked against the
size of the drawing and the radius of its door swings (quarter-circle arcs). The result is one of:

- declared and plausible: used, and can be changed;
- declared but doubtful, or missing with a clear best fit: suggested, and **has to be confirmed**;
- no evidence: nothing is suggested.

The size ranges used for this (a plan is 2 to 500 m, a door leaf 0.55 to 1.35 m) only ever raise a
question. They never set a dimension. The confirmed unit is stored beside the drawing, so the
coordinates never change with it.

## Tolerances

Computed per drawing and stored in `tolerances`, in drawing units.

| Name | Value | Used for |
|---|---|---|
| `coincidence` | diagonal × 10⁻⁷ | Two points are the same point |
| `gap` | 5 mm. If the unit is not certain: diagonal × 2 × 10⁻⁴ | Two points were probably meant to meet |
| `flattening_ratio` | 0.001 | Largest error of a flattened curve, relative to its size |

## Checks

Checks report and flag. They do not repair, because closing a gap is a decision about the building. It is
made during [detection](#detection), where it can be seen and undone.

| Code | Reported when |
|---|---|
| `duplicate_geometry` | The same geometry occurs again on the same layer. Repeats get `duplicate_of` |
| `overlapping_lines` | Collinear segments on one layer share more than a point |
| `endpoint_gap` | A loose line end stops less than `gap` from another line end |
| `open_outline` | A polyline returns to within `gap` of its start without closing |
| `self_intersecting` | A closed outline crosses itself |
| `invalid_geometry` | Zero length, zero radius or non-finite numbers. Left out |
| `unsupported_entities`, `proprietary_objects`, `external_references` | Content that cannot be shown |
| `file_repaired` | The file broke the DXF rules and was read in recovery mode |
| `units_unconfirmed`, `hidden_layers`, `nonzero_elevation` | Worth knowing |

At most 200 locations are stored per check; `count` is the full number.

## Layer hints

`category_hint` comes from the words in a layer name (AIA codes and common words in several languages)
and nothing else. Ambiguous names get no hint. It is shown as "Probably wall" and is only a starting
point for detection.

## Detection

`services/cad-processor/app/detection` turns the IR into a `BuildingModel`
([schema](../packages/shared/src/schemas/model.ts)). It works in millimetres relative to the middle of the
drawing, and converts back at the end. The same drawing always gives the same result.

1. **Roles.** Every layer and block gets a role such as wall or door: from the user, else from its name,
   else from the AI. Blocks count by their own name first, unless the user said what their layer holds.
2. **Walls as strips** (`strips.py`). Collinear pieces are joined into faces. Two faces at wall distance
   are a candidate; a common distance, length, hatching and nothing in between speak for it. Without a
   layer named after walls, all unexplained lines take part, and the result is marked as uncertain. Closed
   outlines, hatches, wide polylines, cavity walls and plaster lines are handled, and a layer of single
   lines gives walls without a thickness. [Curved walls](#curved-walls) follow the same rules.
3. **Openings** (`marks.py`, `walls.py`). Strips in line are one wall when the gap is explained by a
   crossing wall, column, door swing, block, or window lines. A gap that nothing explains becomes an open
   passage with low confidence.
4. **Joints.** Wall ends move along their own line to the centre line of the wall they touch, so walls
   share exact points. A wall that stops short of the next one by more than the tolerance is left as it
   is and reported.
5. **Columns and room names** (`elements.py`), from their layers and shapes. Empty squares only count as columns when at
   least four equal ones stand in rows. Names on two lines are joined, and tags of devices are left out.
6. **Stairs** (`stairs.py`), see [below](#stairs).
7. **Furniture and sanitary fixtures** (`furniture.py`), see [below](#furniture).

Every element keeps the IDs of the entities it was read from, a confidence and its reasons in words.
Below 0.7 it is shown as "to check".

### Curved walls

Seen from their centre, arcs around the same centre are parallel lines. So `circles.py` measures along the circle and
across it, and the rules for straight walls also find curved ones, with their doors and windows.

1. **Circles.** Arcs whose distance from a common centre is the same all along are sorted by that centre. This compares
   the arcs themselves, because the centre of a flat arc moves a long way when its ends move by a millimetre.
2. **Curves drawn as short lines.** At least four lines on one circle that turn by 4° or more together, each corner by no
   more than 23°. Fewer or sharper corners are a bay window or a polygon, and stay straight.
3. **Joints.** The ends move along the circle to the centre line of the wall that they touch.
4. **One wall turns by half a circle at most.** A full circle becomes three walls of 120°.

A swing of a door is not a wall, and a curve on a wall layer that cannot be read as one is reported with its place.

### Stairs

A flight is a row of parallel lines of the same length at the distance of a tread. Three are enough on a layer
named after stairs, five on any other. A row as wide as two flights is split at the line between them. Then
flights are joined: side by side with a landing across both (U), in line, or around a corner (L), also more than
two. The landing ends at the wall or line behind it. Where there is neither, it is as deep as the flight is wide,
and the stair is marked as uncertain.

**Which way is up** cannot be seen from the lines. In most countries an arrow on a stair points up. In North
America it points to where one walks, with UP or DN next to it. So:

| In the drawing | Result |
|---|---|
| UP, DN and the like in several languages, with or without an arrow, or numbers on the steps | The direction |
| Only an arrow | Up along the arrow, marked as uncertain |
| Neither, or signs that contradict each other | Not known. The user is asked |

### Furniture

Only what is on a layer, or in a block, for furniture or fixtures is looked at.

1. **What belongs together.** A block is one piece. In blocks within blocks, the innermost one whose name says what it is
   counts, or else the outermost. Loose lines are joined where they enclose an area, and shapes within shapes are details.
   Lines that only enclose something together with a wall, such as the front of a counter, are built-in furniture, up to
   1 m deep.
2. **Kind.** From words in six languages in the name of the block, or else of the layer. "Bedside table" is a table, and
   "TABLE_6CHAIRS" a table with chairs around it. Without such a word it is "other". Carpets, lamps and plants are left out.
   So are twenty or more unknown blocks on a layer called just "fixtures", which are lamps in most plans. The result
   says so, and they come back when the user sets the meaning of the layer.
   Layers named "Table", "Lit" or "Bath" can also mean a schedule, lights or a bathroom, so the user is asked.
3. **Outline.** The outer edge of its lines, without doors that are drawn open. Where the lines enclose nothing, it is the
   space that they take up, marked as uncertain.
4. **Front.** For beds, sofas, chairs and toilets. The back has a line along it, for pillows, a backrest or a tank, that
   the other end does not have. If both ends or neither have one, the front is not known.

Lines that touch or cross are counted first, crossing ones six times. Above 200,000 in one drawing, the blocks or layers
with the most are left out, and the report names them.

### Conventions of the model

| Thing | Convention |
|---|---|
| Lengths and coordinates | Drawing units, in the coordinates of the drawing |
| Wall | Centre line from `start` (A on screen) to `end` (B) |
| Curved wall | `bulge` is the tangent of a quarter of the arc's angle, as in DXF. Positive: counter-clockwise from start to end. 0 is straight, 1 or −1 half a circle |
| Opening | `position` is the distance from the start of its wall to the middle of the opening. In a curved wall, this and the width are measured along the centre line |
| Door swing | Hinge at the start or end of the opening; opens to the left or right, seen from start to end |
| Stair | Flights and the landings between them, in the order in which they are walked. A flight goes from the middle of its first line to the middle of its last one |
| Steps of a flight | As many as it has lines: each line is a step up, and the last one leads onto the landing or the next floor |
| Front of a piece of furniture | Direction in degrees from its back to its front, counter-clockwise from the X axis. 270 faces down in the plan |
| Room | A name and a point. Its shape is whatever the walls enclose around that point |
| Null | Not in the drawing, and not yet given by a person |

### Resolution

`app/geometry/plan.py` computes from a model, with Shapely: the footprint of every wall with mitred
corners and clean T-joints, so that footprints touch but never overlap; the rooms between them with their
clear area; whether a wall is external, from which side faces the outside; and what is inconsistent, such
as an opening beyond the end of its wall. It also lists the heights that a 3D model still needs, with the
elements that need them.

Curves become flat pieces with their corners on the exact arc, at most 2 mm beside it and turning by at most 15° each.
Two walls meet where their faces cross, also if one or both are curved. A wall that is thicker than its curve allows is
pointed out.

### Measured quality

`uv run python -m evaluation` in `services/cad-processor` generates random plans whose true walls are known,
draws them in 18 styles, and compares. Results are in [progress.md](progress.md). The generator knows
fewer tricks than people do, so real drawings will score lower.

`uv run python -m evaluation.stairs` does the same for stairs: five forms, seven ways to show the direction, five
kinds of arrow, any angle and five units. `uv run python -m evaluation.furniture` does it for furniture: 12 kinds, drawn as
blocks, with names that say nothing, nested, as polylines or as loose lines. `uv run python -m evaluation.curves` does it
for curved walls in five kinds of buildings and nine styles.

## 3D models

`app/geometry/building.py` turns a corrected plan into solids, `solid.py` builds each of them, and
`app/exporters` writes the files. The same plan always gives the same solids.

### What is built

| Element | Solid |
|---|---|
| Wall | Its footprint up to its own height or the storey height, with all its openings cut through |
| Door, passage | An opening from the floor up to its height. No leaf or frame |
| Window | An opening from the sill to the top. No glass or frame |
| Column | Its outline up to its own height or the storey height. Walls stop at its faces |
| Floor | A slab below the walls, out to their outer faces, for every part of the building that encloses a room. Only if a thickness is given |
| Stair | One solid for each flight and each landing. Solid down to the floor, or with a sloping underside if a thickness is given |
| Roof | One for each separate part of the building: flat, one slope, gable or hip. Only if a person chooses one |
| Furniture | One simple form for each piece, within its outline and height. Only if its height is given |

Heights are measured from the top of the floor. None has a default: the storey height, door height, window
sill and window top are asked for as soon as an element needs them.

**Walls of different heights.** Where one of the walls at a corner ends lower, the others have to be complete
above it. So each height at which something ends starts a new plan with only the walls and columns that go
on, and the corners are worked out again. A wall that is left alone at a corner reaches to the outer face.

**Stairs.** The height to the next floor is asked for as well. Divided by the number of steps, it gives the height
of each step, so all are the same. The last step belongs to the next floor, so a stair ends one step below it. A
stair without a direction, a number of steps or that height is left out, and the result says so. Steps lower than
100 mm or higher than 240 mm are built, but pointed out. Lines that run up to 50 mm into a wall are cut off at its
face.

**Roofs.** A floor plan says where a roof is, not what it looks like. So a person chooses its form and pitch, and the
rest follows from the outer walls (`roof.py`, `slopes.py`):

1. *Edge.* The outline of everything that encloses a room, along the outer faces of the walls. Parts narrower than
   600 mm, such as garden walls or a column that stands out, are left aside, and sides that step by less than 300 mm
   become one. The overhang is added all around, seen from above.
2. *Slopes.* The edge shrinks at the same speed on every side. Where two sides meet on the way is a ridge, a hip or a
   valley (a "straight skeleton"). This works for any outline, also with courtyards and at any angle. A gable is a side
   that does not move.
3. *Gables.* The form "gable" makes one of every side whose slope would be a triangle, shortest first and never two
   next to each other. Each outer wall can be set to a slope or a gable instead. A gable needs corners that point
   outwards at both ends; if it is not possible, the plan says so and a slope is built.
4. *Height.* The underside goes through the outer face of the walls at the storey height. The thickness is measured at
   right angles to the slope. Without one, a pitched roof is solid down to the storey height.
5. *Walls.* Outer walls go up to the underside of the roof and stay one solid each, so there is no gap below a gable.
   Internal walls end at the storey height. A wall that is higher than the roof cuts through it, which gives a flat
   roof its parapet. A wall or column beyond the outer face ends below the overhang.

Above a curved wall, a flat roof or a single slope follows the curve. Slopes on all sides turn in steps of up to 15°, and
their edge stays within 30 mm of the curve. There is no gable above a curved wall.

A roof without a pitch, a direction (one slope) or a thickness (flat) is left out, and the result says so.

**Furniture** (`furniture.py`). The outline is that of the plan and the height is asked for. What lies between them is in
neither, so the forms are symbols with fixed shares of the height:

| Kind | Form |
|---|---|
| Bed | Block up to 0.8 of the height, pillows above it at the back |
| Sofa | Seat up to 0.5, arms up to 0.72, and a back |
| Chair | Four legs, a seat from 0.44 to 0.5, and a back |
| Toilet | Bowl up to 0.54, and a tank |
| Table | A top on four legs, or on one if it is round |
| Basin, bathtub | Hollow at the top, down to 0.82 or 0.25 of the height |
| Cabinet, counter, appliance, shower, other | A block |

A bed, sofa, chair or toilet whose front is not known is a block as well. Nothing is built where a wall, column or stair
is, and a piece that reaches more than 50 mm into one is pointed out. Where two pieces share a place it belongs to the
smaller one, so a sink sits in its counter and a chair under its table without overlapping. A piece that is higher than
the walls is left out.

### How a solid is made

1. Each wall is a pile of layers: between two heights it covers one area, less the openings there. The top or bottom of
   a layer can also be the slopes of a roof.
2. The outlines of all layers are cut into cells whose corners lie on a grid of 0.0001 mm, so that
   neighbours share them exactly. The grid can be [coarser](#details-that-are-too-fine-for-sketchup).
3. A horizontal, sloping or vertical face is wherever a filled cell meets an empty one. No edge can be left open.
4. Faces in one plane are joined. A point in the middle of a straight edge is dropped only if it is one in
   every face around it, so neighbouring faces still fit.
5. Each face is divided into triangles.

Every solid is then checked: each edge is used once in each direction, no triangle is without area where the
face could have been divided better, and the enclosed volume equals area times height of the layers. A solid
that fails is not written.

### Drawings that are not exact

Lines that should coincide are often a hair apart. Three rules keep that from spoiling a solid:

- When an operation on areas fails or gives an outline that crosses itself, it is repeated on the grid
  (`overlay.py`).
- Dropping points may move an edge by four grid steps at most, which is 0.0004 mm. A face that would turn over
  or cross itself by that keeps all its points.
- Parts of a wall that are nowhere 1 mm thick, or shorter than 2 mm, are leftovers of rounding and are not
  built.

Two walls that lie on top of each other are pointed out in the plan, but do not prevent a model. The place is
given to one of them. What is left of the other may then touch itself along an edge, which some programs
report although the surface is closed.

### Details that are too fine for SketchUp

SketchUp takes points that are closer than 0.001 inch (0.0254 mm) for one and leaves out faces that are
thinner. Such faces appear where walls that should meet are a hair apart, and leaving them out makes a hole.

So a solid with an edge or triangle below 0.03 mm is built again on a coarser grid: 0.01, 0.05, 0.1 and 0.2 mm,
until one has none. The coarsest can move an edge by 0.8 mm, so that much can be missing or double between two
elements. Each result has to pass the same checks. If no grid helps, the best result is kept and the summary
says so. Drawings whose walls meet exactly are never affected.

A point that was moved can be slightly off the plane of its face. SketchUp may then show a line across that
face, but no hole.

### The files

All three formats are made from the same solids and hold the same names, colours and position, in metres.

| | GLB | DAE | OBJ |
|---|---|---|---|
| For | The 3D view, viewers, Blender, SketchUp Pro and Studio from 2025 | SketchUp Go, Pro and Studio | Rhino, 3ds Max and others. SketchUp cannot import it |
| Up | Y, north is −Z | Z, as in the drawing | Y, north is −Z |
| Structure | Building, kinds, elements | The same, as components | One object for each element |
| Faces | Triangles | Triangles | Whole faces where they are convex, triangles elsewhere |
| Colours | Linear, as the format requires | sRGB, as SketchUp writes them | sRGB, in a second file. Both are in one ZIP file |

**GLB.** Binary glTF.

```
Building                 position of the building
└─ External walls        one group per kind
   ├─ External wall 1    one solid; extras: kind, ID in the plan, openings
   └─ …
```

Coordinates in the file have 32 bits. They are relative to the middle of the building, whose position is in the
`Building` node. A drawing that is far away from its origin is also moved by whole kilometres, which
`offset` in the summary records. Colours are written with six decimals, as rounding them to 8 bits of light changes dark ones.

`openings` lists the doors, windows and passages of a wall as they were cut: ID, kind, the four corners in the
plan, bottom and top, in the coordinates of the wall's mesh. The schema is `solidExtrasSchema` in
`packages/shared/src/schemas/solid.ts`. Other programs ignore it.

**DAE.** COLLADA 1.4.1, valid against its official schema, which SketchUp checks by default. The structure
is that of SketchUp's own files: each element is a node in `library_nodes`, and so is each kind, which refers
to its elements. The import option "Merge Coplanar Faces", on by default, removes the triangles inside a flat
face. Names have underscores instead of spaces, because the format allows none. SketchUp does not take over
names from DAE files, but the kinds can be told apart by their material.

**OBJ.** The format knows neither units nor which way is up, so a comment in the file says it. It does not say
either what its colours mean. Blender takes them for amounts of light and shows them too pale; for Blender, GLB is the
better file.

**Materials.** An element has its own material, else that of its kind (`finishes` in the building model), else the
neutral colour of its kind. The files hold one material for each that is used, never one per element. Two materials with
the same name get a number in the files. In DAE and OBJ, a name only keeps letters, digits, `.`, `-` and `_`: letters
of any common script stay, and everything else becomes `_`. An invalid name would make SketchUp refuse the whole file.
A material is a name and a colour, for all faces of an element.

### SketchUp editions

From SketchUp's own documentation and forum in December 2026, not tested by us:

| Edition | DAE | GLB | OBJ |
|---|---|---|---|
| Pro, Studio (desktop) | Yes | From 2025 | Only with an extension |
| Go (browser) | Yes | No | No |
| Free (browser) | No | No | No |

Sources: [importing COLLADA files](https://help.sketchup.com/en/sketchup/importing-and-exporting-collada-files),
[glTF files](https://help.sketchup.com/en/sketchup/working-gltf-files),
[files in SketchUp for Web](https://help.sketchup.com/en/sketchup-web/file-management),
[names are not imported](https://forums.sketchup.com/t/317499),
[the smallest distance](https://forums.sketchup.com/t/348704).
What to check in SketchUp itself is in [sketchup-test.md](sketchup-test.md).

### Measured quality of the solids

`uv run python -m evaluation.solids` builds models from the generated plans and from drawings of them, reads the
files again, and compares them with areas that are worked out separately. `--format` chooses `glb`, `dae` or
`obj`. Results are in [progress.md](progress.md).

`uv run python -m evaluation.roofs` puts a random roof on the same plans and compares its height at thousands of places
with the distance to the edge, which is worked out separately.

## In the browser

Canvas paths hold 32-bit numbers, about seven digits, which is too few for a plan drawn at survey
coordinates. The viewer subtracts the centre of the drawing in 64-bit first
(`apps/web/src/features/drawing/paths.ts`) and keeps the camera, picking and measurements in 64-bit.
Lengths and areas are computed from the exact curves, not from what is drawn.

The 3D view works with the coordinates of the file, in metres. `apps/web/src/features/solid/place.ts` turns them
back into the coordinates of the drawing, in its unit, for the status bar. They come from 32-bit numbers and are
right to about 0.01 mm for a building of ordinary size.
