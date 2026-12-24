"""Turns strips into walls that meet, with doors and windows in them.

Strips in line with each other are one wall when what lies between them is explained: another wall
that crosses, a column, a door, a window, or a gap between two wall ends. Then wall ends are moved
to the centre line of the wall they touch, so that walls share the points where they meet.
"""

import itertools
import math
from collections import defaultdict
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace

import numpy as np
import shapely
from shapely import LineString, Point, Polygon, STRtree

from app.detection.circles import ArcFrame, path_of
from app.detection.linework import ArcShape, Segment, Vec
from app.detection.marks import Mark
from app.detection.settings import DetectionSettings
from app.detection.strips import (
    SAME_WALL_MM,
    AnyFrame,
    Interval,
    Strip,
    outline,
    subtract,
    union,
)
from app.geometry.axis import cross, dot

#: Confidence in an opening that only lines along a gap in the wall speak for.
_ONLY_LINES = 0.65


@dataclass
class FoundOpening:
    kind: str  # door, window, opening
    low: float
    high: float
    confidence: float
    evidence: list[str]
    entity_ids: list[str]
    swing: tuple[str, str] | None = None  # hinge, side
    by_ai: bool = False


@dataclass
class FoundWall:
    frame: AnyFrame
    rho: float
    thickness: float
    low: float
    high: float
    strips: list[Strip]
    openings: list[FoundOpening] = field(default_factory=list)
    #: End points on the centre line, set when the ends are joined.
    start: Vec = (0.0, 0.0)
    end: Vec = (0.0, 0.0)
    joined: list[bool] = field(default_factory=lambda: [False, False])
    #: Ends that did not reach the next wall and were led on to it.
    led: list[bool] = field(default_factory=lambda: [False, False])
    #: Something else ends on this wall.
    hosts: int = 0

    @property
    def length(self) -> float:
        return self.high - self.low

    def quad(self, extend: float = 0.0) -> Polygon:
        half = max(self.thickness / 2.0, 1.0)
        return outline(self.frame, self.low - extend, self.high + extend, self.rho, half)

    def along(self, point: Vec, near: float) -> float:
        """Place along the wall. On a circle, the one that is closest to another place."""
        s = self.frame.project(point)[0]
        if isinstance(self.frame, ArcFrame):
            around = math.tau * self.frame.radius
            s += around * round((near - s) / around)
        return s

    def tip(self, side: int) -> Vec:
        return self.frame.point(self.high if side else self.low, self.rho)

    @property
    def bulge(self) -> float:
        """How far the wall is bent, see `Wall.bulge` in the building model."""
        if not isinstance(self.frame, ArcFrame):
            return 0.0
        return math.tan(self.length / self.frame.radius / 4.0)


