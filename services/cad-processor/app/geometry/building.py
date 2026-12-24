"""The 3D model: one closed solid for each wall, column, floor, roof and piece of furniture of a
building model, and for each flight and landing of its stairs.

Heights and thicknesses come from the model. Whatever is missing there is asked for, not assumed.
"""

import itertools
import logging
import math
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field

import shapely
from shapely import MultiPolygon, Polygon

from app.errors import ProcessingError
from app.geometry import roof as roofs
from app.geometry.axis import cluster
from app.geometry.diagnostics import plural
from app.geometry.furniture import NAMES as FURNITURE_NAMES
from app.geometry.furniture import furniture_layers, height_of, is_too_high
from app.geometry.overlay import GRID_MM, difference, union
from app.geometry.plan import (
    CRACK_MM,
    JOIN_MM,
    Axis,
    PlanGeometry,
    Vec,
    build_plan,
    cross,
    enclosing_outlines,
    opening_span,
    resolve,
    wall_footprints,
    wall_height,
)
from app.geometry.shapes import outline_polygon, polygon_parts, shape_polygon
from app.geometry.solid import Layer, Slope, Solid, Surface, stack
from app.geometry.stairs import is_known, next_floor, stair_parts
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT
from app.schemas.solid import SolidGroup, SolidKind

logger = logging.getLogger("cad_processor")

#: SketchUp takes points that are closer than 0.001 inch (0.0254 mm) for one and leaves out faces
#: that are thinner, which would leave holes. With a little to spare.
FINEST_MM = 0.03
#: Corners are rounded to the first of these that gives a solid without finer details. For drawings
#: that are exact, this is always the first one, which changes nothing.
GRIDS_MM = (GRID_MM, 0.01, 0.05, 0.1, 0.2)
#: Every height at which walls or columns end needs its own floor plan.
MAX_HEIGHTS = 100

KIND_NAMES: dict[SolidKind, tuple[str, str]] = {
    "external_wall": ("External wall", "External walls"),
    "internal_wall": ("Internal wall", "Internal walls"),
    "wall": ("Wall", "Walls"),
    "column": ("Column", "Columns"),
    "slab": ("Floor", "Floors"),
    "stair": ("Stair", "Stairs"),
    "furniture": ("Furniture", "Furniture"),
    "roof": ("Roof", "Roofs"),
}
HEIGHT_NAMES = {
    "wall": "the storey",
    "door": "doors",
    "window_sill": "window sills",
    "window_head": "window tops",
    "opening": "passages",
}


@dataclass(frozen=True)
class Cut:
    """An opening as it was cut out of its wall: from `low` to `high` along it, over all of it."""

    opening: m.Opening
    low: float
    high: float
    bottom: float
    top: float


@dataclass(frozen=True)
class Element:
    #: The element of the model. Floors and roofs follow from the walls, so they have none.
    id: str | None
    kind: SolidKind
    name: str
    solid: Solid
    #: Openings of a wall, with their corners in the plan.
    openings: list[tuple[Cut, Polygon]] = field(default_factory=list)
    #: The name of the stair, if this is only a part of one.
    part_of: str | None = None
    #: What the user chose for it or for its kind. None: the colour of the kind.
    material: m.Material | None = None


@dataclass(frozen=True)
class Building:
    """Solids in drawing units, relative to `origin` in the drawing, with the floor at height 0."""

    unit: str
    origin: Vec
    elements: list[Element]
    openings: int
    notes: list[str]

    @property
    def metres(self) -> float:
        return MM_PER_UNIT[self.unit] / 1000.0

    def groups(self) -> list[SolidGroup]:
        volumes: dict[SolidKind, float] = defaultdict(float)
        names: dict[SolidKind, set[str]] = defaultdict(set)
        for element in self.elements:
            volumes[element.kind] += element.solid.volume * self.metres**3
            names[element.kind].add(element.part_of or element.name)
        return [
            SolidGroup(kind=kind, count=len(names[kind]), volume=volumes[kind])
            for kind in KIND_NAMES
            if names[kind]
        ]

    def size(self) -> tuple[float, float, float]:
        boxes = [
            (element.solid.vertices.min(axis=0), element.solid.vertices.max(axis=0))
            for element in self.elements
        ]
        width, depth, height = (
            (max(high[axis] for _, high in boxes) - min(low[axis] for low, _ in boxes))
            * self.metres
            for axis in range(3)
        )
        return width, depth, height


