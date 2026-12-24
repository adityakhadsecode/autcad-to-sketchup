"""Points and lines in plan coordinates, and lines with a width: a wall or a flight of a stair."""

import math
from bisect import bisect_right
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field

import numpy as np
import shapely
from shapely import Polygon, STRtree

Vec = tuple[float, float]

#: No flat piece of a curve turns by more than this.
_WIDEST_STEP = math.radians(15.0)
#: Flat pieces of one curve.
_MOST_STEPS = 200


def cross(a: Vec, b: Vec) -> float:
    return a[0] * b[1] - a[1] * b[0]


def dot(a: Vec, b: Vec) -> float:
    return a[0] * b[0] + a[1] * b[1]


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


@dataclass(frozen=True)
class Arc:
    """The circle that a curved centre line follows, and the flat pieces that stand for it."""

    center: Vec
    radius: float
    #: 1 when the line runs counter-clockwise, -1 when it runs clockwise.
    turn: float
    #: Direction from the centre to the start, in radians.
    first: float
    #: Where the flat pieces meet, as places along the line. Includes both ends.
    stations: tuple[float, ...]
    #: The length of a flat piece.
    step: float

    def point(self, along: float, across: float) -> Vec:
        """The exact place on the curve. Nothing is beyond the centre."""
        angle = self.first + self.turn * along / self.radius
        away = max(self.radius - self.turn * across, 1e-3 * self.radius)
        return (
            self.center[0] + away * math.cos(angle),
            self.center[1] + away * math.sin(angle),
        )


@dataclass(frozen=True)
class Axis:
    """Centre line in local coordinates: straight, or an arc.

    Models for SketchUp consist of flat faces, so a curve becomes a row of flat pieces whose corners
    lie on it. Both faces of a wall have their corners at the same places along the line. Lengths
    and places along the line are those of the curve itself.
    """

    start: Vec
    end: Vec
    #: Half the width; a hairline for walls whose thickness is unknown.
    half: float
    arc: Arc | None = None
    length: float = field(init=False)
    #: From the start straight to the end, also for an arc.
    direction: Vec = field(init=False)

    def __post_init__(self) -> None:
        dx, dy = self.end[0] - self.start[0], self.end[1] - self.start[1]
        chord = math.hypot(dx, dy)
        object.__setattr__(self, "length", self.arc.stations[-1] if self.arc else chord)
        object.__setattr__(self, "direction", (dx / chord, dy / chord) if chord else (1.0, 0.0))

    @classmethod
    def curved(cls, start: Vec, end: Vec, half: float, bulge: float, mm: float) -> "Axis":
        """An arc, see `Wall.bulge`. No flat piece is further from it than two millimetres."""
        chord = math.dist(start, end)
        if abs(bulge) * chord / 2.0 < 0.1 * mm:
            return cls(start, end, half)
        radius = chord * (1.0 + bulge * bulge) / (4.0 * abs(bulge))
        # From the middle of the chord to the centre, along the left normal of the chord.
        offset = (1.0 - bulge * bulge) / (4.0 * bulge)
        center = (
            (start[0] + end[0]) / 2.0 - (end[1] - start[1]) * offset,
            (start[1] + end[1]) / 2.0 + (end[0] - start[0]) * offset,
        )
        sweep = 4.0 * math.atan(abs(bulge))
        step = min(_WIDEST_STEP, 2.0 * math.acos(max(0.0, 1.0 - 2.0 * mm / radius)))
        count = min(_MOST_STEPS, max(1, math.ceil(sweep / step - 1e-6)))
        arc = Arc(
            center,
            radius,
            math.copysign(1.0, bulge),
            math.atan2(start[1] - center[1], start[0] - center[0]),
            tuple(radius * sweep * index / count for index in range(count + 1)),
            radius * sweep / count,
        )
        # A wall that is thicker than its curve allows would fold over itself.
        return cls(start, end, min(half, 0.95 * radius), arc)

    @property
    def normal(self) -> Vec:
        return (-self.direction[1], self.direction[0])

    def direction_at(self, along: float) -> Vec:
        """Where the line goes at this place."""
        if self.arc is None:
            return self.direction
        angle = self.arc.first + self.arc.turn * along / self.arc.radius
        return (-self.arc.turn * math.sin(angle), self.arc.turn * math.cos(angle))

    def outward(self, at_end: bool) -> Vec:
        """The direction from one end into the line."""
        x, y = self.direction_at(self.length if at_end else 0.0)
        return (-x, -y) if at_end else (x, y)

    def at(self, along: float, across: float = 0.0) -> Vec:
        if self.arc is None:
            (dx, dy), (nx, ny) = self.direction, self.normal
            return (
                self.start[0] + along * dx + across * nx,
                self.start[1] + along * dy + across * ny,
            )
        stations = self.arc.stations
        if not 0.0 < along < self.length:
            return self.arc.point(along, across)
        index = bisect_right(stations, along) - 1
        low, high = stations[index], stations[index + 1]
        (ax, ay), (bx, by) = self.arc.point(low, across), self.arc.point(high, across)
        share = (along - low) / (high - low)
        return (ax + share * (bx - ax), ay + share * (by - ay))

    def locate(self, point: Vec) -> tuple[float, float]:
        """Position of a point along the line and to its left."""
        if self.arc is None:
            offset = (point[0] - self.start[0], point[1] - self.start[1])
            return dot(offset, self.direction), dot(offset, self.normal)
        dx, dy = point[0] - self.arc.center[0], point[1] - self.arc.center[1]
        middle = self.length / self.arc.radius / 2.0
        angle = self.arc.turn * (math.atan2(dy, dx) - self.arc.first) - middle
        angle = (angle + math.pi) % math.tau - math.pi + middle
        across = self.arc.turn * (self.arc.radius - math.hypot(dx, dy))
        return angle * self.arc.radius, across

    def between(self, low: float, high: float, across: float) -> list[Vec]:
        """The corners of the face at this distance that lie between two places.

        At a joint, a face can go on beyond the end of the line.
        """
        if self.arc is None:
            return []
        stations, step = self.arc.stations, self.arc.step
        before = [-step * index for index in range(int(max(-low, 0.0) / step), 0, -1)]
        beyond = max(high - self.length, 0.0)
        after = [self.length + step * index for index in range(1, int(beyond / step) + 1)]
        # A corner right beside another one would only make the model finer than any program needs.
        near = 0.05 * step
        return [
            self.arc.point(place, across)
            for place in (*before, *stations, *after)
            if low + near < place < high - near
        ]

    def longer(self, before: float, after: float) -> "Axis":
        """The same line, going on at its ends."""
        if self.arc is None:
            return Axis(self.at(-before), self.at(self.length + after), self.half)
        arc = self.arc
        places = [
            *([0.0] if before else []),
            *(before + place for place in arc.stations),
            *([before + self.length + after] if after else []),
        ]
        first = arc.first - arc.turn * before / arc.radius
        return Axis(
            arc.point(-before, 0.0) if before else self.start,
            arc.point(self.length + after, 0.0) if after else self.end,
            self.half,
            Arc(arc.center, arc.radius, arc.turn, first, tuple(places), arc.step),
        )

    def quad(self) -> Polygon:
        return self.strip(0.0, self.length, self.half)

    def strip(self, low: float, high: float, half: float) -> Polygon:
        """The part between two places along the line."""
        return Polygon(
            [
                self.at(low, -half),
                *self.between(low, high, -half),
                self.at(high, -half),
                self.at(high, half),
                *reversed(self.between(low, high, half)),
                self.at(low, half),
            ]
        )