class WallBuilder:
    def __init__(
        self,
        strips: Sequence[Strip],
        columns: Sequence[Polygon],
        marks: list[Mark],
        segments: Sequence[Segment],
        settings: DetectionSettings,
        arcs: Sequence[ArcShape] = (),
    ) -> None:
        self._strips = list(strips)
        self._columns = list(columns)
        self._column_tree = STRtree(self._columns) if columns else None
        self._marks = marks
        self._settings = settings
        self._quads = [strip.quad() for strip in self._strips]
        self._strip_tree = STRtree(self._quads) if self._quads else None
        self._segments = [
            item for item in segments if item.item.role in (None, "wall", "door", "window")
        ]
        self._arcs = [item for item in arcs if item.item.role in (None, "wall", "door", "window")]
        self._roles = {item.item.id: item.item.role for item in (*self._segments, *self._arcs)}
        lines = [(item.start, item.end) for item in self._segments]
        self._segment_tree = STRtree(shapely.linestrings(np.array(lines))) if lines else None
        self._arc_tree = (
            STRtree([LineString(path_of(arc)) for arc in self._arcs]) if self._arcs else None
        )
        self._mark_boxes = [_box(mark) for mark in marks]
        self._mark_tree = STRtree(self._mark_boxes) if marks else None

    def build(self) -> list[FoundWall]:
        walls: list[FoundWall] = []
        for run in self._runs():
            walls += self._connect(run)
        for wall in walls:
            self._extend(wall)
        self._place_remaining(walls)
        _join_ends(walls, self._columns, self._is_clear)
        return [part for wall in walls for part in _at_most_half_circles(wall)]

    def _is_clear(self, way: LineString) -> bool:
        """Whether no line of a wall crosses the way from one point to another."""
        if self._segment_tree is None or way.length < 1.0:
            return True
        return not any(
            self._segments[index].item.role in (None, "wall")
            for index in self._segment_tree.query(way, predicate="intersects").tolist()
        )

    # --- Strips in line ---

    def _runs(self) -> list[list[Strip]]:
        """Strips with the same direction, centre line and thickness, in order."""
        by_frame: dict[int, list[Strip]] = defaultdict(list)
        for strip in self._strips:
            by_frame[id(strip.frame)].append(strip)
        result = []
        for strips in by_frame.values():
            groups: list[list[Strip]] = []
            for strip in sorted(strips, key=lambda item: (item.rho, item.low)):
                for group in reversed(groups):
                    first = group[0]
                    if strip.rho - first.rho > 2.0 * SAME_WALL_MM:
                        group = None
                        break
                    if (
                        abs(strip.rho - first.rho) <= SAME_WALL_MM
                        and abs(strip.thickness - first.thickness) <= SAME_WALL_MM
                    ):
                        group.append(strip)
                        break
                else:
                    group = None
                if group is None:
                    groups.append([strip])
            result += [sorted(group, key=lambda item: item.low) for group in groups]
        return result

    def _connect(self, run: list[Strip]) -> list[FoundWall]:
        walls: list[FoundWall] = []
        for strip in run:
            current = walls[-1] if walls else None
            if current is not None:
                openings = self._bridge(current, current.high, strip.low)
                if openings is not None:
                    current.openings += openings
                    current.high = max(current.high, strip.high)
                    current.strips.append(strip)
                    continue
            walls.append(
                FoundWall(strip.frame, strip.rho, strip.thickness, strip.low, strip.high, [strip])
            )
        for wall in walls:
            whole = sum(strip.length for strip in wall.strips)
            wall.rho = sum(strip.rho * strip.length for strip in wall.strips) / whole
            wall.thickness = sum(strip.thickness * strip.length for strip in wall.strips) / whole
            if isinstance(wall.frame, ArcFrame):
                # Along its own centre line, so that lengths are true.
                scale = 1.0 - wall.rho / wall.frame.radius
                wall.frame, wall.rho = wall.frame.resized(wall.frame.radius - wall.rho), 0.0
                for item in (wall, *wall.openings):
                    item.low, item.high = item.low * scale, item.high * scale
        return walls

    def _bridge(self, wall: FoundWall, low: float, high: float) -> list[FoundOpening] | None:
        """What fills the gap between two strips in line, or None when they are separate walls."""
        settings = self._settings
        if high - low <= 4.0 * settings.snap:
            return []
        if high - low > settings.max_opening + settings.max_wall_thickness:
            return None
        covered = self._covered(wall, low, high)
        openings = []
        for a, b in subtract((low, high), covered):
            if b - a < settings.min_opening:
                continue
            opening = self._opening_at(wall, a, b)
            doubtful = opening is None or opening.confidence <= _ONLY_LINES
            if doubtful and self._face_runs_through(wall, a, b):
                # Only the other face steps back or forward here, for a pier or a niche.
                continue
            if opening is None:
                # Both sides must be wall ends. Between two crossing walls lies a room or corridor.
                free = a == low and b == high
                if not free or b - a > settings.max_plain_opening:
                    return None
                evidence = ["Gap between two wall ends"]
                opening = FoundOpening("opening", a, b, 0.6, evidence, [])
            openings.append(opening)
        return openings

    def _covered(self, wall: FoundWall, low: float, high: float) -> list[Interval]:
        """Parts of the centre line that lie in other walls or in columns."""
        line = LineString(wall.frame.path(low, high, wall.rho))
        shared = []
        if self._column_tree is not None:
            hits = self._column_tree.query(line, predicate="intersects").tolist()
            shared += [self._columns[index].intersection(line) for index in hits]
        if self._strip_tree is not None:
            # The other wall ends at the face of this one; what matters is the centre line.
            reach = wall.thickness / 2.0 + self._settings.snap
            area = line.buffer(reach)
            for index in self._strip_tree.query(area, predicate="intersects").tolist():
                other = self._strips[index]
                area = other.quad(extend=reach, widen=self._settings.snap / 2.0)
                shared += [
                    part
                    for part in shapely.get_parts(area.intersection(line)).tolist()
                    if part.length > 0
                    and _sine(
                        wall.frame, other.frame, part.interpolate(0.5, normalized=True).coords[0]
                    )
                    >= 0.1
                ]
        intervals = []
        for part in (part for shape in shared for part in shapely.get_parts(shape).tolist()):
            if part.length > 0:
                ends = [wall.frame.project(point)[0] for point in part.coords]
                intervals.append((min(ends), max(ends)))
        return union(intervals)

    # --- Openings ---

    def _opening_at(self, wall: FoundWall, low: float, high: float) -> FoundOpening | None:
        """The door or window that fills a gap."""
        width = high - low
        swings, others = [], []
        for mark in self._near(wall, low, high):
            interval = self._interval(mark, wall, single_line=True)
            if interval is None or interval[1] - interval[0] > 1.6 * width + 100.0:
                continue
            a, b = max(low, interval[0]), min(high, interval[1])
            if b - a <= 0.0:
                continue
            (swings if mark.swing else others).append((mark, a, b))
        leaves = _matching_leaves(swings, width)
        if leaves:
            return self._door(wall, low, high, leaves, 0.95)
        named = [entry for entry in others if entry[0].kind != "unknown"]
        for kind in ("window", "door"):
            same = [entry for entry in named if entry[0].kind == kind]
            if same and _covers_most([(a, b) for _, a, b in same], width):
                return _opening(kind, low, high, 0.9, [mark for mark, _, _ in same])
        unknown = [entry for entry in others if entry[0].kind == "unknown"]
        unknown = [(mark, a, b) for mark, a, b in unknown if b - a >= 0.85 * width]
        if unknown:
            found = _opening("window", low, high, 0.6, [mark for mark, _, _ in unknown])
            found.evidence.append("It fills the gap in the wall like a window")
            return found
        panes = self._panes(wall, low, high)
        if any(self._roles[source] == "door" for source in panes):
            evidence = ["Lines on a layer for doors along the gap in the wall"]
            return FoundOpening("door", low, high, 0.7, evidence, panes)
        if panes:
            evidence = ["Lines along the gap in the wall, as windows are drawn"]
            return FoundOpening("window", low, high, _ONLY_LINES, evidence, panes)
        leaves = self._panes(wall, low, high, least=0.3)
        if leaves:
            evidence = ["Short lines along the gap in the wall, as sliding doors are drawn"]
            return FoundOpening("door", low, high, 0.6, evidence, leaves)
        return None

    def _near(self, wall: FoundWall, low: float, high: float) -> list[Mark]:
        if self._mark_tree is None:
            return []
        half = wall.thickness / 2.0 or self._settings.max_wall_thickness / 2.0
        area = LineString(wall.frame.path(low, high, wall.rho)).buffer(half + 150.0)
        return [
            self._marks[index]
            for index in self._mark_tree.query(area, predicate="intersects").tolist()
        ]

    def _interval(self, mark: Mark, wall: FoundWall, single_line: bool = False) -> Interval | None:
        """The part of a wall that a mark takes up, if it belongs in this wall."""
        half = wall.thickness / 2.0
        if single_line and not wall.thickness:
            # The door may be drawn at the face of a wall that is only drawn as one line.
            half = self._settings.max_wall_thickness / 2.0
        if mark.swing:
            closed = _closed_end(mark, wall)
            if closed is None:
                return None
            hinge = wall.frame.project(mark.swing.hinge)
            if abs(hinge[1] - wall.rho) > half + 120.0:
                return None
            return min(hinge[0], closed[0]), max(hinge[0], closed[0])
        places = [wall.frame.project(point) for point in mark.points]
        across = [rho - wall.rho for _, rho in places]
        middle = (min(across) + max(across)) / 2.0
        if abs(middle) > half + 30.0 or max(across) - min(across) > wall.thickness + 400.0:
            return None
        return min(s for s, _ in places), max(s for s, _ in places)

    def _door(
        self, wall: FoundWall, low: float, high: float, marks: list[Mark], confidence: float
    ) -> FoundOpening:
        opening = _opening("door", low, high, confidence, marks)
        hinges = set()
        for mark in marks:
            assert mark.swing
            closed = _closed_end(mark, wall)
            hinge = wall.frame.project(mark.swing.hinge)
            assert closed
            hinges.add("start" if hinge[0] < closed[0] else "end")
            far = max((wall.frame.project(end)[1] - hinge[1] for end in mark.swing.ends), key=abs)
            side = "left" if far > 0 else "right"
            opening.swing = ("both" if len(hinges) == 2 else hinges.copy().pop(), side)
        return opening

    def _panes(self, wall: FoundWall, low: float, high: float, least: float = 0.85) -> list[str]:
        """Lines along a gap inside the wall, each at least a certain share of its width."""
        line = LineString(wall.frame.path(low, high, wall.rho))
        area = line.buffer(wall.thickness / 2.0 + 5.0, cap_style="flat")
        ids = []
        parts = []
        for start, end, source in self._lines_in(area, wall.frame):
            (s0, rho0), (s1, rho1) = wall.frame.project(start), wall.frame.project(end)
            a, b = max(low, min(s0, s1)), min(high, max(s0, s1))
            if min(s0, s1) < low - 150.0 or max(s0, s1) > high + 150.0:
                continue
            if abs(rho1 - rho0) <= 5.0 and b - a >= least * (high - low):
                ids.append(source)
                parts.append((a, b))
        full = sum(b - a for a, b in union(parts)) >= 0.85 * (high - low)
        return list(dict.fromkeys(ids)) if full else []

    def _lines_in(self, area: Polygon, frame: AnyFrame) -> list[tuple[Vec, Vec, str]]:
        """Both ends of the lines in an area. In a curved wall, arcs around its centre count too."""
        result = []
        if self._segment_tree is not None:
            for index in self._segment_tree.query(area, predicate="intersects").tolist():
                segment = self._segments[index]
                result.append((segment.start, segment.end, segment.item.id))
        if self._arc_tree is not None and isinstance(frame, ArcFrame):
            for index in self._arc_tree.query(area, predicate="intersects").tolist():
                path = [frame.project(point) for point in self._arc_tree.geometries[index].coords]
                rhos = [rho for _, rho in path]
                if max(rhos) - min(rhos) > 5.0:
                    continue
                # Taken from the middle, because `s` jumps on the other side of the circle.
                (first, _), (last, _) = path[0], path[-1]
                if last > first:
                    ends = (frame.point(first, rhos[0]), frame.point(last, rhos[-1]))
                    result.append((*ends, self._arcs[index].item.id))
        return result

    def _face_runs_through(self, wall: FoundWall, low: float, high: float) -> bool:
        """Whether the line of one face of the wall goes on, and nothing closes the wall."""
        if not wall.thickness:
            return False
        if not self._is_clear(LineString(wall.frame.path(low - 15.0, high + 15.0, wall.rho))):
            return False
        for side in (-1.0, 1.0):
            rho = wall.rho + side * wall.thickness / 2.0
            line = LineString(wall.frame.path(low, high, rho))
            parts = []
            for start, end, source in self._lines_in(line.buffer(5.0), wall.frame):
                if self._roles[source] in ("window", "door"):
                    continue
                ends = [wall.frame.project(point) for point in (start, end)]
                if max(abs(end[1] - rho) for end in ends) <= 5.0:
                    a, b = sorted(end[0] for end in ends)
                    parts.append((max(a, low), min(b, high)))
            if sum(b - a for a, b in union(parts)) >= 0.98 * (high - low):
                return True
        return False

    def _extend(self, wall: FoundWall) -> None:
        """Adds a door or window that lies between the end of a wall and whatever comes next."""
        for forward in (True, False):
            end = wall.high if forward else wall.low
            limit = self._settings.max_opening
            low, high = (end, end + limit) if forward else (end - limit, end)
            best: tuple[float, list[Mark]] | None = None
            group: dict[int, list[Mark]] = defaultdict(list)
            for mark in self._near(wall, low, high):
                interval = self._interval(mark, wall)
                if mark.used or interval is None or mark.kind == "unknown":
                    continue
                near, far = interval if forward else (interval[1], interval[0])
                sign = 1.0 if forward else -1.0
                if abs(near - end) <= 100.0 and sign * (far - end) >= self._settings.min_opening:
                    group[round(far / 100.0)].append(mark)
                    if best is None or sign * (far - best[0]) > 0:
                        best = (far, group[round(far / 100.0)])
            if best is None:
                continue
            far, marks = best
            a, b = (end, far) if forward else (far, end)
            if any(b > low and a < high for low, high in self._covered(wall, a, b)):
                # Stop at the wall that comes next.
                free = subtract((a, b), self._covered(wall, a, b))
                if not free:
                    continue
                a, b = free[0] if forward else free[-1]
                if b - a < self._settings.min_opening:
                    continue
            swings = [mark for mark in marks if mark.swing]
            opening = (
                self._door(wall, a, b, swings, 0.8)
                if swings
                else _opening(marks[0].kind, a, b, 0.75, marks)
            )
            wall.openings.append(opening)
            if forward:
                wall.high = b
            else:
                wall.low = a

    def _place_remaining(self, walls: list[FoundWall]) -> None:
        """Doors and windows drawn over a wall whose lines run through."""
        if not walls:
            return
        tree = STRtree([wall.quad(extend=100.0) for wall in walls])
        placed: dict[tuple[int, int], tuple[Mark, Interval]] = {}
        for mark, box in zip(self._marks, self._mark_boxes, strict=True):
            if mark.used or mark.kind == "unknown":
                continue
            best = None
            for index in tree.query(box.buffer(150.0), predicate="intersects").tolist():
                wall = walls[index]
                interval = self._interval(mark, wall)
                if interval is None:
                    continue
                width = interval[1] - interval[0]
                inside = min(interval[1], wall.high) - max(interval[0], wall.low)
                if width < self._settings.min_opening or inside < 0.9 * width:
                    continue
                distance = abs(_middle_rho(mark, wall) - wall.rho)
                if best is None or distance < best[0]:
                    best = (distance, index, interval)
            if best is None:
                continue
            _, index, (low, high) = best
            wall = walls[index]
            twin = next(
                (o for o in wall.openings if min(high, o.high) - max(low, o.low) > 50.0), None
            )
            if twin is not None:
                if mark.swing and placed.get((index, id(twin))) and twin.swing:
                    # The second leaf of a double door.
                    merged = self._door(
                        wall,
                        min(low, twin.low),
                        max(high, twin.high),
                        [placed[(index, id(twin))][0], mark],
                        twin.confidence,
                    )
                    wall.openings[wall.openings.index(twin)] = merged
                mark.used = True
                continue
            if mark.swing:
                neighbour = self._other_leaf(mark, wall, low, high)
                if neighbour is not None:
                    other = self._interval(neighbour, wall)
                    assert other
                    low, high = min(low, other[0]), max(high, other[1])
                    opening = self._door(wall, low, high, [mark, neighbour], 0.8)
                else:
                    opening = self._door(wall, low, high, [mark], 0.8)
            else:
                opening = _opening(mark.kind, low, high, 0.8, [mark])
            opening.low, opening.high = max(low, wall.low), min(high, wall.high)
            opening.evidence.append("The wall lines run through")
            wall.openings.append(opening)
            placed[(index, id(opening))] = (mark, (low, high))

    def _other_leaf(self, mark: Mark, wall: FoundWall, low: float, high: float) -> Mark | None:
        """The second leaf of a double door: its arc ends where this one ends."""
        for other in self._near(wall, low, high):
            if other is mark or other.used or not other.swing:
                continue
            interval = self._interval(other, wall)
            closed, own = _closed_end(other, wall), _closed_end(mark, wall)
            if interval and closed and own and abs(closed[0] - own[0]) <= 60.0:
                apart = min(interval[1], high) - max(interval[0], low)
                if apart <= 60.0:
                    return other
        return None


