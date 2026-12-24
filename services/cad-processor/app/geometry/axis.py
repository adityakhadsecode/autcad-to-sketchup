"""Points and lines in plan coordinates, and lines with a width: a wall or a flight of a stair."""

import math
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field

import numpy as np
import shapely
from shapely import Polygon, STRtree

Vec = tuple[float, float]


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
class Axis:
    """Centre line in local coordinates."""

    start: Vec
    end: Vec
    #: Half the width; a hairline for walls whose thickness is unknown.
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
        """Position of a point along the line and to its left."""
        offset = (point[0] - self.start[0], point[1] - self.start[1])
        return dot(offset, self.direction), dot(offset, self.normal)

    def quad(self) -> Polygon:
        return self.strip(0.0, self.length, self.half)

    def strip(self, low: float, high: float, half: float) -> Polygon:
        """The part between two places along the line."""
        return Polygon(
            [self.at(low, -half), self.at(high, -half), self.at(high, half), self.at(low, half)]
        )
