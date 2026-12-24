"""Exact 2D geometry of a building model: joined wall footprints, rooms and consistency checks.

Deterministic: the same model always gives the same result. This is also the base for extruding
walls, so footprints of different walls never overlap and leave no gaps where walls meet.
"""

import heapq
import itertools
import math
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

import numpy as np
import shapely
from shapely import MultiPolygon, Point, Polygon, STRtree

from app.geometry.axis import Arc, Axis, Vec, cluster, cross, dot
from app.geometry.diagnostics import plural
from app.geometry.furniture import furniture_issues
from app.geometry.overlay import GRID_MM, difference, differences, union
from app.geometry.roof import RoofPlan, plan_roof
from app.geometry.shapes import polygon_parts, shape_points, shape_polygon
from app.geometry.stairs import stair_issues
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT

# In millimetres. These decide what counts as touching; they are not building dimensions.
JOIN_MM = 1.0
CRACK_MM = 2.0
#: Wall ends that stop this close to another wall were probably meant to reach it.
NEAR_MISS_MM = 600.0
#: Smaller enclosed spaces are gaps between walls, not rooms.
MIN_ROOM_M2 = 0.4
#: Corners sharper than this are cut off instead of running to a long point.
MITRE_LIMIT = 4.0
_PARALLEL = 1e-3
#: Millimetres. Closer than this is only rounding.
_SAME_PLACE = 1e-6


@dataclass
class Space:
    polygon: Polygon
    label_point: Vec


@dataclass
class PlanGeometry:
    """Everything in local coordinates: drawing coordinates minus `origin`."""

    origin: Vec
    axes: list[Axis]
    footprints: list[Polygon | MultiPolygon]
    solid: Polygon | MultiPolygon
    spaces: list[Space]
    exposure: list[m.Exposure | None]
    #: Pairs of walls that lie on top of each other.
    stacked: list[tuple[int, int]]
    #: Where the slopes of the roof are, if the model has one.
    roof: RoofPlan | None = None
    roof_issues: list[m.ModelIssue] = field(default_factory=list)


def model_origin(model: m.BuildingModel) -> Vec:
    """Large map coordinates would cost precision in area and intersection formulas."""
    points = [point for wall in model.walls for point in (wall.start, wall.end)]
    points += [shape_points(column.shape)[0] for column in model.columns]
    if not points:
        return (0.0, 0.0)
    xs, ys = zip(*points, strict=True)
    return ((min(xs) + max(xs)) / 2.0, (min(ys) + max(ys)) / 2.0)


# --- Wall joints ---


@dataclass(frozen=True)
class _End:
    wall: int
    at_start: bool
    #: Direction from the joint into the wall.
    outward: Vec
    half: float
    #: The circle of the centre line, if the wall is curved.
    arc: Arc | None = None

    def radius(self, left: bool) -> float:
        """Of the face to the left or right, seen from the joint."""
        assert self.arc
        return self.arc.radius - self.arc.turn * self.half * (
            1.0 if left == self.at_start else -1.0
        )