def _box(mark: Mark) -> Polygon:
    points = list(mark.points)
    if mark.swing:
        points.append(mark.swing.hinge)
    xs, ys = zip(*points, strict=True)
    return shapely.box(min(xs) - 1.0, min(ys) - 1.0, max(xs) + 1.0, max(ys) + 1.0)


def _middle_rho(mark: Mark, wall: FoundWall) -> float:
    if mark.swing:
        return wall.frame.project(mark.swing.hinge)[1]
    across = [wall.frame.project(point)[1] for point in mark.points]
    return (min(across) + max(across)) / 2.0


def _closed_end(mark: Mark, wall: FoundWall) -> tuple[float, float] | None:
    """The end of the swing on the wall. The leaf stands there when the door is closed."""
    assert mark.swing
    hinge = wall.frame.project(mark.swing.hinge)
    ends = [wall.frame.project(end) for end in mark.swing.ends]
    if mark.swing.open_end is None:
        ends.sort(key=lambda end: abs(end[1] - hinge[1]))
        closed, opened = ends
    else:
        closed, opened = ends[1 - mark.swing.open_end], ends[mark.swing.open_end]
    if abs(closed[1] - hinge[1]) > 0.25 * mark.swing.radius:
        return None
    if abs(opened[1] - hinge[1]) < 0.3 * mark.swing.radius:
        return None
    return closed