class Materials:
    """Finds the material of an element: its own, else the one of its kind."""

    def __init__(self, model: m.BuildingModel) -> None:
        self._known = {material.id: material for material in model.materials}
        self._own = {
            item.id: item.material
            for item in (*model.walls, *model.columns, *model.stairs, *model.furniture)
        }
        self._finishes = model.finishes

    def of(self, kind: SolidKind, element_id: str | None) -> m.Material | None:
        chosen = (element_id and self._own.get(element_id)) or getattr(self._finishes, kind)
        return self._known.get(chosen) if chosen else None


def build(model: m.BuildingModel) -> Building:
    plan = build_plan(model)
    resolution = resolve(model, plan)
    _require_complete(model, resolution)
    mm = 1.0 / MM_PER_UNIT[model.unit]
    walls, columns = _storey(model, plan, mm)
    exposure = {item.wall_id: item.exposure for item in resolution.walls}
    sides = [wall.classification or exposure[wall.id] for wall in model.walls]
    whole = [layers[-1].area for layers in walls]
    cuts = _cut_openings(model, plan, walls, mm)
    slabs, notes = _slabs(model, plan)
    outer = [side == "external" for side in sides]
    on_top, without = _Roofs(model, plan, mm).build(walls, whole, outer, columns)
    notes += without
    materials = Materials(model)

    planned: list[tuple[str | None, SolidKind, list[Layer], list[tuple[Cut, Polygon]]]] = []
    for wall, side, layers, openings in zip(model.walls, sides, walls, cuts, strict=True):
        planned.append((wall.id, f"{side}_wall" if side else "wall", layers, openings))
    for column, layers in zip(model.columns, columns, strict=True):
        planned.append((column.id, "column", layers, []))
    planned += [(None, "slab", [layer], []) for layer in slabs]
    planned += [(None, "roof", layers, []) for layers in on_top]

    elements: list[Element] = []
    counters: dict[SolidKind, itertools.count] = defaultdict(lambda: itertools.count(1))
    hidden = too_fine = 0
    for element_id, kind, layers, openings in planned:
        solid, problems = _solid(layers, mm)
        if problems:
            name = f"{KIND_NAMES[kind][0]} {next(counters[kind])}"
            logger.error("invalid solid for %s: %s", element_id, "; ".join(problems))
            raise ProcessingError(
                "geometry_failed",
                f"“{name}” could not be built as a closed solid{_place(model, element_id)}. "
                "Move it a little or draw it again.",
            )
        if solid is None:
            hidden += 1
            continue
        too_fine += solid.finest() < FINEST_MM * mm
        name = f"{KIND_NAMES[kind][0]} {next(counters[kind])}"
        material = materials.of(kind, element_id)
        elements.append(Element(element_id, kind, name, solid, openings, material=material))
    if not elements:
        raise ProcessingError("model_incomplete", "There are no walls or columns to build.")

    if hidden:
        notes.append(f"{plural(hidden, 'element')} left out, because others cover the same place.")
    if too_fine:
        notes.append(
            f"{plural(too_fine, 'element')} with details that are too fine for SketchUp. "
            "Look for missing faces after the import."
        )
    if model.openings:
        notes.append("Doors and windows are openings, without leaves, frames or glass.")
    stairs, left_out = _stairs(model, plan, materials)
    # From the bottom to the top.
    first_roof = next((i for i, item in enumerate(elements) if item.kind == "roof"), len(elements))
    furniture, missing = _furniture(model, plan, materials, {stair.id for stair in stairs}, mm)
    elements[first_roof:first_roof] = [*stairs, *furniture]
    notes += left_out + missing
    return Building(model.unit, plan.origin, elements, len(model.openings), notes)


def _solid(layers: list[Layer], mm: float) -> tuple[Solid | None, list[str]]:
    """The solid made of these layers, or what is wrong. Neither if there is nothing left."""
    best: Solid | None = None
    problems: list[str] = []
    for grid in GRIDS_MM:
        try:
            solid = stack(layers, grid * mm)
            found = solid.problems() if solid else []
        except shapely.errors.GEOSException as error:
            solid, found = None, [str(error)]
        if solid is None and not found and grid == GRID_MM:
            return None, []
        if found:
            problems = problems or found
        elif solid and (best is None or solid.finest() > best.finest()):
            best = solid
            if best.finest() >= FINEST_MM * mm:
                break
    return best, [] if best else problems


