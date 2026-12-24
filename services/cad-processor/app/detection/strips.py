"""Finds the strips between two parallel lines that are pieces of wall.

1. Lines are grouped by direction, and lines on top of or behind each other are joined ("faces").
2. Faces at wall distance from each other are candidate pairs. A pair is more likely when that
   distance is common in the drawing, when it is long or hatched, and when nothing runs between.
3. The best pairs win. A face bounds a wall on one side only, and strips never overlap.

Arcs around the same centre are parallel lines too, see `circles`.
"""

import heapq
import itertools
import math
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field, replace

import numpy as np
import shapely
from shapely import LineString, Polygon, STRtree

from app.detection.circles import ArcFrame, find_circles
from app.detection.linework import ArcShape, Band, Ring, Segment, Vec
from app.detection.settings import DetectionSettings

ANGLE_GAP = math.radians(0.15)
ANGLE_SPAN = math.radians(1.0)
SAME_WALL_MM = 6.0
#: Lines this close together are layers of one wall: plaster, insulation, a cavity.
LAYER_MM = 150.0
#: Plaster and boards on the face of a wall are at most this thick.
FINISH_MM = 40.0
#: Lines considered on one side of a line. More than any layered wall has.
MAX_LEVELS = 12

Interval = tuple[float, float]


@dataclass(frozen=True)
class Frame:
    """A direction. `s` runs along it, `rho` is the signed distance to its left."""

    ux: float
    uy: float

    def project(self, point: Vec) -> tuple[float, float]:
        x, y = point
        return x * self.ux + y * self.uy, y * self.ux - x * self.uy

    def point(self, s: float, rho: float) -> Vec:
        return s * self.ux - rho * self.uy, s * self.uy + rho * self.ux

    def direction(self, _s: float) -> Vec:
        return self.ux, self.uy

    def path(self, low: float, high: float, rho: float) -> list[Vec]:
        """The way from one place to another."""
        return [self.point(low, rho), self.point(high, rho)]


AnyFrame = Frame | ArcFrame


@dataclass
class Face:
    rho: float
    low: float
    high: float
    sources: list[tuple[float, float, str]]


@dataclass
class Strip:
    frame: AnyFrame
    #: Position of the centre line.
    rho: float
    thickness: float
    low: float
    high: float
    entity_ids: list[str]
    #: Relative trust, only for choosing between strips.
    weight: float
    filled: bool = False
    #: How it was drawn: lines, band, single.
    kind: str = "lines"

    @property
    def length(self) -> float:
        return self.high - self.low

    def quad(self, extend: float = 0.0, widen: float = 0.0) -> Polygon:
        half = self.thickness / 2.0 + widen
        return outline(self.frame, self.low - extend, self.high + extend, self.rho, half)


def outline(frame: AnyFrame, low: float, high: float, rho: float, half: float) -> Polygon:
    """The area on both sides of a line."""
    if isinstance(frame, ArcFrame):
        # A whole circle would touch itself, and nothing lies beyond its centre.
        high = min(high, low + math.tau * frame.radius - 1.0)
        half = min(half, 0.99 * (frame.radius - rho))
    return Polygon([*frame.path(low, high, rho - half), *frame.path(high, low, rho + half)])


@dataclass
class StripResult:
    strips: list[Strip] = field(default_factory=list)
    #: Thicknesses that occur often, in millimetres.
    common: list[float] = field(default_factory=list)
    faces: list[tuple[AnyFrame, list[Face]]] = field(default_factory=list)

    @property
    def face_length(self) -> float:
        return sum(face.high - face.low for _, faces in self.faces for face in faces)

    @property
    def largest(self) -> float:
        return max(self.common, default=0.0)


