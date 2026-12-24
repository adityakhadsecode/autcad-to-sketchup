"""Collects traces of doors and windows: swings, blocks, and lines on door and window layers.

A mark says "something is here". Which wall it belongs to is decided in walls.py.
"""

import math
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

import numpy as np
import shapely
from shapely import STRtree

from app.detection.circles import path_of
from app.detection.linework import ArcShape, Item, Linework, Segment, Vec, arc_samples
from app.detection.settings import DetectionSettings
from app.geometry.curves import arc_point


@dataclass
class Swing:
    """Quarter circle that a door leaf draws. `ends` are the two ends of the arc."""

    hinge: Vec
    radius: float
    ends: tuple[Vec, Vec]
    #: Index of the end where the leaf is drawn. The other end is on the wall.
    open_end: int | None = None


@dataclass
class Mark:
    kind: str  # door, window, or "unknown" for a block that says nothing about itself
    points: list[Vec]
    entity_ids: list[str]
    label: str
    swing: Swing | None = None
    by_ai: bool = False
    used: bool = False
    #: The block that the mark comes from, to treat both leaves of a double door as one.
    owner: str | None = None
    #: Lines inside a window symbol. They are no wall faces.
    symbol: list[Segment | ArcShape] = field(default_factory=list)


#: Lines of these roles never say anything about openings.
_UNRELATED = frozenset({"furniture", "fixture", "stair", "column", "grid", "site", "sheet", "text"})


def find_marks(linework: Linework, settings: DetectionSettings) -> list[Mark]:
    marks: list[Mark] = []
    swinging: set[str] = set()
    leaves = _Leaves(linework, settings)
    for arc in linework.arcs:
        if arc.item.role in _UNRELATED or not _is_swing(arc, leaves, settings):
            continue
        ends = (
            arc_point(arc.center, arc.radius, arc.start),
            arc_point(arc.center, arc.radius, arc.start + arc.sweep),
        )
        owner = arc.item.owner
        block = linework.blocks.get(owner) if owner else None
        if owner:
            swinging.add(owner)
        marks.append(
            Mark(
                kind="door",
                points=arc_samples(arc),
                entity_ids=[owner or arc.item.id],
                label=f"Door swing in block “{block.name}”" if block else "Door swing",
                swing=Swing(arc.center, arc.radius, ends, leaves.open_end(arc, ends)),
                owner=owner,
            )
        )
    for block in linework.blocks.values():
        if block.id in swinging or not block.points or block.role in _UNRELATED:
            continue
        kind = block.role if block.role in ("door", "window") else "unknown"
        if kind == "unknown" and block.role not in (None, "wall"):
            continue
        marks.append(Mark(kind, block.points, [block.id], f"Block “{block.name}”", owner=block.id))
    swings = {source for mark in marks for source in mark.entity_ids}
    strokes = [_Stroke.of(item) for item in linework.segments]
    # Panes in curved walls are arcs.
    strokes += [_Stroke.of(arc) for arc in linework.arcs if arc.item.id not in swings]
    for kind in ("door", "window"):
        loose = [
            stroke for stroke in strokes if stroke.item.role == kind and stroke.item.owner is None
        ]
        for group in _touching(loose, settings.snap):
            points = [point for stroke in group for point in stroke.path]
            ids = list(dict.fromkeys(stroke.item.id for stroke in group))
            marks.append(Mark(kind, points, ids, f"Lines on layer “{group[0].item.layer}”"))
    marks += _window_symbols(strokes, settings)
    return marks


@dataclass(frozen=True)
class _Stroke:
    """A line or an arc."""

    shape: Segment | ArcShape
    path: list[Vec]

    @classmethod
    def of(cls, shape: Segment | ArcShape) -> "_Stroke":
        path = path_of(shape) if isinstance(shape, ArcShape) else [shape.start, shape.end]
        return cls(shape, path)

    @property
    def item(self) -> Item:
        return self.shape.item

    @property
    def start(self) -> Vec:
        return self.path[0]

    @property
    def end(self) -> Vec:
        return self.path[-1]

    @property
    def length(self) -> float:
        if isinstance(self.shape, ArcShape):
            return self.shape.radius * math.radians(self.shape.sweep)
        return self.shape.length

    def direction(self, at_end: bool) -> Vec:
        """At one of its ends. For an arc, that of its tangent."""
        if isinstance(self.shape, ArcShape):
            x, y = self.path[-1 if at_end else 0]
            away = max(self.shape.radius, 1e-9)
            return -(y - self.shape.center[1]) / away, (x - self.shape.center[0]) / away
        length = self.length
        return (self.end[0] - self.start[0]) / length, (self.end[1] - self.start[1]) / length


def _tree_of(strokes: Sequence[_Stroke]) -> STRtree:
    return STRtree([shapely.LineString(stroke.path) for stroke in strokes])


