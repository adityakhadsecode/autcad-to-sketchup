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

from app.geometry.diagnostics import plural
from app.geometry.overlay import GRID_MM, difference, differences, union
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

Vec = tuple[float, float]


def cross(a: Vec, b: Vec) -> float:
    return a[0] * b[1] - a[1] * b[0]


def dot(a: Vec, b: Vec) -> float:
    return a[0] * b[0] + a[1] * b[1]


@dataclass(frozen=True)
class Axis:
    """Centre line of a wall in local coordinates."""

    start: Vec
    end: Vec
    #: Half the thickness; a hairline for walls whose thickness is unknown.
    half: float
    length: float = field(init=False)
    direction: Vec = field(init=False)

    def __post_init__(self) -> None:
        dx, dy = self.end[0] - self.start[0], self.end[1] - self.start[1]
        length = math.hypot(dx, dy)
        object.__setattr__(self, "length", length)
        object.__setattr__(self, "direction", (dx / length, dy / length) if length else (1.0, 0.0))

    @property
    def normal(self) -> Vec:
        return (-self.direction[1], self.direction[0])

    def at(self, along: float, across: float = 0.0) -> Vec:
        (dx, dy), (nx, ny) = self.direction, self.normal
        return (
            self.start[0] + along * dx + across * nx,
            self.start[1] + along * dy + across * ny,
        )

    def locate(self, point: Vec) -> tuple[float, float]:
        """Position of a point along and across the wall."""
        offset = (point[0] - self.start[0], point[1] - self.start[1])
        return dot(offset, self.direction), dot(offset, self.normal)

    def quad(self) -> Polygon:
        return self.strip(0.0, self.length, self.half)

    def strip(self, low: float, high: float, half: float) -> Polygon:
        """The part between two places along the wall."""
        return Polygon(
            [self.at(low, -half), self.at(high, -half), self.at(high, half), self.at(low, half)]
        )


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


def model_origin(model: m.BuildingModel) -> Vec:
    """Large map coordinates would cost precision in area and intersection formulas."""
    points = [point for wall in model.walls for point in (wall.start, wall.end)]
    points += [_shape_points(column.shape)[0] for column in model.columns]
    if not points:
        return (0.0, 0.0)
    xs, ys = zip(*points, strict=True)
    return ((min(xs) + max(xs)) / 2.0, (min(ys) + max(ys)) / 2.0)


def _shape_points(shape: m.PolygonShape | m.CircleShape) -> list[Vec]:
    return [shape.center] if isinstance(shape, m.CircleShape) else list(shape.points)


def column_polygon(shape: m.PolygonShape | m.CircleShape, origin: Vec) -> Polygon:
    points = [(x - origin[0], y - origin[1]) for x, y in _shape_points(shape)]
    if isinstance(shape, m.CircleShape):
        return Point(points[0]).buffer(shape.radius, quad_segs=16)
    polygon = Polygon(points)
    return polygon if polygon.is_valid else polygon.convex_hull


# --- Wall joints ---


@dataclass(frozen=True)
class _End:
    wall: int
    at_start: bool
    #: Direction from the joint into the wall.
    outward: Vec
    half: float


