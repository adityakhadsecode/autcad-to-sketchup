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
   lines gives walls without a thickness.
3. **Openings** (`marks.py`, `walls.py`). Strips in line are one wall when the gap is explained by a
   crossing wall, column, door swing, block, or window lines. A gap that nothing explains becomes an open
   passage with low confidence.
4. **Joints.** Wall ends move along their own line to the centre line of the wall they touch, so walls
   share exact points. A wall that stops short of the next one by more than the tolerance is left as it
   is and reported.
5. **Columns, stairs, room names** (`elements.py`), from their layers and shapes.

Every element keeps the IDs of the entities it was read from, a confidence and its reasons in words.
Below 0.7 it is shown as "to check".

### Conventions of the model

| Thing | Convention |
|---|---|
| Lengths and coordinates | Drawing units, in the coordinates of the drawing |
| Wall | Centre line from `start` (A on screen) to `end` (B) |
| Opening | `position` is the distance from the start of its wall to the middle of the opening |
| Door swing | Hinge at the start or end of the opening; opens to the left or right, seen from start to end |
| Room | A name and a point. Its shape is whatever the walls enclose around that point |
| Null | Not in the drawing, and not yet given by a person |

### Resolution

`app/geometry/plan.py` computes from a model, with Shapely: the footprint of every wall with mitred
corners and clean T-joints, so that footprints touch but never overlap; the rooms between them with their
clear area; whether a wall is external, from which side faces the outside; and what is inconsistent, such
as an opening beyond the end of its wall. Phase 3 extrudes these footprints.

### Measured quality

`uv run python -m evaluation` in `services/cad-processor` generates random plans whose true walls are known,
draws them in 18 styles, and compares. Results are in [progress.md](progress.md). The generator knows
fewer tricks than people do, so real drawings will score lower.

## In the browser

Canvas paths hold 32-bit numbers, about seven digits, which is too few for a plan drawn at survey
coordinates. The viewer subtracts the centre of the drawing in 64-bit first
(`apps/web/src/features/drawing/paths.ts`) and keeps the camera, picking and measurements in 64-bit.
Lengths and areas are computed from the exact curves, not from what is drawn.