def _window_symbols(strokes: Sequence[_Stroke], settings: DetectionSettings) -> list[Mark]:
    """Windows on unnamed layers: lines between two short cross lines, away from their ends."""
    pool = [item for item in strokes if item.item.role is None and not item.item.owner]
    caps = [
        item
        for item in pool
        if isinstance(item.shape, Segment) and item.length <= settings.max_wall_thickness
    ]
    if not caps:
        return []
    tree, lines = _tree_of(caps), _tree_of(pool)
    found: dict[tuple[int, int], list[_Stroke]] = defaultdict(list)
    for pane in pool:
        if not settings.min_opening <= pane.length <= settings.max_opening:
            continue
        ends = []
        for at_end, end in enumerate((pane.start, pane.end)):
            near = tree.query(shapely.Point(end), predicate="dwithin", distance=2.0).tolist()
            towards = pane.direction(bool(at_end))
            ends.append(next((i for i in near if _ends_on(caps[i], end, towards)), None))
        if ends[0] is not None and ends[1] is not None and ends[0] != ends[1]:
            found[(min(ends), max(ends))].append(pane)
    marks = []
    for (first, second), panes in found.items():
        if not _between_faces(caps[first], caps[second], lines):
            continue
        parts = [caps[first], caps[second], *panes]
        points = [point for part in parts for point in part.path]
        label = "Lines between two cross lines, as windows are drawn"
        ids = list(dict.fromkeys(part.item.id for part in parts))
        marks.append(Mark("window", points, ids, label, symbol=[pane.shape for pane in panes]))
    return marks


def _between_faces(first: _Stroke, second: _Stroke, lines: STRtree) -> bool:
    """Whether the faces of a wall connect both cross lines. Between two columns they do not."""
    ends = (second.start, second.end)
    # Both ways that do not cross are shorter together, also in a curved wall.
    apart = [
        math.dist(first.start, end) + math.dist(first.end, far) for end, far in (ends, ends[::-1])
    ]
    if apart[0] > apart[1]:
        ends = ends[::-1]
    for a, b in ((first.start, ends[0]), (first.end, ends[1])):
        touching = [
            set(lines.query(shapely.Point(point), predicate="dwithin", distance=2.0).tolist())
            for point in (a, b)
        ]
        if not touching[0] & touching[1]:
            return False
    return True


def _ends_on(cap: _Stroke, end: Vec, towards: Vec) -> bool:
    """Whether a line with this direction ends on a cross line, between its ends."""
    if min(math.dist(cap.start, end), math.dist(cap.end, end)) < 5.0:
        return False
    x, y = cap.direction(False)
    return abs(x * towards[0] + y * towards[1]) <= 0.05


class _Leaves:
    """Finds the line of a door leaf: from the hinge, as long as the radius."""

    def __init__(self, linework: Linework, settings: DetectionSettings) -> None:
        low, high = 0.9 * settings.min_door_leaf, 1.3 * settings.max_door_leaf
        self._segments = [item for item in linework.segments if low <= item.length <= high]
        ends = [end for item in self._segments for end in (item.start, item.end)]
        self._tree = STRtree(shapely.points(np.array(ends))) if ends else None

    def _near(self, arc: ArcShape, point: Vec, distance: float) -> Iterable[tuple[Vec, Vec, float]]:
        """The near and the far end of the lines that begin at a point, and their length."""
        if self._tree is None:
            return
        found = self._tree.query(shapely.Point(point), predicate="dwithin", distance=distance)
        for index in found.tolist():
            segment = self._segments[index // 2]
            if segment.item.owner != arc.item.owner:
                continue
            ends = (segment.start, segment.end)
            yield ends[index % 2], ends[1 - index % 2], segment.length

    def _tips(self, arc: ArcShape) -> list[Vec]:
        tips = [
            far
            for _, far, length in self._near(arc, arc.center, 60.0)
            if abs(length - arc.radius) <= 0.1 * arc.radius
        ]
        # The leaf can also begin at the frame, a little behind the hinge.
        for angle in (arc.start, arc.start + arc.sweep):
            end = arc_point(arc.center, arc.radius, angle)
            tips += [
                near
                for near, far, length in self._near(arc, end, 0.05 * arc.radius)
                if arc.radius <= length <= 1.25 * arc.radius
                and shapely.LineString([near, far]).distance(shapely.Point(arc.center)) <= 30.0
            ]
        return tips

    def has(self, arc: ArcShape) -> bool:
        return bool(self._tips(arc))

    def open_end(self, arc: ArcShape, ends: tuple[Vec, Vec]) -> int | None:
        """Which end of the arc the leaf points to, when only one has a line."""
        limit = 0.2 * arc.radius
        found = {
            index
            for tip in self._tips(arc)
            for index, end in enumerate(ends)
            if math.dist(tip, end) <= limit
        }
        return found.pop() if len(found) == 1 else None


def _is_swing(arc: ArcShape, leaves: _Leaves, settings: DetectionSettings) -> bool:
    if not settings.min_door_leaf <= arc.radius <= settings.max_door_leaf:
        return False
    if arc.item.role == "door":
        return 20.0 <= arc.sweep <= 185.0
    # Without a name, the leaf itself must be there.
    return 75.0 <= arc.sweep <= 105.0 and leaves.has(arc)


def _touching(strokes: list[_Stroke], tolerance: float) -> Iterable[list[_Stroke]]:
    if not strokes:
        return []
    lines = [shapely.LineString(stroke.path) for stroke in strokes]
    left, right = STRtree(lines).query(lines, predicate="dwithin", distance=tolerance)
    parent = list(range(len(strokes)))

    def find(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    for a, b in zip(left.tolist(), right.tolist(), strict=True):
        if a < b:
            parent[find(b)] = find(a)
    groups: dict[int, list[_Stroke]] = defaultdict(list)
    for index, stroke in enumerate(strokes):
        groups[find(index)].append(stroke)
    return groups.values()