def _joint_corners(node: Vec, ends: list[_End]) -> dict[_End, tuple[list[Vec], list[Vec]]]:
    """For each wall at a joint, its corners to the left and right, seen from the joint.

    Neighbouring faces run up to where they cross. All walls also share the joint itself, so
    together they cover it exactly once.
    """
    ordered = sorted(ends, key=lambda end: math.atan2(end.outward[1], end.outward[0]))
    corners: dict[_End, tuple[list[Vec], list[Vec]]] = {end: ([], []) for end in ordered}
    for index, first in enumerate(ordered):
        second = ordered[(index + 1) % len(ordered)]
        (ax, ay), (bx, by) = first.outward, second.outward
        # Left face of the first wall, right face of the next one counter-clockwise.
        p = (node[0] - ay * first.half, node[1] + ax * first.half)
        q = (node[0] + by * second.half, node[1] - bx * second.half)
        turn = cross(first.outward, second.outward)
        corner = None
        if abs(turn) > _PARALLEL:
            along = cross((q[0] - p[0], q[1] - p[1]), second.outward) / turn
            candidate: Vec | None = (p[0] + ax * along, p[1] + ay * along)
            if first.arc or second.arc:
                candidate = _curved_corner(node, (first, p), (second, q), candidate, along >= 0.0)
            # Behind the joint the faces meet at the outer tip, which can be arbitrarily far away.
            reach = math.dist(candidate, node) if candidate else math.inf
            if candidate and (along >= 0.0 or reach <= MITRE_LIMIT * max(first.half, second.half)):
                corner = candidate
        if corner:
            corners[first][0].append(corner)
            corners[second][1].append(corner)
        else:
            corners[first][0].append(p)
            corners[second][1].append(q)
            # Rounding leaves faces of walls in line a hair apart. A corner for that would make the
            # outline cross itself.
            wider = abs(turn) <= _PARALLEL and abs(first.half - second.half) > _SAME_PLACE
            if (turn < 0.0 or wider) and math.dist(p, q) > _SAME_PLACE:
                # Cut-off tip: the first wall also covers the triangle between both faces.
                corners[first][0].insert(0, q)
    return corners


def _curved_corner(
    node: Vec, first: tuple[_End, Vec], second: tuple[_End, Vec], straight: Vec, ahead: bool
) -> Vec | None:
    """Where the left face of the first wall meets the right face of the second one.

    `straight` is where they would meet if both went on straight from the joint. Close to the joint
    that is almost the place. Further away, the curves can meet much earlier or not at all.
    """
    (a, p), (b, q) = first, second
    if a.arc and b.arc:
        places = _circles_meet(a.arc.center, a.radius(True), b.arc.center, b.radius(False))
    elif a.arc:
        places = _line_meets(q, b.outward, a.arc.center, a.radius(True))
    else:
        assert b.arc
        places = _line_meets(p, a.outward, b.arc.center, b.radius(False))
    if math.dist(node, straight) <= MITRE_LIMIT * max(a.half, b.half):
        return min(places, key=lambda place: math.dist(place, straight), default=None)
    onwards = (a.outward[0] + b.outward[0], a.outward[1] + b.outward[1])
    sign = 1.0 if ahead else -1.0
    places = [
        place
        for place in places
        if sign * dot((place[0] - node[0], place[1] - node[1]), onwards) > 0.0
    ]
    return min(places, key=lambda place: math.dist(place, node), default=None)


def _line_meets(point: Vec, direction: Vec, center: Vec, radius: float) -> list[Vec]:
    away = (point[0] - center[0], point[1] - center[1])
    middle = -dot(away, direction)
    left = radius**2 - cross(away, direction) ** 2
    if left < 0.0:
        return []
    return [
        (point[0] + along * direction[0], point[1] + along * direction[1])
        for along in (middle - math.sqrt(left), middle + math.sqrt(left))
    ]


def _circles_meet(center: Vec, radius: float, other: Vec, other_radius: float) -> list[Vec]:
    apart = math.dist(center, other)
    if apart < 1e-9 * radius:
        return []
    along = (apart**2 + radius**2 - other_radius**2) / (2.0 * apart)
    left = radius**2 - along**2
    if left < 0.0:
        return []
    ux, uy = (other[0] - center[0]) / apart, (other[1] - center[1]) / apart
    x, y = center[0] + along * ux, center[1] + along * uy
    across = math.sqrt(left)
    return [(x - across * uy, y + across * ux), (x + across * uy, y - across * ux)]


