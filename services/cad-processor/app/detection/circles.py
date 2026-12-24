"""Arcs that can be faces of curved walls, sorted by the circle that they run around.

Seen from the centre, arcs around the same centre are parallel lines: `ArcFrame` measures along the
circle and across it. So the rules that find straight walls between parallel lines also find curved
walls between such arcs.
"""

import itertools
import math
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

import numpy as np

from app.detection.linework import ArcShape, Item, Segment, Vec
from app.detection.settings import DetectionSettings

#: Shorter arcs belong to symbols.
_SHORTEST = 60.0
#: More arcs than this are a pattern. The longest are kept.
_MOST_ARCS = 3000
#: A circle with a gap of at least this angle is not closed.
_OPEN = math.pi / 2.0


@dataclass(frozen=True)
class ArcFrame:
    """A circle. `s` runs along it counter-clockwise, `rho` is the distance to its left: inwards."""

    center: Vec
    radius: float
    #: The direction in which `s` is zero. On the opposite side, `s` jumps.
    zero: float

    def project(self, point: Vec) -> tuple[float, float]:
        dx, dy = point[0] - self.center[0], point[1] - self.center[1]
        angle = (math.atan2(dy, dx) - self.zero + math.pi) % math.tau - math.pi
        return angle * self.radius, self.radius - math.hypot(dx, dy)

    def point(self, s: float, rho: float) -> Vec:
        angle, away = self.zero + s / self.radius, self.radius - rho
        return self.center[0] + away * math.cos(angle), self.center[1] + away * math.sin(angle)

    def direction(self, s: float) -> Vec:
        angle = self.zero + s / self.radius
        return -math.sin(angle), math.cos(angle)

    def path(self, low: float, high: float, rho: float) -> list[Vec]:
        """The way from one place to another, no more than a millimetre off."""
        away = max(self.radius - rho, 1.0)
        step = min(math.radians(10.0), 2.0 * math.acos(max(0.0, 1.0 - 1.0 / away)))
        count = max(1, math.ceil(abs(high - low) / self.radius / step))
        return [self.point(low + (high - low) * index / count, rho) for index in range(count + 1)]

    def resized(self, radius: float) -> "ArcFrame":
        return ArcFrame(self.center, radius, self.zero)


def path_of(arc: ArcShape) -> list[Vec]:
    start, end = math.radians(arc.start), math.radians(arc.start + arc.sweep)
    return ArcFrame(arc.center, arc.radius, 0.0).path(start * arc.radius, end * arc.radius, 0.0)


#: Distance inwards, both ends along the circle, and the entity.
Row = tuple[float, float, float, str]


def find_circles(
    arcs: Iterable[ArcShape], settings: DetectionSettings
) -> list[tuple[ArcFrame, list[Row]]]:
    """Groups arcs around the same centre that are no further apart than a wall is thick."""
    arcs = sorted(
        (arc for arc in arcs if _length(arc) >= _SHORTEST), key=lambda arc: -_length(arc)
    )[:_MOST_ARCS]
    result = []
    for center, members in _by_center(arcs, 2.0 * settings.same_line):
        members.sort(key=lambda entry: entry[1])
        group: list[tuple[ArcShape, float]] = []
        for arc, radius in members:
            if group and radius - group[-1][1] > settings.max_wall_thickness:
                result.append(_in_frame(center, group))
                group = []
            group.append((arc, radius))
        if group:
            result.append(_in_frame(center, group))
    return result


def _length(arc: ArcShape) -> float:
    return arc.radius * math.radians(arc.sweep)


