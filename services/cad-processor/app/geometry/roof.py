"""Roofs: what is still unknown about them, their slopes, and the heights below and above them.

A floor plan shows where the outer walls are, and nothing else about a roof. So its form, pitch,
overhang and thickness come from the user, and only the outline from the drawing. All slopes have
the same pitch and begin at the same height, which leaves one roof for each choice of gables.
"""

import itertools
import math
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

import shapely
from shapely import MultiPolygon, Polygon

from app.geometry.axis import Axis, Vec, cross, dot
from app.geometry.overlay import GRID_MM, union
from app.geometry.slopes import Side, SlopeError, Slopes, find_slopes
from app.geometry.solid import Slope, Surface
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT

# In millimetres. These decide what belongs to the outline; they are not building dimensions.
#: Parts of the outline that are narrower carry no roof: garden walls, columns in the outer walls.
NARROW_MM = 600.0
#: A side that steps back by less than this has one straight eave, along its outermost part.
STEP_MM = 300.0
#: Places in the plan that are closer together are one.
SAME_MM = 0.01
#: Slopes above a curved wall turn by no more than this, and their eaves stay this close to it.
CURVED_SLOPE = math.radians(15.0)
CURVED_EAVE_MM = 30.0
#: Sharper corners are cut off when the outline is moved outwards.
MITRE_LIMIT = 10.0
#: Sides whose directions differ by less than this (in radians) are parallel.
_PARALLEL = 0.02


@dataclass
class RoofSide:
    """One side of the edge of the roof, with the building on its left."""

    start: Vec
    end: Vec
    walls: list[int]
    gable: bool = False
    can_be_gable: bool = False


@dataclass(frozen=True)
class RoofLine:
    kind: m.RoofLineKind
    start: Vec
    end: Vec


@dataclass
class RoofPart:
    """The roof over one part of the building."""

    area: Polygon
    sides: list[RoofSide]
    lines: list[RoofLine] = field(default_factory=list)
    #: Where each slope is, and for each place in it, how far it is from the eave.
    slopes: list[Slope] = field(default_factory=list)


@dataclass
class RoofPlan:
    """All relative to the origin of the plan."""

    parts: list[RoofPart]
    #: The outline of the walls below it.
    outline: MultiPolygon

    def surface(self, base: float, steepness: float) -> Surface:
        """The slopes, starting at the height `base` at the edge of the roof."""
        return Surface(
            tuple(
                Slope(
                    slope.area,
                    base + slope.base * steepness,
                    slope.dx * steepness,
                    slope.dy * steepness,
                )
                for part in self.parts
                for slope in part.slopes
            )
        )


def is_known(roof: m.Roof) -> bool:
    """Whether everything is set without which there is no roof."""
    return not _unknown(roof)


def _unknown(roof: m.Roof) -> list[str]:
    missing = []
    if roof.form == "flat":
        if roof.thickness is None:
            missing.append("the thickness")
        return missing
    if roof.pitch is None:
        missing.append("the pitch")
    if roof.form == "shed" and roof.direction is None:
        missing.append("the low side")
    return missing


def steepness(roof: m.Roof) -> float:
    """How much a slope rises on a way of one."""
    return math.tan(math.radians(roof.pitch or 0.0)) if roof.form != "flat" else 0.0


def roof_base(model: m.BuildingModel) -> float:
    """The height at which a roof begins, at the outer face of the walls."""
    return model.heights.wall or max((wall.height or 0.0 for wall in model.walls), default=0.0)


def what_is_missing(roof: m.Roof) -> str:
    return " and ".join(_unknown(roof))


# --- Plan ---