def _matching_leaves(swings: list[tuple[Mark, float, float]], width: float) -> list[Mark]:
    """One leaf as wide as the gap, or two that fill it from both sides."""
    single = [
        (abs((b - a) - width), number)
        for number, (_, a, b) in enumerate(swings)
        if b - a >= 0.8 * width
    ]
    if single:
        return [swings[min(single)[1]][0]]
    for (first, a, b), (second, c, d) in itertools.combinations(swings, 2):
        if min(b, d) - max(a, c) <= 0.1 * width and _covers_most([(a, b), (c, d)], width):
            return [first, second]
    if swings and _covers_most([(a, b) for _, a, b in swings], width):
        return [max(swings, key=lambda entry: entry[2] - entry[1])[0]]
    return []


def _covers_most(intervals: list[Interval], width: float) -> bool:
    return sum(b - a for a, b in union(intervals)) >= 0.6 * width


def _opening(kind: str, low: float, high: float, confidence: float, marks: list[Mark]):
    for mark in marks:
        mark.used = True
    return FoundOpening(
        kind,
        low,
        high,
        confidence,
        list(dict.fromkeys(mark.label for mark in marks)),
        list(dict.fromkeys(source for mark in marks for source in mark.entity_ids)),
        by_ai=any(mark.by_ai for mark in marks),
    )