def find_frames(lines: Sequence[Segment | Band]) -> list[tuple[Frame, list[int]]]:
    """Groups lines by direction; opposite directions count as the same."""
    if not lines:
        return []
    ends = np.array([(*line.start, *line.end) for line in lines])
    delta = ends[:, 2:] - ends[:, :2]
    angles = np.arctan2(delta[:, 1], delta[:, 0]) % math.pi
    lengths = np.hypot(delta[:, 0], delta[:, 1])
    order = np.argsort(angles, kind="stable")
    groups: list[list[int]] = []
    first = previous = -1.0
    for index in order.tolist():
        angle = angles[index]
        if groups and angle - previous <= ANGLE_GAP and angle - first <= ANGLE_SPAN:
            groups[-1].append(index)
        else:
            groups.append([index])
            first = angle
        previous = angle
    if len(groups) > 1 and angles[order[0]] + math.pi - angles[order[-1]] <= ANGLE_GAP:
        # Directions just below 180 degrees continue at 0.
        groups[0] = groups.pop() + groups[0]
    result = []
    for group in groups:
        # Doubled angles, so that 179.9 and 0.1 degrees average to 0.
        doubled = angles[group] * 2.0
        angle = 0.5 * math.atan2(
            float((np.sin(doubled) * lengths[group]).sum()),
            float((np.cos(doubled) * lengths[group]).sum()),
        )
        result.append((Frame(math.cos(angle), math.sin(angle)), group))
    return result


def join_faces(
    frame: Frame, segments: Iterable[Segment], settings: DetectionSettings
) -> list[Face]:
    rows = []
    for segment in segments:
        (s0, rho0), (s1, rho1) = frame.project(segment.start), frame.project(segment.end)
        rows.append(((rho0 + rho1) / 2.0, min(s0, s1), max(s0, s1), segment.item.id))
    return _joined(rows, settings)


def _joined(rows: list[tuple[float, float, float, str]], settings: DetectionSettings) -> list[Face]:
    rows = sorted(rows)
    faces: list[Face] = []
    start = 0
    for index in range(1, len(rows) + 1):
        if index < len(rows) and rows[index][0] - rows[start][0] <= settings.same_line:
            continue
        group = sorted(rows[start:index], key=lambda row: row[1])
        rho = sum(row[0] * (row[2] - row[1]) for row in group) / sum(
            row[2] - row[1] for row in group
        )
        for _, low, high, source in group:
            if faces and faces[-1].rho == rho and low - faces[-1].high <= settings.snap:
                faces[-1].high = max(faces[-1].high, high)
                faces[-1].sources.append((low, high, source))
            else:
                faces.append(Face(rho, low, high, [(low, high, source)]))
        start = index
    faces.sort(key=lambda face: face.rho)
    return faces


# --- Filled areas ---


class Fills:
    """Hatched or solid areas that are as narrow as a wall. Floor patterns are not."""

    def __init__(self, rings: Iterable[Ring], settings: DetectionSettings) -> None:
        by_entity: dict[str, list[Polygon]] = defaultdict(list)
        for ring in rings:
            if ring.filled:
                by_entity[ring.item.id].append(Polygon(ring.points).buffer(0))
        shapes = []
        for loops in by_entity.values():
            shape = loops[0]
            for loop in loops[1:]:
                shape = shape.symmetric_difference(loop)
            for part in shapely.get_parts(shape):
                if part.length and 2.0 * part.area / part.length <= settings.max_wall_thickness:
                    shapes.append(part)
        self._shapes = shapes
        self._tree = STRtree(shapes) if shapes else None

    def covers(self, points: Sequence[Vec]) -> bool:
        """Whether most of the points are filled."""
        if self._tree is None:
            return False
        hits = self._tree.query(shapely.points(np.array(points)), predicate="intersects")[0]
        return len(set(hits.tolist())) >= 0.7 * len(points)


# --- Pairing ---


@dataclass
class _Pair:
    first: int
    second: int
    low: float
    high: float
    thickness: float
    #: How much the lines between and beside the pair speak for or against it.
    trust: float

    @property
    def shortest(self) -> float:
        """The length from which the pair may count without another piece in line with it."""
        # A pair with another line just outside it may be an inner layer of a thicker wall.
        layers = 2.0 * LAYER_MM if self.trust < 0.2 else 0.0
        return 1.5 * (self.thickness + layers)