def plan_roof(
    model: m.BuildingModel, axes: Sequence[Axis], enclosing: Sequence[Polygon], origin: Vec
) -> tuple[RoofPlan | None, list[m.ModelIssue]]:
    """Where the slopes of the roof are, as far as this is known, and what is wrong with it.

    `enclosing` are the outlines of everything that has a room in it.
    """
    roof = model.roof
    if roof is None:
        return None, []
    mm = 1.0 / MM_PER_UNIT[model.unit]
    issues = []
    if missing := _unknown(roof):
        issues.append(
            _issue(
                "roof_incomplete",
                f"Set {' and '.join(missing)} of the roof. Without, it is left out of the 3D "
                "model.",
            )
        )
    # A level or a single slope can follow a curve closely. Slopes on all sides should be few.
    bodies = _outlines(enclosing, axes, mm, coarse=roof.form in ("gable", "hip"))
    if not bodies:
        issues.append(_issue("roof_form", "There is no roof, because no room is enclosed."))
        return None, issues
    outline = MultiPolygon(bodies)
    edge = _parts(_moved(union(bodies, GRID_MM * mm), roof.overhang))
    parts = [
        RoofPart(area, _sides(area, axes, roof.overhang, mm))
        for area in (shapely.orient_polygons(area, exterior_cw=False) for area in edge)
    ]
    for part in parts:
        if roof.form == "shed" and roof.direction is not None:
            part.slopes = [_shed(part.area, roof.direction)]
        elif roof.form in ("gable", "hip"):
            issues += _slopes(model, part, roof.form == "gable", mm, origin)
    if roof.form != "flat":
        parts = [part for part in parts if part.slopes or roof.form == "shed"]
    return RoofPlan(parts, outline), issues


def _issue(
    code: m.IssueCode,
    message: str,
    element_ids: Iterable[str] = (),
    location: Vec | None = None,
) -> m.ModelIssue:
    return m.ModelIssue(
        code=code,
        severity="warning",
        message=message,
        element_ids=list(element_ids),
        location=location,
    )


# --- Outline ---


def _outlines(
    enclosing: Sequence[Polygon], axes: Sequence[Axis], mm: float, coarse: bool
) -> list[Polygon]:
    """The building without what is too narrow to carry a roof, with straight sides."""
    narrow = NARROW_MM * mm / 2.0
    bodies = _moved(_moved(MultiPolygon(list(enclosing)), -narrow), narrow)
    bodies = _moved(_moved(bodies, narrow), -narrow)
    result = []
    for body in _parts(bodies):
        ring = Polygon(body.exterior).simplify(mm)
        ring = shapely.orient_polygons(ring, exterior_cw=False)
        points, curved = _curves([(x, y) for x, y in ring.exterior.coords[:-1]], axes, mm, coarse)
        result.append(_straightened(points, curved, STEP_MM * mm, NARROW_MM * mm))
    return _parts(union(result, GRID_MM * mm)) if result else []


def _moved(area, by: float):
    """All sides moved outwards."""
    if not by:
        return area
    moved = shapely.buffer(area, by, join_style="mitre", mitre_limit=MITRE_LIMIT)
    if not moved.is_valid:
        moved = shapely.make_valid(moved, method="structure", keep_collapsed=False)
    return moved


def _parts(area) -> list[Polygon]:
    return [
        part for part in shapely.get_parts(area) if isinstance(part, Polygon) and not part.is_empty
    ]


def _curves(
    points: list[Vec], axes: Sequence[Axis], mm: float, coarse: bool
) -> tuple[list[Vec], set[tuple[Vec, Vec]]]:
    """The outline, with few sides above curved walls if it is to be coarse, and those sides."""
    bent = [axis for axis in axes if axis.arc]
    sides = list(zip(points, [*points[1:], points[0]], strict=True))
    owners = [_curve_along(start, end, bent, mm) for start, end in sides]
    if not any(owners):
        return points, set()
    # Begin where a curve begins or ends, so that none is cut in two.
    first = next((i for i in range(len(sides)) if owners[i] is not owners[i - 1]), 0)
    order = [*range(first, len(sides)), *range(first)]
    result: list[Vec] = []
    runs: list[tuple[int, int]] = []
    for _, group in itertools.groupby(order, key=lambda index: id(owners[index])):
        run = list(group)
        owner = owners[run[0]]
        corners = [sides[index][0] for index in run]
        if owner:
            if coarse:
                corners = _few_sides(corners, sides[run[-1]][1], owner, mm)
            runs.append((len(result), len(corners)))
        result += corners
    curved = {
        (result[index], result[(index + 1) % len(result)])
        for start, count in runs
        for index in range(start, start + count)
    }
    return result, curved