def _by_center(
    arcs: list[ArcShape], tolerance: float
) -> list[tuple[Vec, list[tuple[ArcShape, float]]]]:
    """Arcs with the same distance from a centre all along, and that distance.

    The centre of a flat arc says little: a millimetre at its ends moves it a long way. So this
    looks at the arcs themselves, from the centre of the longest one.
    """
    if not arcs:
        return []
    shares = np.linspace(0.0, 1.0, 7)
    angles = np.radians(
        np.array([arc.start for arc in arcs])[:, None]
        + np.array([arc.sweep for arc in arcs])[:, None] * shares
    )
    radii = np.array([arc.radius for arc in arcs])[:, None]
    x = np.array([arc.center[0] for arc in arcs])[:, None] + radii * np.cos(angles)
    y = np.array([arc.center[1] for arc in arcs])[:, None] + radii * np.sin(angles)
    free = np.ones(len(arcs), dtype=bool)
    result = []
    for index, arc in enumerate(arcs):
        if not free[index]:
            continue
        away = np.hypot(x - arc.center[0], y - arc.center[1])
        same = free & (away.max(axis=1) - away.min(axis=1) <= tolerance)
        free &= ~same
        result.append(
            (arc.center, [(arcs[i], float(away[i].mean())) for i in np.flatnonzero(same).tolist()])
        )
    return result


def _in_frame(center: Vec, group: list[tuple[ArcShape, float]]) -> tuple[ArcFrame, list[Row]]:
    radius = sum(radius for _, radius in group) / len(group)
    around = [_seen_from(center, arc) for arc, _ in group]
    frame = ArcFrame(center, radius, _zero(around))
    rows: list[Row] = []
    half = math.pi * radius
    for (arc, own), (start, sweep) in zip(group, around, strict=True):
        if sweep >= math.tau - 1e-6:
            rows.append((radius - own, -half, half, arc.item.id))
            continue
        low = ((start - frame.zero + math.pi) % math.tau - math.pi) * radius
        high = low + sweep * radius
        rows.append((radius - own, low, min(high, half), arc.item.id))
        if high > half + 1.0:
            # Across the place where `s` jumps.
            rows.append((radius - own, -half, high - 2.0 * half, arc.item.id))
    return frame, rows


def _seen_from(center: Vec, arc: ArcShape) -> tuple[float, float]:
    """Where the arc begins and how far it goes around, in radians."""
    sweep = math.radians(arc.sweep)
    if sweep >= math.tau - 1e-6:
        return 0.0, math.tau
    first, last = (
        math.atan2(y - center[1], x - center[0])
        for x, y in (_on(arc, arc.start), _on(arc, arc.start + arc.sweep))
    )
    # The centres can differ a little, but not by as much as a turn.
    seen = (last - first) % math.tau
    return first, seen + math.tau * round((sweep - seen) / math.tau)


def _on(arc: ArcShape, angle: float) -> Vec:
    return (
        arc.center[0] + arc.radius * math.cos(math.radians(angle)),
        arc.center[1] + arc.radius * math.sin(math.radians(angle)),
    )


def _zero(arcs: list[tuple[float, float]]) -> float:
    """Opposite of the place where `s` may jump: a wide gap, or else the middle of an arc."""
    if any(sweep >= math.tau - 1e-6 for _, sweep in arcs):
        return 0.0
    ordered = sorted((start % math.tau, sweep) for start, sweep in arcs)
    first = ordered[0][0]
    reached, gap, jump = first, 0.0, first
    for start, sweep in [*ordered, (first + math.tau, 0.0)]:
        if start - reached > gap:
            gap, jump = start - reached, (start + reached) / 2.0
        reached = max(reached, start + sweep)
    # The last arc can reach over the start of the first one.
    if gap < _OPEN:
        start, sweep = max(arcs, key=lambda entry: entry[1])
        jump = start + sweep / 2.0
    return jump - math.pi


# --- Curves drawn as short straight lines ---

#: A curve turns by at most this at each corner. A bay with eight sides turns by 45 degrees.
_WIDEST_TURN = math.radians(23.0)
_SMALLEST_TURN = math.radians(0.2)
#: Straight walls that are drawn a little crooked turn by less than this altogether.
_SMALLEST_SWEEP = 4.0  # degrees
#: Corners are this close to the circle, and the middle of a line is this far off at most.
_OFF_CIRCLE = 1.5
_FLATTEST = 50.0
#: Fewer lines need others on a circle around the same centre: the other face, or the other side
#: of a window.
_ENOUGH_LINES = 3
_ENOUGH_IN_ALL = 4


