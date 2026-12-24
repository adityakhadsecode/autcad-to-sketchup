"""Compares a detected building model with the plan it was drawn from.

Walls are compared by length: points along every true wall must lie on a detected wall with the same
direction and thickness, and the other way round. This does not depend on where a wall is split.
"""

import math
from dataclasses import dataclass, field

from shapely import Point, Polygon, box

from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT
from evaluation.draw import Style
from evaluation.plans import Plan, TrueOpening, TrueWall, Vec

STEP_MM = 100.0
AXIS_TOLERANCE_MM = 25.0
THICKNESS_TOLERANCE_MM = 12.0
OPENING_TOLERANCE_MM = 80.0


@dataclass
class Tally:
    """`found` true items out of `expected`; `right` detected ones out of `detected`."""

    found: float = 0.0
    expected: float = 0.0
    right: float = 0.0
    detected: float = 0.0

    def __iadd__(self, other: "Tally") -> "Tally":
        self.found += other.found
        self.expected += other.expected
        self.right += other.right
        self.detected += other.detected
        return self

    @property
    def recall(self) -> float:
        return self.found / self.expected if self.expected else 1.0

    @property
    def precision(self) -> float:
        return self.right / self.detected if self.detected else 1.0


@dataclass
class Score:
    walls: Tally = field(default_factory=Tally)
    #: Share of the correctly found wall length with the right external/internal class.
    exposure: Tally = field(default_factory=Tally)
    openings: Tally = field(default_factory=Tally)
    #: Openings found in the right place, whatever their kind.
    places: Tally = field(default_factory=Tally)
    swings: Tally = field(default_factory=Tally)
    columns: Tally = field(default_factory=Tally)
    stairs: Tally = field(default_factory=Tally)
    rooms: Tally = field(default_factory=Tally)
    names: Tally = field(default_factory=Tally)
    #: Where a layer or block says that something is furniture.
    furniture: Tally = field(default_factory=Tally)

    def __iadd__(self, other: "Score") -> "Score":
        for name, tally in vars(self).items():
            tally += getattr(other, name)
        return self


def _local(style: Style):
    """Drawing coordinates back to plan millimetres."""
    angle = math.radians(-style.rotation)
    cos, sin = math.cos(angle), math.sin(angle)

    def convert(point: Vec, mm: float) -> Vec:
        x, y = point[0] * mm - style.offset[0], point[1] * mm - style.offset[1]
        return (x * cos - y * sin, x * sin + y * cos)

    return convert


def score(plan: Plan, style: Style, model: m.BuildingModel, resolution: m.Resolution) -> Score:
    mm = MM_PER_UNIT[model.unit]
    local = _local(style)

    def at(point: Vec) -> Vec:
        return local(point, mm)

    exposure = {item.wall_id: item.exposure for item in resolution.walls}
    detected = [
        TrueWall(at(wall.start), at(wall.end), (wall.thickness or 0) * mm, False)
        for wall in model.walls
    ]
    outside = [exposure.get(wall.id) == "external" for wall in model.walls]
    result = Score()
    posts = [Point(c.center).buffer(c.size / 2 * 1.45) for c in plan.columns]
    for wall in plan.walls:
        for point in _samples(wall):
            if any(post.contains(Point(point)) for post in posts):
                continue
            result.walls.expected += 1
            match = _covering(point, wall, detected)
            if match is not None:
                result.walls.found += 1
                result.exposure.expected += 1
                result.exposure.found += outside[match] == wall.external
    for wall in detected:
        for point in _samples(wall):
            if any(post.contains(Point(point)) for post in posts):
                continue
            result.walls.detected += 1
            result.walls.right += _covering(point, wall, plan.walls) is not None
    result.exposure.right, result.exposure.detected = (
        result.exposure.found,
        result.exposure.expected,
    )

    index = {wall.id: i for i, wall in enumerate(model.walls)}
    placed = [
        (item, detected[index[item.wall_id]], item.position * mm, item.width * mm)
        for item in model.openings
    ]
    _score_openings(plan, placed, style.doors == "gap", result)

    _match_points(
        result.columns,
        [column.center for column in plan.columns],
        [at(_center(column.shape)) for column in model.columns],
        60.0,
    )
    _match_points(
        result.stairs,
        [stair.outline.centroid.coords[0] for stair in plan.stairs],
        [Polygon([at(p) for p in stair.outline]).centroid.coords[0] for stair in model.stairs],
        250.0,
    )
    # Without a thickness, rooms reach to the centre lines.
    tolerance = 0.25 if style.walls == "single" else 0.03
    _score_rooms(plan, model, resolution, at, mm, tolerance, result)
    _score_furniture(plan, style, model, at, result.furniture)
    return result


def _center(shape: m.PolygonShape | m.CircleShape) -> Vec:
    if isinstance(shape, m.CircleShape):
        return shape.center
    return Polygon(shape.points).centroid.coords[0]


def _samples(wall: TrueWall) -> list[Vec]:
    count = max(1, round(wall.length / STEP_MM))
    return [wall.at(wall.length * (i + 0.5) / count) for i in range(count)]


