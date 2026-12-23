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

Checks report and flag. They do not repair, because closing a gap is a decision about the building that
belongs to Phase 2, where it can be shown and undone.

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
and nothing else. Ambiguous names get no hint. It is shown as "Probably wall" and must not be treated as
a detection result.

## In the browser

Canvas paths hold 32-bit numbers, about seven digits, which is too few for a plan drawn at survey
coordinates. The viewer subtracts the centre of the drawing in 64-bit first
(`apps/web/src/features/drawing/paths.ts`) and keeps the camera, picking and measurements in 64-bit.
Lengths and areas are computed from the exact curves, not from what is drawn.