def _require_complete(model: m.BuildingModel, resolution: m.Resolution) -> None:
    """Refuses a model that would only be complete with invented dimensions, or that is wrong."""
    if not model.walls and not model.columns:
        raise ProcessingError("model_incomplete", "There are no walls or columns to build.")
    if resolution.missing:
        names = ", ".join(HEIGHT_NAMES[item.height] for item in resolution.missing)
        raise ProcessingError("model_incomplete", f"Heights are missing for: {names}.")
    errors = [issue for issue in resolution.issues if issue.severity == "error"]
    if errors:
        more = f" There are {len(errors) - 1} more problems." if len(errors) > 1 else ""
        raise ProcessingError("model_incomplete", f"{errors[0].message}{more}")


def _place(model: m.BuildingModel, element_id: str | None) -> str:
    wall = next((wall for wall in model.walls if wall.id == element_id), None)
    if wall is None:
        return ""
    (x0, y0), (x1, y1) = wall.start, wall.end
    return f", at {(x0 + x1) / 2:.6g}, {(y0 + y1) / 2:.6g} in the drawing"


# --- Stairs ---


def _stairs(
    model: m.BuildingModel, plan: PlanGeometry, materials: Materials
) -> tuple[list[Element], list[str]]:
    """Unlike walls, a stair that is not complete does not keep the others from being built."""
    elements: list[Element] = []
    unknown = without_height = 0
    number = 0
    for stair in model.stairs:
        if not is_known(stair):
            unknown += 1
            continue
        if next_floor(model, stair) is None:
            without_height += 1
            continue
        number += 1
        name = f"{KIND_NAMES['stair'][0]} {number}"
        for part in stair_parts(model, stair, plan.origin, plan.solid):
            if problems := part.solid.problems():
                logger.error("invalid solid for %s: %s", stair.id, "; ".join(problems))
                raise ProcessingError(
                    "geometry_failed",
                    f"“{name}” could not be built as a closed solid. Draw it again.",
                )
            elements.append(
                Element(
                    stair.id,
                    "stair",
                    f"{name} {part.name}".strip(),
                    part.solid,
                    part_of=name if part.name else None,
                    material=materials.of("stair", stair.id),
                )
            )
    notes = []
    if unknown:
        notes.append(
            f"{plural(unknown, 'stair')} left out, because the direction or the number of steps "
            "is not set."
        )
    if without_height:
        notes.append(
            f"{plural(without_height, 'stair')} left out, because the height to the next floor "
            "is not set."
        )
    return elements, notes


# --- Furniture ---


def _furniture(
    model: m.BuildingModel,
    plan: PlanGeometry,
    materials: Materials,
    built_stairs: set[str | None],
    mm: float,
) -> tuple[list[Element], list[str]]:
    """What has no height is left out, and does not keep the others from being built."""
    known = [piece for piece in model.furniture if height_of(model, piece) is not None]
    fitting = [piece for piece in known if not is_too_high(model, piece)]
    taken = plan.solid
    if stairs := [stair for stair in model.stairs if stair.id in built_stairs]:
        outlines = [outline_polygon(stair.outline, plan.origin) for stair in stairs]
        taken = union([taken, *outlines], GRID_MM * mm)
    elements: list[Element] = []
    counters: dict[m.FurnitureKind, itertools.count] = defaultdict(lambda: itertools.count(1))
    covered = failed = 0
    layers_of = furniture_layers(model, fitting, plan.origin, taken)
    for piece, layers in zip(fitting, layers_of, strict=True):
        solid, problems = _solid(layers, mm)
        if problems:
            logger.error("invalid solid for %s: %s", piece.id, "; ".join(problems))
            failed += 1
        elif solid is None:
            covered += 1
        else:
            name = f"{FURNITURE_NAMES[piece.kind]} {next(counters[piece.kind])}"
            material = materials.of("furniture", piece.id)
            elements.append(Element(piece.id, "furniture", name, solid, material=material))
    notes = [
        f"{plural(count, 'piece')} of furniture left out, because {reason}."
        for count, reason in (
            (len(model.furniture) - len(known), "the height is not set"),
            (len(known) - len(fitting), "it would be higher than the walls"),
            (covered, "something else covers the same place"),
            (failed, "the outline does not give a closed solid"),
        )
        if count
    ]
    return elements, notes


# --- Walls and columns ---