# --- Joints ---


#: Ends that move to a corner can bring the corner within reach of the next end.
_JOIN_PASSES = 4


def _join_ends(
    walls: list[FoundWall],
    columns: Sequence[Polygon],
    is_clear: Callable[[LineString], bool] = lambda _way: False,
) -> None:
    """Moves wall ends to the point where the centre lines cross."""
    for wall in walls:
        wall.start, wall.end = wall.tip(0), wall.tip(1)
    if not walls:
        return
    _join_in_line(walls)
    for _ in range(_JOIN_PASSES):
        if not _join_open_ends(walls, columns):
            break
    for _ in range(_JOIN_PASSES):
        if not _run_on(walls, is_clear):
            break
        _join_open_ends(walls, columns)


def _join_in_line(walls: list[FoundWall], gap: float = 60.0) -> None:
    """A curved wall that goes on in line with another wall shares its end with it."""
    if not any(isinstance(wall.frame, ArcFrame) for wall in walls):
        return
    ends = [(index, side) for index in range(len(walls)) for side in (0, 1)]
    points = shapely.points([walls[index].tip(side) for index, side in ends])
    near = STRtree(points).query(points, predicate="dwithin", distance=gap)
    pairs = []
    for a, b in zip(*near.tolist(), strict=True):
        (first, side), (second, other_side) = ends[a], ends[b]
        frames = walls[first].frame, walls[second].frame
        if a >= b or not any(isinstance(frame, ArcFrame) for frame in frames):
            continue
        out = _outwards(walls[first], side), _outwards(walls[second], other_side)
        p, q = points[a].coords[0], points[b].coords[0]
        across = cross((q[0] - p[0], q[1] - p[1]), out[0])
        if abs(cross(*out)) <= _IN_LINE and dot(*out) < 0.0 and abs(across) <= 2 * SAME_WALL_MM:
            pairs.append((math.dist(p, q), a, b))
    for _, a, b in sorted(pairs):
        (first, side), (second, other_side) = ends[a], ends[b]
        if walls[first].joined[side] or walls[second].joined[other_side]:
            continue
        p, q = walls[first].tip(side), walls[second].tip(other_side)
        middle = ((p[0] + q[0]) / 2.0, (p[1] + q[1]) / 2.0)
        point = middle
        if math.dist(p, q) > 1.0:
            meeting = _meeting(first, second, walls, middle)
            # Where lines nearly touch, a tiny error moves the place where they cross a long way.
            exact = meeting[0] if meeting and meeting[1] >= 0.01 else None
            exact = exact or _touching(walls[first], walls[second], middle)
            if exact is not None and math.dist(exact, middle) <= gap:
                point = exact
        _move_end(walls[first], side, point)
        _move_end(walls[second], other_side, point)