def _curve_along(start: Vec, end: Vec, bent: Sequence[Axis], mm: float) -> Axis | None:
    """The curved wall whose face has this side as one of its flat pieces."""
    near = 5.0 * mm
    for axis in bent:
        places = [axis.locate(point) for point in (start, end)]
        if all(
            abs(abs(across) - axis.half) <= near
            and -4.0 * axis.half <= along <= axis.length + 4.0 * axis.half
            for along, across in places
        ) and abs(places[0][0] - places[1][0]) <= 2.5 * (axis.arc.step if axis.arc else 0.0):
            return axis
    return None


def _few_sides(corners: list[Vec], end: Vec, axis: Axis, mm: float) -> list[Vec]:
    """Fewer sides around a curve, all of them outside of the building or on its edge."""
    assert axis.arc
    x, y = axis.arc.center
    start = corners[0]
    radius = math.dist(start, axis.arc.center)
    first = math.atan2(start[1] - y, start[0] - x)
    # The building is on the left, so it bulges out where the outline runs counter-clockwise.
    middle = corners[len(corners) // 2] if len(corners) > 1 else end
    outwards = cross((start[0] - x, start[1] - y), (middle[0] - x, middle[1] - y)) > 0.0
    sweep = math.atan2(end[1] - y, end[0] - x) - first
    sweep = sweep % math.tau if outwards else -(-sweep % math.tau)
    widest = min(CURVED_SLOPE, 2.0 * math.acos(radius / (radius + CURVED_EAVE_MM * mm)))
    count = math.ceil(abs(sweep) / widest)
    if count >= len(corners):
        return corners
    if outwards:
        # Sides that touch the curve, instead of sides between points on it.
        radius /= math.cos(sweep / count / 2.0)
        turns = [(step + 0.5) / count for step in range(count)]
    else:
        turns = [step / count for step in range(1, count)]
    return [
        start,
        *(
            (
                x + radius * math.cos(first + turn * sweep),
                y + radius * math.sin(first + turn * sweep),
            )
            for turn in turns
        ),
    ]


def _straightened(
    points: list[Vec], curved: set[tuple[Vec, Vec]], step: float, narrow: float
) -> Polygon:
    """Without sides shorter than `step`, other than those of curves.

    The outline only grows by that, except where a part that sticks out is narrow.
    """
    done = set(curved)
    while len(points) > 4:
        sides = [
            (math.dist(points[index], points[(index + 1) % len(points)]), index)
            for index in range(len(points))
        ]
        candidates = [
            (length, index)
            for length, index in sorted(sides)
            if length < step and (points[index], points[(index + 1) % len(points)]) not in done
        ]
        if not candidates:
            break
        index = candidates[0][1]
        shorter, cut = _without_side(points, index, narrow)
        if shorter and _is_close(shorter, points, cut):
            points = shorter
        else:
            done.add((points[index], points[(index + 1) % len(points)]))
    return Polygon(points)


def _without_side(points: list[Vec], index: int, narrow: float) -> tuple[list[Vec] | None, float]:
    """The outline without the side that starts at this point, and how much it may lose by that."""
    count = len(points)
    a, b, c, d, e, f = (points[(index + offset) % count] for offset in range(-2, 4))
    # The sides are a-b, b-c, c-d (the one to go), d-e and e-f.
    ahead, behind = _direction(b, c), _direction(d, e)
    rest = [points[(index + offset) % count] for offset in range(4, count - 2)]
    if abs(cross(ahead, behind)) > _PARALLEL:
        # A corner that is cut off gets its tip back.
        tip = _crossing(b, ahead, d, behind)
        return ([a, b, tip, e, f, *rest][: count - 1] if tip else None), 0.0
    if dot(ahead, behind) < 0.0:
        return None, 0.0
    # The side that is further out goes on, unless it is only a corner of something.
    first, last = math.dist(b, c), math.dist(d, e)
    outwards = cross(ahead, _direction(c, d)) < 0.0
    outer, inner = (last, first) if outwards else (first, last)
    is_bump = outer < narrow <= inner
    if outwards != is_bump:
        corner = _crossing(a, _direction(a, b), d, behind)
        result = [a, corner, e, f, *rest] if corner else None
    else:
        corner = _crossing(b, ahead, e, _direction(e, f))
        result = [a, b, corner, f, *rest] if corner else None
    lost = 1.01 * outer * math.dist(c, d) if is_bump else 0.0
    return (result[: count - 2] if result else None), lost


def _is_close(points: list[Vec], before: list[Vec], lost: float) -> bool:
    outline, old = Polygon(points), Polygon(before)
    return outline.is_valid and old.difference(outline).area <= lost + 1e-6 * old.area


def _direction(start: Vec, end: Vec) -> Vec:
    length = math.dist(start, end)
    return ((end[0] - start[0]) / length, (end[1] - start[1]) / length)


def _crossing(p: Vec, along: Vec, q: Vec, other: Vec) -> Vec | None:
    turn = cross(along, other)
    if abs(turn) <= _PARALLEL:
        return None
    far = cross((q[0] - p[0], q[1] - p[1]), other) / turn
    return (p[0] + far * along[0], p[1] + far * along[1])


def _sides(area: Polygon, axes: Sequence[Axis], overhang: float, mm: float) -> list[RoofSide]:
    result = []
    for ring in (area.exterior, *area.interiors):
        points = [(x, y) for x, y in ring.simplify(SAME_MM * mm).coords[:-1]]
        count = len(points)
        for index, start in enumerate(points):
            end = points[(index + 1) % count]
            before, after = points[index - 1], points[(index + 2) % count]
            here = _direction(start, end)
            convex = (
                cross(_direction(before, start), here) > _PARALLEL
                and cross(here, _direction(end, after)) > _PARALLEL
            )
            walls = _walls_along(Axis(start, end, 0.0), axes, overhang, mm)
            curved = bool(walls) and axes[walls[0]].arc is not None
            result.append(RoofSide(start, end, walls, can_be_gable=convex and not curved))
    return result


def _walls_along(side: Axis, axes: Sequence[Axis], overhang: float, mm: float) -> list[int]:
    """The walls whose outer face is below this side. The longest comes first."""
    found: dict[int, float] = {}
    for index, axis in enumerate(axes):
        if axis.arc:
            along, across = axis.locate(side.at(side.length / 2.0))
            inwards = side.locate(axis.at(along))[1]
            if (
                0.0 <= along <= axis.length
                and inwards > 0.0
                and abs(abs(across) - axis.half - overhang) <= (STEP_MM + 1.0) * mm
                and abs(cross(side.direction, axis.direction_at(along))) < math.sin(CURVED_SLOPE)
            ):
                found[index] = side.length
            continue
        if abs(cross(side.direction, axis.direction)) > _PARALLEL:
            continue
        (first, inwards), (last, _) = side.locate(axis.start), side.locate(axis.end)
        face = inwards - axis.half
        shared = min(max(first, last), side.length) - max(min(first, last), 0.0)
        near = overhang - STEP_MM * mm <= face <= overhang + (STEP_MM + 1.0) * mm
        if near and shared > min(2.0 * axis.half, axis.length / 2.0):
            found[index] = shared
    return sorted(found, key=lambda index: -found[index])


# --- Slopes ---


def _shed(area: Polygon, direction: float) -> Slope:
    """One slope over everything, which rises against the direction in which it falls."""
    angle = math.radians(direction)
    up = (-math.cos(angle), -math.sin(angle))
    lowest = min(dot(up, (x, y)) for x, y in area.exterior.coords)
    return Slope(Polygon(area.exterior), -lowest, *up)


def _slopes(
    model: m.BuildingModel, part: RoofPart, gabled: bool, mm: float, origin: Vec
) -> list[m.ModelIssue]:
    """Finds the slopes and lines of one part of the roof, and which of its sides are gables."""
    issues = []
    chosen: dict[int, bool] = {}
    for index, side in enumerate(part.sides):
        wall = next((model.walls[i] for i in side.walls if model.walls[i].roof_side), None)
        if wall is None:
            continue
        chosen[index] = wall.roof_side == "gable" and side.can_be_gable
        if wall.roof_side == "gable" and not side.can_be_gable:
            middle = ((wall.start[0] + wall.end[0]) / 2.0, (wall.start[1] + wall.end[1]) / 2.0)
            reason = "it is curved" if wall.bulge else "the building goes on at a corner of it"
            issue = _issue(
                "roof_gable",
                f"There is no gable above this wall, because {reason}. The roof slopes there "
                "instead.",
                [wall.id],
                middle,
            )
            if issue not in issues:
                issues.append(issue)
    near = SAME_MM * mm
    gables = {index for index, gable in chosen.items() if gable}
    found = _found(part, gables, near)
    if found and gabled:
        ends = _ends(part, found, gables, chosen)
        # Mostly all of them work at once. If not, those that do.
        together = _found(part, gables | set(ends), near)
        if together:
            found, gables = together, gables | set(ends)
        else:
            for index in ends:
                if single := _found(part, gables | {index}, near):
                    found, gables = single, gables | {index}
    if found is None:
        x, y = part.area.representative_point().coords[0]
        issues.append(
            _issue(
                "roof_form",
                "There is no closed roof with these gables. Let the roof slope above more walls.",
                location=(x + origin[0], y + origin[1]),
            )
        )
        return issues
    for index in gables:
        part.sides[index].gable = True
    part.slopes = [
        _slope(face.side, found, face.loops) for face in found.faces if not face.side.gable
    ]
    part.lines = _lines(found, near)
    return issues


def _found(part: RoofPart, gables: set[int], near: float) -> Slopes | None:
    rings: list[list[Side]] = []
    for index, side in enumerate(part.sides):
        if not rings or rings[-1][-1].end != side.start:
            rings.append([])
        rings[-1].append(Side(side.start, side.end, index in gables))
    try:
        return find_slopes(rings, near)
    except SlopeError:
        return None


def _ends(part: RoofPart, found: Slopes, gables: set[int], chosen: dict[int, bool]) -> list[int]:
    """Where a ridge ends in a triangle, there can be a gable instead. The shortest come first."""
    triangles = set()
    for face in found.faces:
        loop = face.loops[0]
        if len(face.loops) == 1 and len(loop) == 3 and not face.side.gable:
            corners = [found.points[node] for node in loop]
            triangles |= {(corners[i], corners[(i + 1) % 3]) for i in range(3)}
    candidates = [
        index
        for index, side in enumerate(part.sides)
        if side.can_be_gable and index not in chosen and (side.start, side.end) in triangles
    ]
    result: list[int] = []
    taken = {point for i in gables for point in (part.sides[i].start, part.sides[i].end)}
    for index in sorted(
        candidates, key=lambda i: (round(math.dist(part.sides[i].start, part.sides[i].end)), i)
    ):
        side = part.sides[index]
        # Two gables next to each other would leave a slope without its other half.
        if side.start not in taken and side.end not in taken:
            result.append(index)
            taken |= {side.start, side.end}
    return result


def _slope(side: Side, found: Slopes, loops: list[list[int]]) -> Slope:
    rings = [[found.points[node] for node in loop] for loop in loops]
    (dx, dy) = _direction(side.start, side.end)
    inwards = (-dy, dx)
    return Slope(Polygon(rings[0], rings[1:]), -dot(inwards, side.start), *inwards)


def _lines(found: Slopes, near: float) -> list[RoofLine]:
    """Where two slopes meet."""
    owner = {
        (loop[i], loop[(i + 1) % len(loop)]): face.side
        for face in found.faces
        if not face.side.gable
        for loop in face.loops
        for i in range(len(loop))
    }
    result = []
    for (a, b), left in owner.items():
        right = owner.get((b, a))
        if right is None or a > b:
            continue
        start, end = found.points[a], found.points[b]
        ahead = _direction(start, end)
        # On the left of the line, the roof is the lower one of both slopes, except in a valley.
        rises = [dot(ahead, _direction(side.start, side.end)) for side in (left, right)]
        kind: m.RoofLineKind = "valley"
        if rises[0] < rises[1]:
            level = abs(found.depths[a] - found.depths[b]) <= near
            kind = "ridge" if level else "hip"
        result.append(RoofLine(kind, start, end))
    return result