def _storey(
    model: m.BuildingModel, plan: PlanGeometry, mm: float
) -> tuple[list[list[Layer]], list[list[Layer]]]:
    """The layers of each wall and column.

    Above a low wall, the walls next to it end differently. So each height at which something ends
    starts a new plan with only the walls and columns that go on.
    """
    joints = cluster([end for axis in plan.axes for end in (axis.start, axis.end)], JOIN_MM * mm)
    wall_tops = [wall_height(model, wall) or 0.0 for wall in model.walls]
    column_tops = [wall_height(model, column) or 0.0 for column in model.columns]
    tops = sorted({*wall_tops, *column_tops})
    if len(tops) > MAX_HEIGHTS:
        raise ProcessingError(
            "too_complex", f"Walls and columns have more than {MAX_HEIGHTS} different heights."
        )
    walls: list[list[Layer]] = [[] for _ in model.walls]
    columns: list[list[Layer]] = [[] for _ in model.columns]
    shapes = [shape_polygon(column.shape, plan.origin) for column in model.columns]

    bottom = 0.0
    for top in tops:
        standing = [index for index, height in enumerate(column_tops) if height >= top]
        posts = _apart([shapes[index] for index in standing], GRID_MM * mm)
        for index, area in zip(standing, posts, strict=True):
            columns[index].append(Layer(bottom, top, _solid_parts(area, JOIN_MM * mm)))
        going_on = [index for index, height in enumerate(wall_tops) if height >= top]
        axes = _going_on(plan.axes, going_on, joints)
        footprints, _ = wall_footprints(axes, posts, mm)
        for index, area in zip(going_on, footprints, strict=True):
            walls[index].append(Layer(bottom, top, _solid_parts(area, JOIN_MM * mm)))
        bottom = top
    return walls, columns