def _touching(a: FoundWall, b: FoundWall, near: Vec) -> Vec | None:
    """Where the line of one wall goes over into that of the other without a corner."""
    if isinstance(b.frame, ArcFrame) and not isinstance(a.frame, ArcFrame):
        a, b = b, a
    assert isinstance(a.frame, ArcFrame)
    if not isinstance(b.frame, ArcFrame):
        return b.frame.point(b.frame.project(a.frame.center)[0], b.rho)
    # Two circles touch on the line through their centres.
    (ax, ay), (bx, by) = a.frame.center, b.frame.center
    apart = math.hypot(bx - ax, by - ay)
    if apart < 0.05 * min(a.frame.radius, b.frame.radius):
        return None
    ux, uy = (bx - ax) / apart, (by - ay) / apart
    radius = a.frame.radius - a.rho
    return min(
        ((ax + turn * ux * radius, ay + turn * uy * radius) for turn in (-1.0, 1.0)),
        key=lambda point: math.dist(point, near),
    )


def _outwards(wall: FoundWall, side: int) -> Vec:
    x, y = wall.frame.direction(wall.high if side else wall.low)
    return (x, y) if side else (-x, -y)


def _join_open_ends(walls: list[FoundWall], columns: Sequence[Polygon]) -> bool:
    """Joins the ends that can be joined now. Returns whether there were any."""
    slack = 40.0
    before = sum(sum(wall.joined) for wall in walls)
    quads = [wall.quad(extend=slack) for wall in walls]
    tree = STRtree(quads)
    posts = STRtree(columns) if columns else None
    targets: dict[tuple[int, int], Vec] = {}
    for index, wall in enumerate(walls):
        for side, (s, point) in enumerate(((wall.low, wall.start), (wall.high, wall.end))):
            if wall.joined[side]:
                continue
            sign = -1.0 if side == 0 else 1.0
            half = wall.thickness / 2.0
            tip = LineString(
                [wall.frame.point(s, wall.rho - half), wall.frame.point(s, wall.rho + half)]
            )
            best = None
            for other_index in tree.query(tip.buffer(slack), predicate="intersects").tolist():
                other = walls[other_index]
                meeting = _meeting(index, other_index, walls, point) if other is not wall else None
                if meeting is None or meeting[1] < 0.08:
                    continue
                crossing, sine = meeting
                cosine = math.sqrt(max(0.0, 1.0 - sine * sine))
                reach = (other.thickness / 2.0 + cosine * half) / sine + slack
                on_other = (half + cosine * other.thickness / 2.0) / sine + slack
                beyond = sign * (wall.along(crossing, s) - s)
                along = other.along(crossing, (other.low + other.high) / 2.0)
                if abs(beyond) > reach:
                    continue
                if not other.low - on_other <= along <= other.high + on_other:
                    continue
                if best is None or abs(beyond) < best[0]:
                    best = (abs(beyond), crossing, other_index)
            if best is not None:
                targets[(index, side)] = best[1]
                wall.joined[side] = True
                walls[best[2]].hosts += 1
                continue
            near = (
                posts.query(Point(point), predicate="dwithin", distance=slack).tolist()
                if posts is not None
                else []
            )
            if near:
                post = columns[min(near)]
                # Into the column, so that no crack is left between them.
                center = post.centroid
                inside = wall.along((center.x, center.y), s)
                if sign * (inside - s) > 0.0:
                    targets[(index, side)] = wall.frame.point(inside, wall.rho)
                wall.joined[side] = True
    for (index, side), point in targets.items():
        _move_end(walls[index], side, point)
    return sum(sum(wall.joined) for wall in walls) > before