def _outlines(axes: Sequence[Axis], join: float) -> list[Polygon]:
    """Footprints with joined corners. They still overlap where walls cross or end in a wall."""
    points = [point for axis in axes for point in (axis.start, axis.end)]
    corners: list[list[tuple[list[Vec], list[Vec]] | None]] = [[None, None] for _ in axes]
    nodes: dict[tuple[int, int], Vec] = {}
    for group in cluster(points, join):
        if len(group) < 2 or len({index // 2 for index in group}) < len(group):
            continue
        node = points[group[0]]
        ends = []
        for index in group:
            axis = axes[index // 2]
            at_start = index % 2 == 0
            outward = axis.outward(at_end=not at_start)
            ends.append(_End(index // 2, at_start, outward, axis.half, axis.arc))
        for end, sides in _joint_corners(node, ends).items():
            side = 0 if end.at_start else 1
            corners[end.wall][side] = sides
            nodes[(end.wall, side)] = node

    outlines = []
    for index, axis in enumerate(axes):
        start, end = corners[index]
        # From the left face around the start to the right one, and back around the end.
        first = [axis.at(0.0, axis.half), axis.at(0.0, -axis.half)]
        if start:
            left, right = start
            first = [*reversed(left), nodes[(index, 0)], *right]
        last = [axis.at(axis.length, -axis.half), axis.at(axis.length, axis.half)]
        if end:
            left, right = end
            last = [*reversed(left), nodes[(index, 1)], *right]
        outline = Polygon(
            [
                *first,
                *_between(axis, first[-1], last[0], -axis.half),
                *last,
                *reversed(_between(axis, first[0], last[-1], axis.half)),
            ]
        )
        outlines.append(_without_folds(outline, 2.0 * axis.half * join) or axis.quad())
    return outlines


def _without_folds(outline: Polygon, negligible: float) -> Polygon | None:
    """An outline that does not cross itself, or None if more than a negligible area is lost.

    Where walls in line are not equally thick, or a joint is not exact, corners can be a hair out of
    order. Very short walls between wide ones can fold over themselves as a whole.
    """
    if outline.is_valid:
        return outline if outline.area > 0.0 else None
    parts = shapely.get_parts(
        shapely.make_valid(outline, method="structure", keep_collapsed=False)
    ).tolist()
    parts = sorted((part for part in parts if part.area > 0.0), key=lambda part: -part.area)
    if not parts or sum(part.area for part in parts[1:]) > negligible:
        return None
    return Polygon(parts[0].exterior)


def _between(axis: Axis, first: Vec, last: Vec, across: float) -> list[Vec]:
    """The corners of a curved face between two corners at its ends."""
    if axis.arc is None:
        return []
    return axis.between(axis.locate(first)[0], axis.locate(last)[0], across)


def _separate(
    axes: Sequence[Axis], outlines: list[Polygon], join: float, grid: float
) -> tuple[list[Polygon | MultiPolygon], list[tuple[int, int]]]:
    """Removes overlaps: a wall that ends inside another one stops at its face.

    Also returns pairs of parallel walls that lie on top of each other, a mistake in the plan.
    """
    if not outlines:
        return [], []
    tree = STRtree(outlines)
    left, right = tree.query(outlines, predicate="intersects")
    overlapping: dict[int, set[int]] = defaultdict(set)
    before: dict[int, set[int]] = defaultdict(set)
    stacked = []
    for a, b in zip(left.tolist(), right.tolist(), strict=True):
        if a >= b:
            continue
        shared = outlines[a].intersection(outlines[b]).area
        if shared <= join * join:
            continue
        overlapping[a].add(b)
        overlapping[b].add(a)
        smaller = min(outlines[a].area, outlines[b].area)
        if shared > 0.2 * smaller and _is_along(axes[a], axes[b], outlines[a], outlines[b]):
            stacked.append((a, b))
        a_ends, b_ends = _ends_inside(axes[a], axes[b], join), _ends_inside(axes[b], axes[a], join)
        if a_ends and not b_ends:
            before[a].add(b)
        elif b_ends and not a_ends:
            before[b].add(a)

    rank = {index: (-axis.half, -axis.length, index) for index, axis in enumerate(axes)}
    placed: set[int] = set()
    result: list[Polygon | MultiPolygon] = list(outlines)
    for index in _ordered(overlapping, before, rank):
        earlier = [outlines[other] for other in overlapping[index] if other in placed]
        if earlier:
            result[index] = difference(outlines[index], union(earlier, grid), grid)
        placed.add(index)
    return result, stacked


def _is_along(axis: Axis, other: Axis, outline: Polygon, other_outline: Polygon) -> bool:
    """Whether two walls go in the same direction where they overlap."""
    if axis.arc is None and other.arc is None:
        directions = (axis.direction, other.direction)
    else:
        middle = outline.intersection(other_outline).centroid
        place = (middle.x, middle.y)
        directions = tuple(line.direction_at(line.locate(place)[0]) for line in (axis, other))
    return abs(cross(*directions)) < 0.1


def _ends_inside(axis: Axis, other: Axis, join: float) -> bool:
    for point in (axis.start, axis.end):
        along, across = other.locate(point)
        if abs(across) <= other.half + join and other.half < along < other.length - other.half:
            return True
    return False


def _ordered(items: Iterable[int], before: dict[int, set[int]], rank: dict) -> Iterable[int]:
    """Items so that those in `before[x]` precede x. Circular requests are broken by rank."""
    waiting = {item: set(before.get(item, ())) for item in items}
    queue = [(rank[item], item) for item, needed in waiting.items() if not needed]
    heapq.heapify(queue)
    followers: dict[int, list[int]] = defaultdict(list)
    for item, needed in waiting.items():
        for other in needed:
            followers[other].append(item)
    done: set[int] = set()
    while len(done) < len(waiting):
        if queue:
            item = heapq.heappop(queue)[1]
        else:
            item = min((other for other in waiting if other not in done), key=rank.__getitem__)
        if item in done:
            continue
        done.add(item)
        yield item
        for follower in followers[item]:
            waiting[follower].discard(item)
            if not waiting[follower] and follower not in done:
                heapq.heappush(queue, (rank[follower], follower))


# --- Spaces ---


def _holes(solid) -> list[Polygon]:
    return [Polygon(ring) for part in polygon_parts(solid) for ring in part.interiors]


def _close_cracks(solid, width: float):
    """Fills cracks narrower than `width`, but only when that encloses more rooms."""
    closed = solid.buffer(width / 2.0, join_style="mitre").buffer(-width / 2.0, join_style="mitre")
    if not closed.is_valid:
        # Mitred corners next to each other can cross.
        closed = shapely.make_valid(closed, method="structure", keep_collapsed=False)
    minimum = width * width * 100.0
    count = sum(hole.area > minimum for hole in _holes(solid))
    return closed if sum(hole.area > minimum for hole in _holes(closed)) > count else solid


def _find_spaces(solid, minimum_area: float) -> list[Space]:
    spaces = []
    for hole in _holes(solid):
        if hole.area < minimum_area:
            continue
        # Free-standing walls and columns inside a room do not belong to it.
        space = hole.difference(solid)
        if space.geom_type != "Polygon":
            space = max(polygon_parts(space), key=lambda part: part.area, default=None)
        if space is None or space.area < minimum_area:
            continue
        radius = shapely.maximum_inscribed_circle(space, tolerance=math.sqrt(space.area) / 50.0)
        spaces.append(Space(space, radius.coords[0]))
    return sorted(spaces, key=lambda item: -item.polygon.area)


def _exposures(axes: Sequence[Axis], solid, mm: float) -> list[m.Exposure | None]:
    """Looks at both sides of each wall: outside of the building, or a room."""
    if not axes or solid.is_empty:
        return [None] * len(axes)
    step, reach = 500.0 * mm, 10.0 * mm
    building = union([Polygon(part.exterior) for part in polygon_parts(solid)], GRID_MM * mm)
    points: list[Vec] = []
    owner: list[tuple[int, int]] = []
    for index, axis in enumerate(axes):
        count = min(40, max(3, round(axis.length / step)))
        for side, across in enumerate((axis.half + reach, -axis.half - reach)):
            for position in range(count):
                points.append(axis.at(axis.length * (position + 0.5) / count, across))
                owner.append((index, side))
    xs, ys = np.array(points).T
    shapely.prepare([building, solid])
    inside = shapely.contains_xy(building, xs, ys)
    covered = shapely.contains_xy(solid, xs, ys)
    tally = np.zeros((len(axes), 2, 2), dtype=int)
    for (index, side), is_inside, is_covered in zip(owner, inside, covered, strict=True):
        if not is_covered:
            tally[index, side, int(is_inside)] += 1
    result: list[m.Exposure | None] = []
    for sides in tally:
        outside = [counts[0] > 0.25 * counts.sum() for counts in sides]
        enclosed = [counts[1] > 0.25 * counts.sum() for counts in sides]
        if any(outside) and any(enclosed):
            result.append("external")
        elif any(enclosed) and not any(outside):
            result.append("internal")
        else:
            result.append(None)
    return result


def local_axes(model: m.BuildingModel, origin: Vec) -> list[Axis]:
    """Centre lines relative to `origin`. Walls without a thickness become hairlines."""
    mm = 1.0 / MM_PER_UNIT[model.unit]
    return [wall_axis(wall, mm, origin) for wall in model.walls]


def wall_axis(wall: m.Wall, mm: float, origin: Vec = (0.0, 0.0)) -> Axis:
    return Axis.curved(
        (wall.start[0] - origin[0], wall.start[1] - origin[1]),
        (wall.end[0] - origin[0], wall.end[1] - origin[1]),
        (wall.thickness or CRACK_MM * mm) / 2.0,
        wall.bulge,
        mm,
    )


def wall_footprints(
    axes: Sequence[Axis], columns: Sequence[Polygon | MultiPolygon], mm: float
) -> tuple[list[Polygon | MultiPolygon], list[tuple[int, int]]]:
    """Footprints that touch but do not overlap, and pairs of walls that lie on each other."""
    join, grid = JOIN_MM * mm, GRID_MM * mm
    footprints, stacked = _separate(axes, _outlines(axes, join), join, grid)
    if columns and footprints:
        # Walls stop at the faces of columns.
        footprints = list(differences(footprints, union(columns, grid), grid))
    return footprints, stacked


def build_plan(model: m.BuildingModel) -> PlanGeometry:
    mm = 1.0 / MM_PER_UNIT[model.unit]
    origin = model_origin(model)
    axes = local_axes(model, origin)
    columns = [shape_polygon(column.shape, origin) for column in model.columns]
    footprints, stacked = wall_footprints(axes, columns, mm)
    solid = union([*footprints, *columns], GRID_MM * mm)
    if not solid.is_empty:
        solid = _close_cracks(solid, CRACK_MM * mm)
    plan = PlanGeometry(
        origin=origin,
        axes=axes,
        footprints=footprints,
        solid=solid,
        spaces=_find_spaces(solid, MIN_ROOM_M2 * (1000.0 * mm) ** 2),
        exposure=_exposures(axes, solid, mm),
        stacked=stacked,
    )
    plan.roof, plan.roof_issues = plan_roof(model, axes, enclosing_outlines(plan), origin)
    return plan


# --- Result ---


def polygon_rings(polygon: Polygon, origin: Vec) -> m.Polygon:
    """Rings without the repeated last point and without points in the middle of a straight edge."""
    return [
        [(x + origin[0], y + origin[1]) for x, y in ring.coords[:-1]] for ring in _rings(polygon)
    ]


def _rings(polygon: Polygon):
    clean = polygon.simplify(0.0)
    clean = polygon if clean.is_empty else clean.normalize()
    return [clean.exterior, *clean.interiors]


def enclosing_outlines(plan: PlanGeometry) -> list[Polygon]:
    """The outer edge of every part of the building that has a room in it."""
    outlines = [Polygon(part.exterior) for part in polygon_parts(plan.solid)]
    return [
        outline
        for outline in outlines
        if any(outline.contains(space.polygon.representative_point()) for space in plan.spaces)
    ]


def _resolved_roofs(model: m.BuildingModel, plan: PlanGeometry) -> list[m.ResolvedRoof]:
    origin = plan.origin
    return [
        m.ResolvedRoof(
            outline=polygon_rings(part.area, origin),
            sides=[
                m.ResolvedRoofSide(
                    start=_drawn(side.start, origin),
                    end=_drawn(side.end, origin),
                    wall_ids=[model.walls[index].id for index in side.walls],
                    gable=side.gable,
                    can_be_gable=side.can_be_gable,
                )
                for side in part.sides
            ],
            lines=[
                m.ResolvedRoofLine(
                    kind=line.kind, start=_drawn(line.start, origin), end=_drawn(line.end, origin)
                )
                for line in part.lines
            ],
        )
        for part in (plan.roof.parts if plan.roof else [])
    ]


def resolve(model: m.BuildingModel, plan: PlanGeometry | None = None) -> m.Resolution:
    plan = plan or build_plan(model)
    mm = 1.0 / MM_PER_UNIT[model.unit]
    smallest = (JOIN_MM * mm) ** 2
    walls = [
        m.ResolvedWall(
            wall_id=wall.id,
            footprint=[
                polygon_rings(part, plan.origin)
                for part in polygon_parts(footprint)
                if part.area > smallest and wall.thickness
            ],
            exposure=exposure,
        )
        for wall, footprint, exposure in zip(
            model.walls, plan.footprints, plan.exposure, strict=True
        )
    ]
    owners, room_issues = _name_spaces(model, plan)
    rooms = [
        m.ResolvedRoom(
            room_id=owner,
            boundary=polygon_rings(space.polygon, plan.origin),
            area=space.polygon.area,
            label_point=(
                space.label_point[0] + plan.origin[0],
                space.label_point[1] + plan.origin[1],
            ),
        )
        for space, owner in zip(plan.spaces, owners, strict=True)
    ]
    issues = [
        *_thickness_issues(model),
        *_curve_issues(model, mm),
        *_opening_issues(model, mm),
        *_height_issues(model, mm),
        *_joint_issues(model, plan, mm),
        *_overlap_issues(model, plan, mm),
        *_loose_ends(model, plan, mm),
        *stair_issues(model, plan.origin, plan.solid),
        *furniture_issues(model, plan.origin, plan.solid),
        *room_issues,
        *plan.roof_issues,
    ]
    return m.Resolution(
        walls=walls,
        rooms=rooms,
        roofs=_resolved_roofs(model, plan),
        issues=issues,
        missing=missing_heights(model),
    )


# --- Heights ---


def wall_height(model: m.BuildingModel, element: m.Wall | m.Column) -> float | None:
    return element.height or model.heights.wall


def opening_span(model: m.BuildingModel, opening: m.Opening) -> tuple[float | None, float | None]:
    """Lower and upper edge above the floor. None where nobody has said."""
    heights = model.heights
    if opening.kind == "window":
        bottom = heights.window_sill if opening.sill is None else opening.sill
        usual = heights.window_head
    else:
        bottom = opening.sill or 0.0
        usual = heights.door if opening.kind == "door" else heights.opening
    if opening.height is None:
        return bottom, usual
    return bottom, None if bottom is None else bottom + opening.height


def missing_heights(model: m.BuildingModel) -> list[m.MissingHeight]:
    lacking: dict[str, list[str]] = defaultdict(list)
    for element in (*model.walls, *model.columns):
        if wall_height(model, element) is None:
            lacking["wall"].append(element.id)
    for opening in model.openings:
        bottom, _ = opening_span(model, opening)
        if bottom is None:
            lacking["window_sill"].append(opening.id)
        if opening.height is None:
            key = "window_head" if opening.kind == "window" else opening.kind
            if getattr(model.heights, key) is None:
                lacking[key].append(opening.id)
    order = ("wall", "door", "window_sill", "window_head", "opening")
    return [m.MissingHeight(height=key, element_ids=lacking[key]) for key in order if lacking[key]]


def containing(areas: Sequence[Polygon], points: Sequence[Vec]) -> list[int | None]:
    """The area that each point lies in; the first one if there are more."""
    result: list[int | None] = [None] * len(points)
    if not areas or not points:
        return result
    hits = STRtree(areas).query(shapely.points(np.array(points)), predicate="intersects")
    for point, area in zip(*hits.tolist(), strict=True):
        known = result[point]
        result[point] = area if known is None else min(area, known)
    return result


def _name_spaces(
    model: m.BuildingModel, plan: PlanGeometry
) -> tuple[list[str | None], list[m.ModelIssue]]:
    owners: list[m.Room | None] = [None] * len(plan.spaces)
    issues = []
    anchors = [
        (room.anchor[0] - plan.origin[0], room.anchor[1] - plan.origin[1]) for room in model.rooms
    ]
    places = containing([space.polygon for space in plan.spaces], anchors)
    for room, index in zip(model.rooms, places, strict=True):
        if index is None:
            issues.append(
                m.ModelIssue(
                    code="room_not_enclosed",
                    severity="warning",
                    message=f"“{room.name}” is not enclosed by walls.",
                    element_ids=[room.id],
                    location=room.anchor,
                )
            )
        elif (first := owners[index]) is not None:
            issues.append(
                m.ModelIssue(
                    code="room_not_enclosed",
                    severity="info",
                    message=f"“{first.name}” and “{room.name}” are one space: "
                    "there is no wall between them.",
                    element_ids=[first.id, room.id],
                    location=room.anchor,
                )
            )
        else:
            owners[index] = room
    return [room.id if room else None for room in owners], issues


def _thickness_issues(model: m.BuildingModel) -> list[m.ModelIssue]:
    missing = [wall for wall in model.walls if wall.thickness is None]
    if not missing:
        return []
    one = len(missing) == 1
    return [
        m.ModelIssue(
            code="thickness_missing",
            severity="error",
            message=f"{plural(len(missing), 'wall')} drawn as a single line. "
            f"Set {'its' if one else 'their'} thickness.",
            element_ids=[wall.id for wall in missing],
        )
    ]


def _curve_issues(model: m.BuildingModel, mm: float) -> list[m.ModelIssue]:
    issues = []
    for wall in model.walls:
        arc = wall_axis(wall, mm).arc
        if arc and wall.thickness and wall.thickness / 2.0 >= 0.95 * arc.radius:
            issues.append(
                m.ModelIssue(
                    code="curve_too_tight",
                    severity="error",
                    message="A curved wall is thicker than its curve allows. Make the wall thinner "
                    "or the curve wider.",
                    element_ids=[wall.id],
                    location=_middle(wall, mm),
                )
            )
    return issues


def _opening_issues(model: m.BuildingModel, mm: float) -> list[m.ModelIssue]:
    walls = {wall.id: wall for wall in model.walls}
    by_wall: dict[str, list[m.Opening]] = defaultdict(list)
    issues = []

    def add(code: m.IssueCode, message: str, openings: list[m.Opening], location) -> None:
        issues.append(
            m.ModelIssue(
                code=code,
                severity="error",
                message=message,
                element_ids=[opening.id for opening in openings],
                location=location,
            )
        )

    for opening in model.openings:
        wall = walls.get(opening.wall_id)
        if wall is None:
            add("opening_outside_wall", f"A {opening.kind} has no wall.", [opening], None)
        else:
            by_wall[wall.id].append(opening)
    for wall_id, openings in by_wall.items():
        axis = wall_axis(walls[wall_id], mm)
        openings.sort(key=lambda opening: opening.position)
        for opening in openings:
            low = opening.position - opening.width / 2.0
            high = opening.position + opening.width / 2.0
            if low < -JOIN_MM * mm or high > axis.length + JOIN_MM * mm:
                message = f"A {opening.kind} reaches past the end of its wall."
                add("opening_outside_wall", message, [opening], axis.at(opening.position))
        for first, second in itertools.pairwise(openings):
            distance = second.position - first.position
            if (first.width + second.width) / 2.0 - distance > JOIN_MM * mm:
                message = f"A {first.kind} and a {second.kind} overlap in the same wall."
                add("openings_overlap", message, [first, second], axis.at(second.position))
    return issues


KIND_NAMES = {"door": "door", "window": "window", "opening": "passage"}


def _height_issues(model: m.BuildingModel, mm: float) -> list[m.ModelIssue]:
    walls = {wall.id: wall for wall in model.walls}
    issues = []
    for opening in model.openings:
        wall = walls.get(opening.wall_id)
        bottom, top = opening_span(model, opening)
        if wall is None or bottom is None or top is None:
            continue
        name, limit = KIND_NAMES[opening.kind], wall_height(model, wall)
        if top <= bottom:
            message = f"The top of a {name} is not above its sill."
        elif limit is not None and top > limit + JOIN_MM * mm:
            message = f"A {name} is higher than its wall."
        else:
            continue
        issues.append(
            m.ModelIssue(
                code="opening_height",
                severity="error",
                message=message,
                element_ids=[opening.id],
                location=wall_axis(wall, mm).at(opening.position),
            )
        )
    return issues


def _joint_issues(model: m.BuildingModel, plan: PlanGeometry, mm: float) -> list[m.ModelIssue]:
    """Openings that cut into the corner with another wall, or into a column."""
    places = {wall.id: index for index, wall in enumerate(model.walls)}
    openings = [opening for opening in model.openings if opening.wall_id in places]
    if not openings:
        return []
    columns = [shape_polygon(column.shape, plan.origin) for column in model.columns]
    tree = STRtree([*plan.footprints, *columns])
    issues = []
    for opening in openings:
        index = places[opening.wall_id]
        axis = plan.axes[index]
        low, high = opening.position - opening.width / 2.0, opening.position + opening.width / 2.0
        gap = axis.strip(low, high, axis.half)
        # Drawings are often off by a little.
        others = [other for other in tree.query(gap, "intersects").tolist() if other != index]
        shared = sum(tree.geometries[other].intersection(gap).area for other in others)
        if shared > CRACK_MM * mm * 2.0 * axis.half:
            issues.append(
                m.ModelIssue(
                    code="opening_at_joint",
                    severity="warning",
                    message=f"A {KIND_NAMES[opening.kind]} reaches into another wall or a column.",
                    element_ids=[opening.id],
                    location=_drawn(axis.at(opening.position), plan.origin),
                )
            )
    return issues


def _drawn(point: Vec, origin: Vec) -> Vec:
    return (point[0] + origin[0], point[1] + origin[1])


def _overlap_issues(model: m.BuildingModel, plan: PlanGeometry, mm: float) -> list[m.ModelIssue]:
    return [
        m.ModelIssue(
            code="walls_overlap",
            severity="warning",
            message="Two walls lie on top of each other.",
            element_ids=[model.walls[a].id, model.walls[b].id],
            location=_middle(model.walls[min((a, b), key=lambda i: plan.axes[i].length)], mm),
        )
        for a, b in plan.stacked
    ]


def _middle(wall: m.Wall, mm: float) -> Vec:
    axis = wall_axis(wall, mm)
    return axis.at(axis.length / 2.0)


def _loose_ends(model: m.BuildingModel, plan: PlanGeometry, mm: float) -> list[m.ModelIssue]:
    """Wall ends that stop shortly before another wall in their direction."""
    if len(plan.axes) < 2:
        return []
    quads = [axis.quad() for axis in plan.axes]
    columns = [shape_polygon(column.shape, plan.origin) for column in model.columns]
    tree = STRtree([*quads, *columns])
    issues = []
    for index, axis in enumerate(plan.axes):
        for at_end, point in enumerate((axis.start, axis.end)):
            touching = tree.query(Point(point), predicate="dwithin", distance=CRACK_MM * mm)
            if any(other != index for other in touching.tolist()):
                continue
            reach = NEAR_MISS_MM * mm
            dx, dy = axis.outward(at_end=bool(at_end))
            ahead = (point[0] - dx * reach, point[1] - dy * reach)
            ray = shapely.LineString([point, ahead])
            gaps = [
                Point(point).distance(tree.geometries[other].intersection(ray))
                for other in tree.query(ray, predicate="intersects").tolist()
                if other != index
            ]
            if gaps:
                metres = min(gaps) / mm / 1000.0
                issues.append(
                    m.ModelIssue(
                        code="wall_end_loose",
                        severity="warning",
                        message=f"A wall stops {metres:.2f} m before the next one.",
                        element_ids=[model.walls[index].id],
                        location=(point[0] + plan.origin[0], point[1] + plan.origin[1]),
                    )
                )
    return issues