def _pairs(faces: list[Face], settings: DetectionSettings) -> list[_Pair]:
    rho = np.array([face.rho for face in faces])
    low = np.array([face.low for face in faces])
    high = np.array([face.high for face in faces])
    result = []
    for i in range(len(faces)):
        begin = int(np.searchsorted(rho, rho[i] + settings.min_wall_thickness))
        end = int(np.searchsorted(rho, rho[i] + settings.max_wall_thickness, side="right"))
        if begin >= end:
            continue
        lows = np.maximum(low[begin:end], low[i])
        highs = np.minimum(high[begin:end], high[i])
        hits = np.nonzero(highs - lows > 20.0)[0]
        if len(hits) > MAX_LEVELS:
            # In a dense pattern of lines, everything would pair with everything.
            levels = np.cumsum(np.diff(rho[begin + hits], prepend=rho[begin + hits[0]]) > 0.0)
            hits = hits[levels < MAX_LEVELS]
        for offset in hits.tolist():
            j = begin + offset
            a, b = float(lows[offset]), float(highs[offset])
            trust = _trust(rho, low, high, i, j, a, b)
            result.append(_Pair(i, j, a, b, float(rho[j] - rho[i]), trust))
    return result


def _trust(
    rho: np.ndarray, lows: np.ndarray, highs: np.ndarray, first: int, second: int, *part: float
) -> float:
    """Layered walls have more lines, all close together: the outermost two are the faces."""
    low, high = part

    def along(begin: float, end: float) -> list[float]:
        """Positions of lines in a range that run along most of the pair."""
        near = slice(int(np.searchsorted(rho, begin)), int(np.searchsorted(rho, end)))
        lengths = np.minimum(highs[near], high) - np.maximum(lows[near], low)
        hits = np.nonzero(lengths > 0.0)[0]
        if not len(hits):
            return []
        levels, group = np.unique(rho[near][hits], return_inverse=True)
        return levels[np.bincount(group, lengths[hits]) > 0.7 * (high - low)].tolist()

    a, b = float(rho[first]), float(rho[second])
    trust = 1.0
    if along(a - LAYER_MM, a - 1.0) or along(b + 1.0, b + LAYER_MM):
        trust *= 0.15
    levels = [a, *along(a + 1.0, b - 1.0), b]
    if len(levels) > 2:
        # Plaster lies on the faces; what is between them can be thicker than a layer.
        core = [level for level in levels if a + FINISH_MM < level < b - FINISH_MM]
        gaps = [upper - lower for lower, upper in itertools.pairwise([a, *core, b])]
        trust *= 1.2 if not core or max(gaps) <= LAYER_MM else 0.4
    return trust


def union(intervals: Iterable[Interval]) -> list[Interval]:
    result: list[Interval] = []
    for low, high in sorted(intervals):
        if result and low <= result[-1][1]:
            result[-1] = (result[-1][0], max(result[-1][1], high))
        else:
            result.append((low, high))
    return result


def total(intervals: Iterable[Interval]) -> float:
    return sum(high - low for low, high in intervals)


def subtract(interval: Interval, holes: Iterable[Interval]) -> list[Interval]:
    low, high = interval
    result = []
    for a, b in union(holes):
        if b <= low or a >= high:
            continue
        if a > low:
            result.append((low, a))
        low = max(low, b)
    if low < high:
        result.append((low, high))
    return result


class Thicknesses:
    """How much wall length there is of each thickness."""

    BUCKET = 5.0

    def __init__(self) -> None:
        self._lengths: dict[int, float] = defaultdict(float)

    def add(self, thickness: float, length: float) -> None:
        self._lengths[round(thickness / self.BUCKET)] += length

    def amount(self, thickness: float) -> float:
        bucket = round(thickness / self.BUCKET)
        return sum(self._lengths.get(bucket + step, 0.0) for step in (-1, 0, 1))

    def share(self, thickness: float) -> float:
        """1 for the most common thickness."""
        largest = max((self.amount(key * self.BUCKET) for key in self._lengths), default=0.0)
        return self.amount(thickness) / largest if largest else 0.0