def _going_on(axes: list[Axis], chosen: list[int], joints: list[list[int]]) -> list[Axis]:
    """The chosen walls. One that is left alone at a corner takes over the place of the others.

    `joints` are groups of wall ends that meet: twice the number of the wall, plus one for its end.
    """
    staying = set(chosen)
    longer = [[0.0, 0.0] for _ in axes]
    for ends in joints:
        left = [end for end in ends if end // 2 in staying]
        if len(ends) == len(left) or len(left) != 1:
            continue
        index, side = divmod(left[0], 2)
        # As far as the outer face of a wall at a right angle, and not at all for one in line.
        longer[index][side] = max(
            axes[other // 2].half * abs(cross(axes[index].direction, axes[other // 2].direction))
            for other in ends
            if other != left[0]
        )
    result = []
    for index in chosen:
        axis, (before, after) = axes[index], longer[index]
        if before or after:
            axis = Axis(axis.at(-before), axis.at(axis.length + after), axis.half)
        result.append(axis)
    return result


def _solid_parts(area, thinnest: float) -> MultiPolygon:
    """Without pieces that are nowhere as thick as this. They come from lines that almost meet."""
    parts = polygon_parts(area)
    cores = shapely.buffer(parts, -thinnest / 2.0, join_style="mitre")
    return MultiPolygon(
        [part for part, core in zip(parts, cores, strict=True) if not core.is_empty]
    )


def _apart(shapes: Sequence[Polygon], grid: float) -> list[Polygon | MultiPolygon]:
    """Where columns overlap, the place belongs to the first one."""
    result: list[Polygon | MultiPolygon] = []
    for index, shape in enumerate(shapes):
        earlier = [other for other in shapes[:index] if other.intersects(shape)]
        result.append(difference(shape, union(earlier, grid), grid) if earlier else shape)
    return result


def _cut_openings(
    model: m.BuildingModel, plan: PlanGeometry, walls: list[list[Layer]], mm: float
) -> list[list[tuple[Cut, Polygon]]]:
    """Cuts all openings out of `walls`, and returns those of each wall."""
    openings: dict[str, list[m.Opening]] = defaultdict(list)
    for opening in model.openings:
        openings[opening.wall_id].append(opening)
    result = []
    for index, wall in enumerate(model.walls):
        axis = plan.axes[index]
        cuts = [
            _cut(model, opening, walls[index][-1].top, JOIN_MM * mm)
            for opening in openings[wall.id]
        ]
        if cuts:
            walls[index] = _without(walls[index], axis, cuts, mm)
        result.append([(cut, axis.strip(cut.low, cut.high, axis.half)) for cut in cuts])
    return result


def _cut(model: m.BuildingModel, opening: m.Opening, height: float, join: float) -> Cut:
    """A lintel or parapet thinner than `join` would only be a rounding error."""
    bottom, top = opening_span(model, opening)
    assert bottom is not None and top is not None
    half = opening.width / 2.0
    return Cut(
        opening,
        opening.position - half,
        opening.position + half,
        0.0 if bottom < join else bottom,
        height if top > height - join else top,
    )


def _without(layers: list[Layer], axis: Axis, gaps: list[Cut], mm: float) -> list[Layer]:
    """Cuts openings through the whole thickness of a wall."""
    join = JOIN_MM * mm
    corners = shapely.get_coordinates([layer.area for layer in layers])
    # Beyond everything that corners add to the thickness.
    reach = max((abs(axis.locate((x, y))[1]) for x, y in corners.tolist()), default=0.0) + join
    heights = {height for layer in layers for height in (layer.bottom, layer.top)}
    heights |= {edge for gap in gaps for edge in (gap.bottom, gap.top)}
    result = []
    for bottom, top in itertools.pairwise(sorted(heights)):
        middle = (bottom + top) / 2.0
        area = next(layer.area for layer in layers if layer.bottom < middle < layer.top)
        cuts = [
            axis.strip(gap.low, gap.high, reach) for gap in gaps if gap.bottom < middle < gap.top
        ]
        if cuts:
            left = polygon_parts(difference(area, union(cuts, GRID_MM * mm), GRID_MM * mm))
            area = MultiPolygon([part for part in left if _length(part, axis) > CRACK_MM * mm])
        result.append(Layer(bottom, top, area))
    return result


def _length(part: Polygon, axis: Axis) -> float:
    """How far a piece of a wall goes along it."""
    along = [axis.locate((x, y))[0] for x, y in part.exterior.coords]
    return max(along) - min(along)


# --- Floor ---


def _slabs(model: m.BuildingModel, plan: PlanGeometry) -> tuple[list[Layer], list[str]]:
    """A floor below every part of the building that encloses a room, up to its outer face."""
    thickness = model.heights.slab
    if thickness is None:
        return [], ["There is no floor, because its thickness is not set."]
    enclosing = enclosing_outlines(plan)
    if not enclosing:
        return [], ["There is no floor, because the walls do not enclose a room."]
    floors = polygon_parts(union(enclosing, GRID_MM / MM_PER_UNIT[model.unit]))
    return [Layer(-thickness, 0.0, floor) for floor in floors], []


# --- Roof ---


class _Roofs:
    """Puts the roof on the walls: it and the walls below it end where the other begins."""

    def __init__(self, model: m.BuildingModel, plan: PlanGeometry, mm: float) -> None:
        self.model, self.plan, self.mm = model, plan, mm
        self.join, self.grid = JOIN_MM * mm, GRID_MM * mm
        self.base = roofs.roof_base(model)
        #: Seen from above, the place below any roof.
        self.edge = MultiPolygon([part.area for part in plan.roof.parts] if plan.roof else [])
        #: Places where something is higher than the underside of the roof.
        self.gaps: list[Polygon | MultiPolygon] = []

    def build(
        self,
        walls: list[list[Layer]],
        whole: Sequence[Polygon | MultiPolygon],
        outer: Sequence[bool],
        columns: list[list[Layer]],
    ) -> tuple[list[list[Layer]], list[str]]:
        """The layers of each roof. Changes the tops of `walls` and `columns`.

        `whole` is where the walls are at their upper end, without openings.
        """
        roof, plan = self.model.roof, self.plan.roof
        if roof is None:
            return [], []
        if not roofs.is_known(roof):
            return [], [f"There is no roof, because {roofs.what_is_missing(roof)} is not set."]
        if plan is None or not plan.parts:
            return [], ["There is no roof, because it could not be closed over the walls."]
        everything = [*walls, *columns]
        if roof.form == "flat":
            assert roof.thickness is not None
            top = self.base + roof.thickness
            return [self._level(part.area, top, everything) for part in plan.parts], []
        steep = roofs.steepness(roof)
        if roof.thickness is None:
            above = plan.surface(self.base, steep)
            self._leave_out_higher(everything)
            return [
                [Layer(self.base, above, self._without_gaps(part.area))] for part in plan.parts
            ], []
        below = plan.surface(self.base - roof.overhang * steep, steep)
        above = below.raised(roof.thickness * math.hypot(1.0, steep))
        facade = union(
            [axis.quad() for axis, is_outer in zip(self.plan.axes, outer, strict=True) if is_outer],
            self.grid,
        )
        house = plan.outline.buffer(self.join, join_style="mitre")
        for layers, area, is_outer in zip(walls, whole, outer, strict=True):
            # Where another wall crosses the outer one, that part of it is an outer wall as well.
            rising = area if is_outer else shapely.intersection(area, facade)
            self._fit(layers, rising, below, house)
        for layers in columns:
            within = shapely.intersection(layers[-1].area, facade).area > self.join**2
            self._fit(layers, layers[-1].area if within else MultiPolygon(), below, house)
        return [[Layer(below, above, self._without_gaps(part.area))] for part in plan.parts], []

    def _level(self, area: Polygon, top: float, others: list[list[Layer]]) -> list[Layer]:
        """A flat roof lies between walls that are higher."""
        ends = {layer.top for layers in others for layer in layers if self.base < layer.top < top}
        result = []
        for low, high in itertools.pairwise(sorted({self.base, top, *ends})):
            middle = (low + high) / 2.0
            beside = [
                layer.area
                for layers in others
                for layer in layers
                if layer.bottom < middle < layer.top
            ]
            free = difference(area, union(beside, self.grid), self.grid) if beside else area
            result.append(Layer(low, high, _solid_parts(free, self.join)))
        return result

    def _leave_out_higher(self, elements: list[list[Layer]]) -> None:
        self.gaps += [
            layer.area
            for layers in elements
            for layer in layers
            if layer.top > self.base + self.join
        ]

    def _without_gaps(self, area: Polygon) -> MultiPolygon:
        gaps = [gap for gap in self.gaps if gap.intersects(area)]
        free = difference(area, union(gaps, self.grid), self.grid) if gaps else area
        return _solid_parts(free, self.join)

    def _fit(
        self,
        layers: list[Layer],
        rising: Polygon | MultiPolygon,
        below: Surface,
        house: Polygon | MultiPolygon,
    ) -> None:
        """Lets a wall or column end at the underside of the roof.

        `rising` is the part of it that goes on up to there from the height of the storey.
        """
        last = layers[-1]
        if last.top > self.base + self.join:
            self._leave_out_higher([layers])
            return
        lower = _below(below, last.top, last.area)
        parts = [_solid_parts(slope.area, self.join) for slope in lower]
        if any(part.area for part in parts):
            lowest = min(
                slope.at(x, y)
                for slope in lower
                for x, y in shapely.get_coordinates(slope.area).tolist()
            )
            beyond = _solid_parts(difference(last.area, self.edge, self.grid), self.join)
            if beyond.area or lowest < last.bottom + self.join:
                # It goes on beyond the roof, or there is a door in it. The roof makes way instead.
                self.gaps += parts
            else:
                around = shapely.box(*shapely.bounds(last.area)).buffer(self.join * 10.0)
                rest = difference(
                    around, union([slope.area for slope in lower], self.grid), self.grid
                )
                level = [Slope(part, last.top, 0.0, 0.0) for part in polygon_parts(rest)]
                layers[-1] = Layer(last.bottom, Surface((*lower, *level)), last.area)
        if last.top >= self.base - self.join:
            inside = _solid_parts(shapely.intersection(rising, house), self.join)
            if inside.area:
                layers.append(Layer(layers[-1].top, below, inside))


def _below(surface: Surface, height: float, area: Polygon | MultiPolygon) -> list[Slope]:
    """Where the surface is lower than `height` over this area."""
    result = []
    for slope in surface.slopes:
        if not slope.area.intersects(area):
            continue
        part = shapely.intersection(slope.area, area)
        steep = math.hypot(slope.dx, slope.dy)
        up = (slope.dx / steep, slope.dy / steep)
        corners = shapely.get_coordinates(part).tolist()
        if not corners or min(slope.at(x, y) for x, y in corners) >= height:
            continue
        # Everything on the lower side of the line at which the slope has this height.
        far = 2.0 * max(math.dist(corners[0], corner) for corner in corners) + 1.0
        x, y = corners[0]
        ahead = (height - slope.at(x, y)) / steep
        lower = Axis(
            (x + up[0] * (ahead - far), y + up[1] * (ahead - far)),
            (x + up[0] * ahead, y + up[1] * ahead),
            far,
        ).quad()
        result += [
            Slope(piece, slope.base, slope.dx, slope.dy)
            for piece in polygon_parts(shapely.intersection(part, lower))
        ]
    return result