def _covering(point: Vec, wall: TrueWall, others: list[TrueWall]) -> int | None:
    for index, other in enumerate(others):
        # Walls drawn as single lines have no thickness to compare.
        known = other.thickness and wall.thickness
        if known and abs(other.thickness - wall.thickness) > THICKNESS_TOLERANCE_MM:
            continue
        if not other.length:
            continue
        ux, uy = _direction(other)
        vx, vy = _direction(wall)
        if abs(ux * vy - uy * vx) > 0.02:
            continue
        dx, dy = point[0] - other.start[0], point[1] - other.start[1]
        along, across = dx * ux + dy * uy, dy * ux - dx * uy
        if abs(across) <= AXIS_TOLERANCE_MM and -30 <= along <= other.length + 30:
            return index
    return None


def _direction(wall: TrueWall) -> Vec:
    return (
        (wall.end[0] - wall.start[0]) / wall.length,
        (wall.end[1] - wall.start[1]) / wall.length,
    )


def _score_openings(plan: Plan, placed: list, no_doors: bool, result: Score) -> None:
    result.openings.expected += len(plan.openings)
    result.places.expected += len(plan.openings)
    result.openings.detected += len(placed)
    result.places.detected += len(placed)
    free = list(placed)
    for truth in plan.openings:
        center = plan.walls[truth.wall].at(truth.position)
        for entry in free:
            item, wall, position, width = entry
            if (
                math.dist(wall.at(position), center) <= OPENING_TOLERANCE_MM
                and abs(width - truth.width) <= OPENING_TOLERANCE_MM
            ):
                free.remove(entry)
                result.places.found += 1
                result.places.right += 1
                expected = "opening" if no_doors and truth.kind == "door" else truth.kind
                same = item.kind == expected
                result.openings.found += same
                result.openings.right += same
                if truth.kind == "door" and not no_doors and truth.leaf != "sliding" and same:
                    result.swings.expected += 1
                    result.swings.detected += 1
                    good = _same_swing(plan.walls[truth.wall], truth, wall, item)
                    result.swings.found += good
                    result.swings.right += good
                break


def _same_swing(true_wall: TrueWall, truth: TrueOpening, wall: TrueWall, item: m.Opening) -> bool:
    if item.swing is None:
        return False
    (ux, uy), (vx, vy) = _direction(true_wall), _direction(wall)
    reversed_wall = ux * vx + uy * vy < 0
    hinge, side = item.swing.hinge, item.swing.side
    if reversed_wall:
        hinge = {"start": "end", "end": "start", "both": "both"}[hinge]
        side = {"left": "right", "right": "left"}[side]
    expected = "both" if truth.leaf == "double" else truth.hinge
    return (hinge, side) == (expected, truth.side)


def _match_points(tally: Tally, truth: list[Vec], detected: list[Vec], tolerance: float) -> None:
    tally.expected += len(truth)
    tally.detected += len(detected)
    free = list(detected)
    for point in truth:
        near = min(free, key=lambda other: math.dist(point, other), default=None)
        if near is not None and math.dist(point, near) <= tolerance:
            free.remove(near)
            tally.found += 1
            tally.right += 1


def _score_rooms(plan, model, resolution, at, mm: float, tolerance: float, result: Score) -> None:
    names = {room.id: room.name for room in model.rooms}
    spaces = [
        (Polygon([at(p) for p in room.boundary[0]]), room.area * mm * mm, room.room_id)
        for room in resolution.rooms
    ]
    result.rooms.expected += len(plan.rooms)
    result.rooms.detected += len(spaces)
    for truth in plan.rooms:
        for shape, area, room_id in spaces:
            if (
                shape.contains(Point(truth.anchor))
                and abs(area - truth.area) <= tolerance * truth.area
            ):
                result.rooms.found += 1
                result.rooms.right += 1
                result.names.expected += 1
                result.names.detected += 1
                good = names.get(room_id) == truth.name
                result.names.found += good
                result.names.right += good
                break


def _score_furniture(plan: Plan, style: Style, model: m.BuildingModel, at, tally: Tally) -> None:
    truth = []
    if style.furniture != "none" and style.layers not in ("cryptic", "zero"):
        for item in plan.furniture:
            x, y = item.corner
            truth.append(box(x, y, x + item.width, y + item.depth))
    found = [
        Point(at(piece.shape.center)).buffer(piece.shape.radius * MM_PER_UNIT[model.unit])
        if isinstance(piece.shape, m.CircleShape)
        else Polygon([at(point) for point in piece.shape.points])
        for piece in model.furniture
    ]
    tally.expected += len(truth)
    tally.detected += len(found)
    for shape in truth:
        match = next(
            (o for o in found if o.intersection(shape).area > 0.95 * o.union(shape).area), None
        )
        if match is not None:
            found.remove(match)
            tally.found += 1
            tally.right += 1


def report(scores: dict[str, Score]) -> str:
    columns = ["walls", "exposure", "openings", "places", "swings", "columns", "stairs", "rooms"]
    columns += ["names", "furniture"]
    lines = [f"{'recall / precision in %':32}" + "".join(f"{name:>14}" for name in columns)]
    for title, result in scores.items():
        cells = []
        for name in columns:
            tally: Tally = getattr(result, name)
            cells.append(f"{100 * tally.recall:6.1f}/{100 * tally.precision:5.1f}")
        lines.append(f"{title:32}" + "".join(f"{cell:>14}" for cell in cells))
    return "\n".join(lines)