def find_strips(
    segments: Sequence[Segment],
    bands: Sequence[Band],
    rings: Iterable[Ring],
    columns: Sequence[Polygon],
    settings: DetectionSettings,
    arcs: Sequence[ArcShape] = (),
) -> StripResult:
    fills = Fills(rings, settings)
    lines: list[Segment | Band] = [*segments, *bands]
    result = StripResult()
    strips: list[Strip] = []
    prepared = []
    amounts = Thicknesses()

    def prepare(frame: AnyFrame, faces: list[Face]) -> None:
        result.faces.append((frame, faces))
        pairs = _pairs(faces, settings)
        for pair in pairs:
            length = pair.high - pair.low
            if length >= 2.0 * pair.thickness and pair.trust >= 1.0:
                amounts.add(pair.thickness, length)
        prepared.append((frame, faces, pairs))

    for frame, group in find_frames(lines):
        members = [lines[index] for index in group]
        for band in members:
            if isinstance(band, Band):
                strip = _band_strip(frame, band)
                strips.append(strip)
                amounts.add(strip.thickness, strip.length)
        prepare(frame, join_faces(frame, [x for x in members if isinstance(x, Segment)], settings))
    widths = {arc.item.id: arc.width for arc in arcs if arc.width}
    for frame, rows in find_circles([arc for arc in arcs if arc.width], settings):
        for rho, low, high, source in rows:
            weight = 10.0 * (high - low)
            strips.append(
                Strip(frame, rho, widths[source], low, high, [source], weight, kind="band")
            )
            amounts.add(widths[source], high - low)
    for frame, rows in find_circles([arc for arc in arcs if not arc.width], settings):
        prepare(frame, _joined(rows, settings))

    shares = {}

    def share(thickness: float) -> float:
        key = round(thickness)
        if key not in shares:
            shares[key] = amounts.share(thickness)
        return shares[key]

    common = sorted(
        {round(pair.thickness) for _, _, pairs in prepared for pair in pairs}
        | {round(strip.thickness) for strip in strips}
    )
    result.common = [float(value) for value in common if share(value) >= 0.1]
    minimum = max(300.0, 1.2 * result.largest)

    leftovers = []
    for frame, faces, pairs in prepared:
        picker = _Picker(frame, faces, fills, share)
        strips += picker.pick(pairs, minimum)
        leftovers.append((picker, pairs))
    strips = _drop_crossing(strips)
    strips += _short_pieces(strips, leftovers, settings)
    strips += _stubs(strips, leftovers, columns, result.common, settings)
    result.strips = on_own_circles(strips)
    return result


def on_own_circles(strips: Iterable[Strip]) -> list[Strip]:
    """Measures curved strips along their own centre line. Those in line with each other share it.

    Until now, they were measured along a circle somewhere between all arcs around one centre.
    """
    result: list[Strip] = []
    curved: dict[int, list[Strip]] = defaultdict(list)
    for strip in strips:
        if isinstance(strip.frame, ArcFrame):
            curved[id(strip.frame)].append(strip)
        else:
            result.append(strip)
    for group in curved.values():
        own: ArcFrame | None = None
        for strip in sorted(group, key=lambda item: item.rho):
            frame = strip.frame
            assert isinstance(frame, ArcFrame)
            radius = frame.radius - strip.rho
            if own is None or own.radius - radius > SAME_WALL_MM:
                own = frame.resized(radius)
            scale = own.radius / frame.radius
            result.append(
                replace(
                    strip,
                    frame=own,
                    rho=own.radius - radius,
                    low=strip.low * scale,
                    high=strip.high * scale,
                )
            )
    return result


def _band_strip(frame: Frame, band: Band) -> Strip:
    (s0, rho0), (s1, rho1) = frame.project(band.start), frame.project(band.end)
    low, high = min(s0, s1), max(s0, s1)
    ids = [band.item.id]
    rho = (rho0 + rho1) / 2.0
    return Strip(frame, rho, band.width, low, high, ids, 10.0 * (high - low), kind="band")