def cluster(points: Sequence[Vec], tolerance: float) -> list[list[int]]:
    """Groups points that lie within `tolerance` of each other, also through other points."""
    if not points:
        return []
    geometry = shapely.points(np.array(points))
    left, right = STRtree(geometry).query(geometry, predicate="dwithin", distance=tolerance)
    parent = list(range(len(points)))

    def find(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    for a, b in zip(left.tolist(), right.tolist(), strict=True):
        if a < b:
            parent[find(b)] = find(a)
    groups: dict[int, list[int]] = defaultdict(list)
    for index in range(len(points)):
        groups[find(index)].append(index)
    return list(groups.values())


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
            candidate = (p[0] + ax * along, p[1] + ay * along)
            # Behind the joint the faces meet at the outer tip, which can be arbitrarily far away.
            reach = math.hypot(candidate[0] - node[0], candidate[1] - node[1])
            if along >= 0.0 or reach <= MITRE_LIMIT * max(first.half, second.half):
                corner = candidate
        if corner:
            corners[first][0].append(corner)
            corners[second][1].append(corner)
        else:
            corners[first][0].append(p)
            corners[second][1].append(q)
            if turn < 0.0 or (abs(turn) <= _PARALLEL and first.half != second.half):
                # Cut-off tip: the first wall also covers the triangle between both faces.
                corners[first][0].insert(0, q)
    return corners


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
            dx, dy = axis.direction
            outward = (dx, dy) if at_start else (-dx, -dy)
            ends.append(_End(index // 2, at_start, outward, axis.half))
        for end, sides in _joint_corners(node, ends).items():
            side = 0 if end.at_start else 1
            corners[end.wall][side] = sides
            nodes[(end.wall, side)] = node

    outlines = []
    for index, axis in enumerate(axes):
        start, end = corners[index]
        ring: list[Vec] = []
        if start:
            left, right = start
            ring += [*reversed(left), nodes[(index, 0)], *right]
        else:
            ring += [axis.at(0.0, axis.half), axis.at(0.0, -axis.half)]
        if end:
            left, right = end
            ring += [*reversed(left), nodes[(index, 1)], *right]
        else:
            ring += [axis.at(axis.length, -axis.half), axis.at(axis.length, axis.half)]
        outline = Polygon(ring)
        # Very short walls between wide ones can fold over themselves.
        outlines.append(outline if outline.is_valid and outline.area > 0 else axis.quad())
    return outlines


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
        if abs(cross(axes[a].direction, axes[b].direction)) < 0.1 and shared > 0.2 * smaller:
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


def polygon_parts(geometry) -> list[Polygon]:
    return [
        part
        for part in shapely.get_parts(geometry)
        if part.geom_type == "Polygon" and not part.is_empty
    ]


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
    hairline = CRACK_MM / MM_PER_UNIT[model.unit] / 2.0
    return [
        Axis(
            (wall.start[0] - origin[0], wall.start[1] - origin[1]),
            (wall.end[0] - origin[0], wall.end[1] - origin[1]),
            (wall.thickness or 0.0) / 2.0 or hairline,
        )
        for wall in model.walls
    ]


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
    columns = [column_polygon(column.shape, origin) for column in model.columns]
    footprints, stacked = wall_footprints(axes, columns, mm)
    solid = union([*footprints, *columns], GRID_MM * mm)
    if not solid.is_empty:
        solid = _close_cracks(solid, CRACK_MM * mm)
    return PlanGeometry(
        origin=origin,
        axes=axes,
        footprints=footprints,
        solid=solid,
        spaces=_find_spaces(solid, MIN_ROOM_M2 * (1000.0 * mm) ** 2),
        exposure=_exposures(axes, solid, mm),
        stacked=stacked,
    )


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
        *_opening_issues(model, mm),
        *_height_issues(model, mm),
        *_joint_issues(model, plan, mm),
        *_overlap_issues(model, plan),
        *_loose_ends(model, plan, mm),
        *room_issues,
    ]
    return m.Resolution(walls=walls, rooms=rooms, issues=issues, missing=missing_heights(model))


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
        axis = Axis(walls[wall_id].start, walls[wall_id].end, 0.0)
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
                location=Axis(wall.start, wall.end, 0.0).at(opening.position),
            )
        )
    return issues


def _joint_issues(model: m.BuildingModel, plan: PlanGeometry, mm: float) -> list[m.ModelIssue]:
    """Openings that cut into the corner with another wall, or into a column."""
    places = {wall.id: index for index, wall in enumerate(model.walls)}
    openings = [opening for opening in model.openings if opening.wall_id in places]
    if not openings:
        return []
    columns = [column_polygon(column.shape, plan.origin) for column in model.columns]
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


def _overlap_issues(model: m.BuildingModel, plan: PlanGeometry) -> list[m.ModelIssue]:
    return [
        m.ModelIssue(
            code="walls_overlap",
            severity="warning",
            message="Two walls lie on top of each other.",
            element_ids=[model.walls[a].id, model.walls[b].id],
            location=_middle(model.walls[min((a, b), key=lambda i: plan.axes[i].length)]),
        )
        for a, b in plan.stacked
    ]


def _middle(wall: m.Wall) -> Vec:
    return ((wall.start[0] + wall.end[0]) / 2.0, (wall.start[1] + wall.end[1]) / 2.0)


def _loose_ends(model: m.BuildingModel, plan: PlanGeometry, mm: float) -> list[m.ModelIssue]:
    """Wall ends that stop shortly before another wall in their direction."""
    if len(plan.axes) < 2:
        return []
    quads = [axis.quad() for axis in plan.axes]
    columns = [column_polygon(column.shape, plan.origin) for column in model.columns]
    tree = STRtree([*quads, *columns])
    issues = []
    for index, axis in enumerate(plan.axes):
        dx, dy = axis.direction
        for point, sign in ((axis.start, -1.0), (axis.end, 1.0)):
            touching = tree.query(Point(point), predicate="dwithin", distance=CRACK_MM * mm)
            if any(other != index for other in touching.tolist()):
                continue
            reach = NEAR_MISS_MM * mm
            ahead = (point[0] + sign * dx * reach, point[1] + sign * dy * reach)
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