#: A wall can run on this far beyond the place where one of its faces stops.
_RUN_ON = 1000.0
#: The narrowest gap between two walls that can be meant.
_SLIT = 200.0
#: Furniture that stands between two walls is shorter than this.
_LONG_ENOUGH = 3000.0


def _run_on(walls: list[FoundWall], is_clear: Callable[[Vec, Vec], bool]) -> bool:
    """Joins ends without a line across them: the wall goes on, only its faces do not match.

    That happens in corners with a pier or a niche, and where walls of different thickness meet.
    """
    tree = STRtree([wall.quad(extend=_RUN_ON) for wall in walls])
    found = False
    for index, wall in enumerate(walls):
        for side, s in enumerate((wall.low, wall.high)):
            if wall.joined[side]:
                continue
            sign = -1.0 if side == 0 else 1.0
            tip = wall.frame.point(s, wall.rho)
            best = None
            for other_index in tree.query(Point(tip).buffer(_RUN_ON), "intersects").tolist():
                other = walls[other_index]
                meeting = _meeting(index, other_index, walls, tip) if other is not wall else None
                if meeting is None or meeting[1] < 0.5:
                    continue
                crossing, sine = meeting
                beyond = sign * (wall.along(crossing, s) - s)
                along = other.along(crossing, (other.low + other.high) / 2.0)
                missing = max(other.low - along, along - other.high, 0.0)
                if not -wall.thickness <= beyond <= _RUN_ON or missing > _RUN_ON:
                    continue
                if best is not None and beyond + missing >= best[0]:
                    continue
                # The near face of the other wall may be drawn through.
                face = other.thickness / (2.0 * sine) + 5.0
                way = wall.frame.path(s - sign * 15.0, s + sign * max(beyond - face, 1.0), wall.rho)
                if not is_clear(LineString(way)) and not (
                    # Nobody builds a slit like this. The line of a layer or a lining is between.
                    beyond - face <= _SLIT
                    and (wall.joined[1 - side] or wall.length >= _LONG_ENOUGH)
                ):
                    continue
                if missing:
                    end = other.low if along < other.low else other.high
                    step = 1.0 if along > end else -1.0
                    rest = max(missing - wall.thickness / (2.0 * sine) - 5.0, 1.0)
                    way = other.frame.path(end - step * 15.0, end + step * rest, other.rho)
                    if not is_clear(LineString(way)):
                        continue
                best = (beyond + missing, crossing, other_index)
            if best is None:
                continue
            _, crossing, other_index = best
            other = walls[other_index]
            _move_end(wall, side, crossing)
            wall.led[side] = True
            other.hosts += 1
            along = other.along(crossing, (other.low + other.high) / 2.0)
            if along < other.low and not other.joined[0]:
                _move_end(other, 0, crossing)
            elif along > other.high and not other.joined[1]:
                _move_end(other, 1, crossing)
            found = True
    return found


def _move_end(wall: FoundWall, side: int, point: Vec) -> None:
    wall.joined[side] = True
    if side == 0:
        wall.start, wall.low = point, wall.along(point, wall.low)
    else:
        wall.end, wall.high = point, wall.along(point, wall.high)