def curves_in(
    lines: Sequence[Segment], known: Sequence[ArcShape], settings: DetectionSettings
) -> tuple[list[ArcShape], set[int]]:
    """Rows of short lines whose corners lie on a circle, and the ids of these lines.

    Next to a door, a curve can be only one or two lines long. These count if they lie on a circle
    around the same centre as others.
    """
    if not lines:
        return [], set()
    chains = _chains(lines)
    ends = np.array([(line.start, line.end) for line in lines])
    free = np.ones(len(lines), dtype=bool)
    arcs: list[ArcShape] = []

    def take(circle: ArcShape, least: int) -> None:
        """The lines on a circle, or on one around the same centre at wall distance.

        A circle that is only a guess has no sweep yet.
        """
        away, turn, first, hits = _on_circles(ends, circle, settings.max_wall_thickness)
        hits &= free
        if hits.sum() < least:
            return
        pieces = [
            (float(away[index]), float(first[index]), float(turn[index]), lines[index].item)
            for index in np.flatnonzero(hits).tolist()
        ]
        joined = list(_joined(circle.center, pieces))
        along: dict[float, float] = defaultdict(float)
        for arc in joined:
            along[arc.radius] += arc.sweep
        if circle.sweep or max(along.values()) >= _SMALLEST_SWEEP:
            free[hits] = False
            arcs.extend(joined)

    for members, corners in sorted(chains, key=lambda chain: -len(chain[0])):
        if not free[members].all():
            continue
        circle = _circle(corners[0], corners[len(corners) // 2], corners[-1])
        if circle is None and len(corners) > 3:
            circle = _circle(*corners[:3])
        if circle is not None:
            shape = ArcShape(*circle, 0.0, 0.0, lines[members[0]].item)
            take(shape, 1 if len(members) >= _ENOUGH_LINES else _ENOUGH_IN_ALL)
    seen: set[tuple[int, int, int]] = set()
    for circle in known:
        key = round(circle.center[0]), round(circle.center[1]), round(circle.radius / 100.0)
        if key not in seen:
            seen.add(key)
            take(circle, 1)
    return arcs, {id(lines[index]) for index in np.flatnonzero(~free).tolist()}


def _joined(center: Vec, pieces: list[tuple[float, float, float, Item]]) -> Iterable[ArcShape]:
    """Pieces of circles around one centre that follow each other become one arc."""
    pieces.sort(key=lambda piece: piece[0])
    circles: list[list[tuple[float, float, float, Item]]] = []
    for piece in pieces:
        if circles and piece[0] - circles[-1][0][0] <= 2.0 * _OFF_CIRCLE:
            circles[-1].append(piece)
        else:
            circles.append([piece])
    for circle in circles:
        radius = sum(piece[0] for piece in circle) / len(circle)
        near = 1.0 / radius
        runs: list[tuple[float, float, Item]] = []
        for _, first, turn, item in sorted(circle, key=lambda piece: piece[1]):
            if runs and first <= runs[-1][1] + near:
                runs[-1] = (runs[-1][0], max(runs[-1][1], first + turn), runs[-1][2])
            else:
                runs.append((first, first + turn, item))
        if len(runs) > 1 and runs[-1][1] - math.tau >= runs[0][0] - near:
            # Across the direction from which angles are counted.
            low, _, item = runs.pop()
            runs[0] = (low - math.tau, runs[0][1], item)
        for low, high, item in runs:
            sweep = 360.0 if high - low >= math.tau - near else math.degrees(high - low)
            yield ArcShape(center, radius, math.degrees(low), sweep, item)


def _on_circles(
    ends: np.ndarray, circle: ArcShape, reach: float
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Distance from the centre, angle seen from it and where that begins, for each line.

    At last, which lines are short pieces of a circle around this centre.
    """
    dx, dy = ends[:, :, 0] - circle.center[0], ends[:, :, 1] - circle.center[1]
    away = np.hypot(dx, dy)
    angles = np.arctan2(dy, dx)
    turn = (angles[:, 1] - angles[:, 0] + math.pi) % math.tau - math.pi
    radius = away.mean(axis=1)
    hits = (
        (np.abs(away[:, 0] - away[:, 1]) <= _OFF_CIRCLE)
        & (np.abs(radius - circle.radius) <= reach)
        & (np.abs(turn) <= _WIDEST_TURN)
        & (np.abs(turn) >= _SMALLEST_TURN)
        & (radius * (1.0 - np.cos(turn / 2.0)) <= _FLATTEST)
    )
    return radius, np.abs(turn), np.where(turn > 0.0, angles[:, 0], angles[:, 1]), hits


def _chains(lines: Sequence[Segment]) -> list[tuple[list[int], list[Vec]]]:
    """Two or more lines on the same layer that follow each other around a circle."""
    at: dict[Vec, list[tuple[int, int]]] = defaultdict(list)
    ends = [(line.start, line.end) for line in lines]

    def key(point: Vec) -> Vec:
        return round(point[0], 0), round(point[1], 0)

    for index, pair in enumerate(ends):
        for end in (0, 1):
            at[key(pair[end])].append((index, end))
    result = []
    begun: set[int] = set()
    for index, pair in enumerate(ends):
        if index in begun:
            continue
        members, corners = [index], list(pair)
        for forward in (True, False):
            tip = index
            while True:
                corner = corners[-1] if forward else corners[0]
                for other, end in at[key(corner)]:
                    if other in members or lines[other].item.layer != lines[tip].item.layer:
                        continue
                    point = ends[other][1 - end]
                    longer = [*corners, point] if forward else [point, *corners]
                    if _on_one_circle(longer, forward):
                        break
                else:
                    break
                tip, corners = other, longer
                members.append(other)
        if len(members) > 1:
            result.append((members, corners))
            if len(members) >= _ENOUGH_LINES:
                begun.update(members)
    return result


def _turns(points: Sequence[Vec]) -> list[float]:
    directions = [math.atan2(b[1] - a[1], b[0] - a[0]) for a, b in itertools.pairwise(points)]
    return [
        (after - before + math.pi) % math.tau - math.pi
        for before, after in itertools.pairwise(directions)
    ]


def _on_one_circle(points: Sequence[Vec], at_end: bool) -> bool:
    """Whether a row of points still follows a circle with the last one added."""
    turns = _turns(points[-4:] if at_end else points[:4])
    if len({turn > 0.0 for turn in turns}) > 1:
        return False
    if not all(_SMALLEST_TURN <= abs(turn) <= _WIDEST_TURN for turn in turns):
        return False
    if math.dist(points[0], points[-1]) < 1.0:
        circle = _circle(points[0], points[len(points) // 3], points[2 * len(points) // 3])
    else:
        circle = _circle(points[0], points[len(points) // 2], points[-1])
    if circle is None:
        return False
    center, radius = circle
    steps = [math.dist(a, b) for a, b in itertools.pairwise(points)]
    return max(steps) ** 2 / (8.0 * radius) <= _FLATTEST and all(
        abs(math.dist(point, center) - radius) <= _OFF_CIRCLE for point in points
    )


def _circle(a: Vec, b: Vec, c: Vec) -> tuple[Vec, float] | None:
    ax, ay, bx, by = a[0] - c[0], a[1] - c[1], b[0] - c[0], b[1] - c[1]
    twice = 2.0 * (ax * by - ay * bx)
    if abs(twice) < 1e-6:
        return None
    first, second = ax * ax + ay * ay, bx * bx + by * by
    x, y = (first * by - second * ay) / twice, (second * ax - first * bx) / twice
    return (c[0] + x, c[1] + y), math.hypot(x, y)