class _Picker:
    """Accepts the best pairs of one direction. Later pairs only get what is still free."""

    def __init__(self, frame: AnyFrame, faces: list[Face], fills: Fills, share) -> None:
        self._frame, self._faces, self._fills, self._share = frame, faces, fills, share
        self._taken: dict[int, list[tuple[float, float, float, float]]] = defaultdict(list)

    def pick(self, pairs: Iterable[_Pair], minimum: float) -> list[Strip]:
        heap = []
        for number, pair in enumerate(pairs):
            if pair.high - pair.low < max(minimum, pair.shortest):
                continue
            weight = self._weight(pair, pair.low, pair.high)
            heapq.heappush(heap, (-weight, number, pair.low, pair.high, pair))
        result = []
        count = len(heap)
        while heap:
            negative, _, low, high, pair = heapq.heappop(heap)
            free = subtract((low, high), self._blocked(pair, low, high))
            if free == [(low, high)]:
                result.append(self.accept(pair, low, high, -negative))
                continue
            for a, b in free:
                if b - a >= max(minimum, pair.shortest):
                    count += 1
                    heapq.heappush(heap, (-self._weight(pair, a, b), count, a, b, pair))
        return result

    def accept(self, pair: _Pair, low: float, high: float, weight: float) -> Strip:
        first, second = self._faces[pair.first], self._faces[pair.second]
        for key in self._keys(first.rho, second.rho):
            self._taken[key].append((first.rho, second.rho, low, high))
        ids = [
            source
            for face in (first, second)
            for a, b, source in face.sources
            if b > low and a < high
        ]
        return Strip(
            self._frame,
            (first.rho + second.rho) / 2.0,
            pair.thickness,
            low,
            high,
            list(dict.fromkeys(ids)),
            weight,
            self._filled(pair, low, high),
        )

    def is_free(self, pair: _Pair) -> bool:
        return not self._blocked(pair, pair.low, pair.high)

    @staticmethod
    def _keys(low: float, high: float) -> range:
        return range(math.floor((low - 1.0) / 500.0), math.floor((high + 1.0) / 500.0) + 1)

    def _blocked(self, pair: _Pair, low: float, high: float) -> list[Interval]:
        first, second = self._faces[pair.first].rho, self._faces[pair.second].rho
        # One millimetre more on both sides: a face has a wall on one side only.
        return [
            (a, b)
            for key in self._keys(first, second)
            for rho_low, rho_high, a, b in self._taken[key]
            if rho_low < second + 1.0 and rho_high > first - 1.0 and b > low and a < high
        ]

    def _filled(self, pair: _Pair, low: float, high: float) -> bool:
        rho = (self._faces[pair.first].rho + self._faces[pair.second].rho) / 2.0
        steps = min(9, max(3, int((high - low) / 500.0)))
        points = [
            self._frame.point(low + (high - low) * (i + 0.5) / steps, rho) for i in range(steps)
        ]
        return self._fills.covers(points)

    def _weight(self, pair: _Pair, low: float, high: float) -> float:
        weight = (high - low) * (0.3 + 0.7 * self._share(pair.thickness))
        if self._filled(pair, low, high):
            weight *= 3.0
        return weight * pair.trust


def _drop_crossing(strips: list[Strip]) -> list[Strip]:
    """Of two strips in different directions on the same spot, only the better one is real.

    Pieces in line with another strip stay: they end inside the wall that they meet.
    """
    if not strips:
        return []
    places: dict[tuple[int, int, int], int] = defaultdict(int)
    for strip in strips:
        for step in (-1, 0, 1):
            places[_place(strip, step)] += 1
    quads = [strip.quad() for strip in strips]
    left, right = STRtree(quads).query(quads, predicate="intersects")
    dropped: set[int] = set()
    pairs = sorted(
        ((a, b) for a, b in zip(left.tolist(), right.tolist(), strict=True) if a < b),
        key=lambda pair: -max(strips[pair[0]].weight, strips[pair[1]].weight),
    )
    for a, b in pairs:
        if a in dropped or b in dropped or strips[a].frame is strips[b].frame:
            continue
        shared = quads[a].intersection(quads[b]).area
        if shared > 0.5 * min(quads[a].area, quads[b].area):
            worse = a if strips[a].weight < strips[b].weight else b
            if strips[worse].kind != "band" and places[_place(strips[worse])] < 2:
                dropped.add(worse)
    return [strip for index, strip in enumerate(strips) if index not in dropped]