def _sine(a: AnyFrame, b: AnyFrame, point: Vec) -> float:
    """Of the angle between two walls at a place."""
    return abs(cross(a.direction(a.project(point)[0]), b.direction(b.project(point)[0])))


def _meeting(index: int, other: int, walls: list[FoundWall], near: Vec) -> tuple[Vec, float] | None:
    """Where two centre lines cross, next to a place, and the sine of the angle between them."""
    # Always computed in the same order, so both walls get exactly the same point.
    a, b = walls[min(index, other)], walls[max(index, other)]
    points = _crossings(a, b)
    if not points:
        return None
    point = min(points, key=lambda candidate: math.dist(candidate, near))
    return point, _sine(a.frame, b.frame, point)


def _crossings(a: FoundWall, b: FoundWall) -> list[Vec]:
    if isinstance(a.frame, ArcFrame) and isinstance(b.frame, ArcFrame):
        return circles_meet(
            a.frame.center, a.frame.radius - a.rho, b.frame.center, b.frame.radius - b.rho
        )
    if isinstance(a.frame, ArcFrame):
        return line_meets(b, a.frame, a.rho)
    if isinstance(b.frame, ArcFrame):
        return line_meets(a, b.frame, b.rho)
    p, q = a.frame.point(0.0, a.rho), b.frame.point(0.0, b.rho)
    turn = a.frame.ux * b.frame.uy - a.frame.uy * b.frame.ux
    if abs(turn) < 1e-9:
        return []
    along = ((q[0] - p[0]) * b.frame.uy - (q[1] - p[1]) * b.frame.ux) / turn
    return [(p[0] + along * a.frame.ux, p[1] + along * a.frame.uy)]


def line_meets(wall: FoundWall, circle: ArcFrame, rho: float) -> list[Vec]:
    """Where the line of a straight wall crosses a circle."""
    middle, apart = wall.frame.project(circle.center)
    radius, apart = circle.radius - rho, wall.rho - apart
    if abs(apart) >= radius:
        return []
    half = math.sqrt(radius * radius - apart * apart)
    return [wall.frame.point(middle + step, wall.rho) for step in (-half, half)]


def circles_meet(a: Vec, a_radius: float, b: Vec, b_radius: float) -> list[Vec]:
    apart = math.dist(a, b)
    if not abs(a_radius - b_radius) < apart < a_radius + b_radius:
        return []
    along = (apart * apart + a_radius * a_radius - b_radius * b_radius) / (2.0 * apart)
    half = math.sqrt(max(0.0, a_radius * a_radius - along * along))
    ux, uy = (b[0] - a[0]) / apart, (b[1] - a[1]) / apart
    return [
        (a[0] + along * ux - step * uy, a[1] + along * uy + step * ux) for step in (-half, half)
    ]


# --- Curves ---

#: The angle between walls in line, at the place where one of them begins to bend.
_IN_LINE = 0.1


def _at_most_half_circles(wall: FoundWall) -> list[FoundWall]:
    """Longer arcs become several walls in line, because one wall turns by half a circle at most."""
    if not isinstance(wall.frame, ArcFrame):
        return [wall]
    most = math.pi * wall.frame.radius
    # Round ends are half circles, some of them a hair more.
    if wall.length <= most + SAME_WALL_MM:
        return [wall]
    places = _cuts(wall, most)
    result = []
    for number, (low, high) in enumerate(itertools.pairwise([wall.low, *places, wall.high])):
        first, last = number == 0, number == len(places)
        result.append(
            replace(
                wall,
                low=low,
                high=high,
                start=wall.start if first else wall.frame.point(low, wall.rho),
                end=wall.end if last else wall.frame.point(high, wall.rho),
                openings=[item for item in wall.openings if low <= item.low < high],
                joined=[wall.joined[0] if first else True, wall.joined[1] if last else True],
                led=[wall.led[0] and first, wall.led[1] and last],
            )
        )
    return result


def _cuts(wall: FoundWall, most: float) -> list[float]:
    """Places to cut a wall, not in its openings and never further apart than `most`."""
    # Half a circle less a little, so that rounding keeps it a wall that can be bent.
    most *= 0.999
    taken = union((item.low - 1.0, item.high + 1.0) for item in wall.openings)
    result = []
    low = wall.low
    while wall.high - low > most:
        parts = math.ceil((wall.high - low) / most)
        place = low + (wall.high - low) / parts
        block = next((item for item in taken if item[0] < place < item[1]), None)
        if block:
            sides = [side for side in block if low + 1.0 < side <= low + most]
            place = min(sides, key=lambda side: abs(side - place), default=place)
        result.append(place)
        low = place
    return result