def _place(strip: Strip, step: int = 0) -> tuple[int, int, int]:
    return id(strip.frame), round(strip.thickness / 10.0), round(strip.rho / 10.0) + step


def _short_pieces(
    strips: list[Strip], leftovers: list[tuple["_Picker", list[_Pair]]], settings: DetectionSettings
) -> list[Strip]:
    """Short pieces, such as those beside doors, count only in line with an accepted strip.

    On their own they look the same as the space between any two short lines.
    """

    def row(rho: float) -> int:
        return math.floor(rho / SAME_WALL_MM)

    rows: dict[tuple[int, int], list[Strip]] = defaultdict(list)
    for strip in strips:
        rows[(id(strip.frame), row(strip.rho))].append(strip)
    result = []
    for picker, pairs in leftovers:
        for pair in sorted(pairs, key=lambda item: item.low - item.high):
            faces = picker._faces
            rho = (faces[pair.first].rho + faces[pair.second].rho) / 2.0
            in_line = any(
                abs(strip.rho - rho) <= SAME_WALL_MM
                and abs(strip.thickness - pair.thickness) <= SAME_WALL_MM
                and max(strip.low - pair.high, pair.low - strip.high) <= settings.max_opening
                for step in (-1, 0, 1)
                for strip in rows.get((id(picker._frame), row(rho) + step), ())
            )
            if not in_line or not picker.is_free(pair):
                continue
            result.append(picker.accept(pair, pair.low, pair.high, pair.high - pair.low))
    return result


def _stubs(
    strips: list[Strip],
    leftovers: list[tuple["_Picker", list[_Pair]]],
    columns: Sequence[Polygon],
    common: list[float],
    settings: DetectionSettings,
) -> list[Strip]:
    """Short walls with a usual thickness that end at another wall or a column."""
    solids = [*(strip.quad() for strip in strips), *columns]
    if not solids:
        return []
    tree = STRtree(solids)
    usual = {round(value) + step for value in common for step in (-2, -1, 0, 1, 2)}
    result = []
    for picker, pairs in leftovers:
        frame, faces = picker._frame, picker._faces
        for pair in sorted(pairs, key=lambda item: item.low - item.high):
            if round(pair.thickness) not in usual:
                continue
            rho = (faces[pair.first].rho + faces[pair.second].rho) / 2.0
            tips = [
                LineString(
                    [
                        frame.point(s, rho - 0.4 * pair.thickness),
                        frame.point(s, rho + 0.4 * pair.thickness),
                    ]
                )
                for s in (pair.low, pair.high)
            ]
            if not any(_against(tip, solids, tree, settings.snap) for tip in tips):
                continue
            if not picker.is_free(pair):
                continue
            quad = Polygon([*tips[0].coords, *reversed(tips[1].coords)])
            near = tree.query(quad, predicate="intersects").tolist()
            if any(solids[i].intersection(quad).area > 0.3 * quad.area for i in near):
                continue
            result.append(picker.accept(pair, pair.low, pair.high, pair.high - pair.low))
    return result


def _against(tip: LineString, solids: Sequence[Polygon], tree: STRtree, tolerance: float) -> bool:
    """Whether the whole end of a strip lies against a solid, not just a corner of it."""
    for index in tree.query(tip, predicate="dwithin", distance=tolerance).tolist():
        if solids[index].buffer(tolerance).covers(tip):
            return True
    return False
