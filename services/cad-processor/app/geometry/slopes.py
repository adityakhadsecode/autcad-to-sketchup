"""The surface of a roof with the same pitch everywhere, over an outline of any shape.

Each side of the outline is an eave, where a slope begins, or a gable, which goes straight up. The
surface is found by moving all eaves inwards at the same speed while gables stay where they are, as
if the outline was flooded: the time at which a place is reached is its height. Corners leave hips
and valleys behind, and where two sides meet, there is a ridge. This is known as the straight
skeleton of the outline.

Every ridge, hip and valley is used by exactly two faces, in opposite directions. So the faces
always fit together, whatever the outline looks like.
"""

import itertools
import math
from collections import Counter, defaultdict
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from app.geometry.axis import Vec, cluster, cross, dot
from app.geometry.solid import Tracer

#: Sides whose directions differ by less than this (in radians) are parallel.
_PARALLEL = 1e-3


class SlopeError(ValueError):
    """There is no roof with these gables."""


@dataclass(frozen=True)
class Side:
    """One side of an outline that has the building on its left."""

    start: Vec
    end: Vec
    gable: bool = False


@dataclass(frozen=True)
class SlopeFace:
    #: Any of the sides at which this face begins. Sides in one line have the same face.
    side: Side
    #: Outline and holes, seen from outside.
    loops: list[list[int]]


@dataclass(frozen=True)
class Slopes:
    points: list[Vec]
    #: For each point, how far the eaves have moved when they get there.
    depths: list[float]
    faces: list[SlopeFace]


@dataclass(frozen=True)
class _Front:
    """A side on its way inwards."""

    direction: Vec
    speed: float

    @property
    def inwards(self) -> Vec:
        return (-self.direction[1], self.direction[0])


@dataclass(frozen=True)
class _Corner:
    """Where one front ends and the next one begins, since it was at `point`."""

    node: int
    point: Vec
    time: float
    before: int
    after: int
    velocity: Vec


def find_slopes(rings: Sequence[Sequence[Side]], near: float) -> Slopes:
    """The faces over outlines with holes. Places closer together than `near` are one.

    Holes run clockwise, so that the building is on the left of all sides.
    """
    return _Flood(rings, near).run()


class _Flood:
    def __init__(self, rings: Sequence[Sequence[Side]], near: float) -> None:
        self.near = near
        self.points: list[Vec] = []
        self.depths: list[float] = []
        self.same: dict[int, int] = {}
        self.fronts: list[_Front] = []
        self.sides: list[Side] = []
        #: For each front, the directed edges of its face.
        self.edges: list[Counter[tuple[int, int]]] = []
        self.time = 0.0
        self.loops: list[list[_Corner]] = []
        for ring in rings:
            numbers = [self._front(side) for side in ring]
            nodes = [self._node(side.start, 0.0) for side in ring]
            for index, number in enumerate(numbers):
                self.edges[number][nodes[index], nodes[(index + 1) % len(ring)]] += 1
            self.loops.append(
                [
                    self._corner(nodes[index], side.start, numbers[index - 1], numbers[index])
                    for index, side in enumerate(ring)
                    if numbers[index - 1] != numbers[index]
                ]
            )

    def _front(self, side: Side) -> int:
        length = math.dist(side.start, side.end)
        direction = (
            (side.end[0] - side.start[0]) / length,
            (side.end[1] - side.start[1]) / length,
        )
        if not side.gable:
            for index, (front, other) in enumerate(zip(self.fronts, self.sides, strict=True)):
                if other.gable or dot(front.direction, direction) < 0.0:
                    continue
                across = [
                    abs(cross(front.direction, _minus(point, other.start)))
                    for point in (side.start, side.end)
                ]
                if max(across) <= self.near:
                    return index
        self.fronts.append(_Front(direction, 0.0 if side.gable else 1.0))
        self.sides.append(side)
        self.edges.append(Counter())
        return len(self.fronts) - 1

    def _node(self, point: Vec, depth: float) -> int:
        self.points.append(point)
        self.depths.append(depth)
        return len(self.points) - 1

    def _corner(self, node: int, point: Vec, before: int, after: int) -> _Corner:
        velocity = _velocity(self.fronts[before], self.fronts[after])
        return _Corner(node, point, self.time, before, after, velocity)

    # --- Events ---

    def run(self) -> Slopes:
        # Where the outline touches itself, it is two outlines from the start.
        self._reconnect()
        count = sum(len(loop) for loop in self.loops)
        for _ in range(20 * count + 50):
            if not self.loops:
                return self._result()
            self.time += self._until_next()
            self._reconnect()
        raise SlopeError("the slopes do not come to an end")

    def _until_next(self) -> float:
        """The time until a side has no length left, or a corner runs into another side."""
        corners = [corner for loop in self.loops for corner in loop]
        after = np.array(_followers(self.loops))
        place = np.array([self._place(corner) for corner in corners])
        moving = np.array([corner.velocity for corner in corners])
        along = np.array([self.fronts[corner.after].direction for corner in corners])
        speed = np.array([self.fronts[corner.after].speed for corner in corners])
        inwards = np.column_stack([-along[:, 1], along[:, 0]])

        lengths = ((place[after] - place) * along).sum(axis=1)
        growth = ((moving[after] - moving) * along).sum(axis=1)
        shrinking = growth < -1e-9
        times = list(np.maximum(lengths[shrinking], 0.0) / -growth[shrinking])

        turns = np.array([self._turn(corner) for corner in corners])
        reflex = np.flatnonzero(turns < -_PARALLEL)
        if len(reflex):
            # One row for each corner that points inwards, one column for each side. A hit has to
            # be close enough to be joined afterwards, even if it is off both ways.
            slack = self.near / 2.0
            away = place[reflex] @ inwards.T - (place * inwards).sum(axis=1)
            closing = moving[reflex] @ inwards.T - speed
            with np.errstate(divide="ignore", invalid="ignore"):
                when = np.maximum(away, 0.0) / -closing
            hits = (closing < -1e-9) & (away > -slack)
            here = np.arange(len(corners))
            hits &= here != reflex[:, None]
            hits &= after[here] != reflex[:, None]
            when = np.where(hits, when, 0.0)
            reached = place[reflex] @ along.T + when * (moving[reflex] @ along.T)
            low = (place * along).sum(axis=1) + when * (moving * along).sum(axis=1)
            high = (place[after] * along).sum(axis=1) + when * (moving[after] * along).sum(axis=1)
            hits &= (reached >= low - slack) & (reached <= high + slack)
            times += list(when[hits])
        if not times:
            raise SlopeError("at least one slope is needed to close the roof")
        return float(min(times))

    def _place(self, corner: _Corner) -> Vec:
        passed = self.time - corner.time
        return (
            corner.point[0] + corner.velocity[0] * passed,
            corner.point[1] + corner.velocity[1] * passed,
        )

    def _turn(self, corner: _Corner) -> float:
        return cross(self.fronts[corner.before].direction, self.fronts[corner.after].direction)

    def _reconnect(self) -> None:
        """Takes the fronts as they are now, and finds out which of them go on, and in which order.

        This looks only at what touches. So it does not matter how many things happen at once, which
        in buildings is the rule.
        """
        corners = [corner for loop in self.loops for corner in loop]
        after = _followers(self.loops)
        places = [self._place(corner) for corner in corners]
        groups = cluster(places, self.near)
        group_of = {index: number for number, group in enumerate(groups) for index in group}
        spots = [_mean([places[index] for index in group]) for group in groups]

        pieces: list[tuple[int, int, int]] = []
        for index, corner in enumerate(corners):
            first, last = group_of[index], group_of[after[index]]
            if first != last:
                stops = [first, *self._between(spots, first, last), last]
                pieces += [(a, b, corner.after) for a, b in itertools.pairwise(stops)]

        # Two fronts on top of each other have met. This is a ridge, or the top edge of a gable.
        waiting: dict[tuple[int, int], list[int]] = defaultdict(list)
        going_on: list[tuple[int, int, int]] = []
        met: list[tuple[int, int, int, int]] = []
        for a, b, front in pieces:
            if waiting.get((b, a)):
                met.append((a, b, front, waiting[b, a].pop()))
            else:
                waiting[a, b].append(front)
        for (a, b), fronts in waiting.items():
            going_on += [(a, b, front) for front in fronts]

        arriving: dict[int, list[int]] = defaultdict(list)
        leaving: dict[int, list[int]] = defaultdict(list)
        for piece, (a, b, _) in enumerate(going_on):
            leaving[a].append(piece)
            arriving[b].append(piece)
        following = {
            before: behind
            for spot, pieces_in in arriving.items()
            for before, behind in self._pairs(going_on, pieces_in, leaving[spot])
        }

        nodes: dict[int, int] = {}

        def node(spot: int) -> int:
            if spot not in nodes:
                nodes[spot] = self._node(spots[spot], self.time)
            return nodes[spot]

        for a, b, one, other in met:
            self.edges[one][node(b), node(a)] += 1
            self.edges[other][node(a), node(b)] += 1

        # Corners at which nothing happened go on as before.
        kept: dict[int, _Corner] = {}
        for spot, group in enumerate(groups):
            corner = corners[group[0]]
            if len(group) == 1 and spot not in nodes and len(arriving[spot]) == 1:
                (before,) = arriving[spot]
                fronts = (going_on[before][2], going_on[following[before]][2])
                if fronts == (corner.before, corner.after):
                    kept[spot] = corner
                    continue
            for index in group:
                self._arc(corners[index], node(spot))
        self.loops = []
        open_pieces = dict.fromkeys(range(len(going_on)))
        while open_pieces:
            piece = next(iter(open_pieces))
            loop = []
            while piece in open_pieces:
                del open_pieces[piece]
                spot, front = going_on[piece][1:]
                piece = following[piece]
                behind = going_on[piece][2]
                if spot in kept:
                    loop.append(kept[spot])
                elif front != behind:
                    loop.append(self._corner(node(spot), spots[spot], front, behind))
            if len(loop) < 3:
                raise SlopeError("the slopes do not fit together")
            self.loops.append(loop)

    def _between(self, spots: list[Vec], first: int, last: int) -> list[int]:
        """Other places on the way from the first to the last, in order."""
        start, end = spots[first], spots[last]
        length = math.dist(start, end)
        ahead = ((end[0] - start[0]) / length, (end[1] - start[1]) / length)
        away = np.array(spots) - np.array(start)
        along = away @ np.array(ahead)
        across = np.abs(away @ np.array((-ahead[1], ahead[0])))
        on_it = (across <= self.near) & (along > 0.0) & (along < length)
        on_it[[first, last]] = False
        return sorted(np.flatnonzero(on_it).tolist(), key=lambda spot: along[spot])

    def _pairs(
        self, pieces: list[tuple[int, int, int]], arriving: list[int], leaving: list[int]
    ) -> list[tuple[int, int]]:
        """Which piece follows on which. Where areas only touch in a point, they stay apart."""
        if len(arriving) != len(leaving):
            raise SlopeError("the slopes do not fit together")
        if len(arriving) == 1:
            return [(arriving[0], leaving[0])]

        def inside(before: int, behind: int) -> float:
            (ax, ay), (bx, by) = (self.fronts[pieces[i][2]].direction for i in (before, behind))
            return (math.atan2(-ay, -ax) - math.atan2(by, bx)) % math.tau

        options = sorted((inside(a, b), a, b) for a in arriving for b in leaving)
        result, used = [], set()
        for _, a, b in options:
            if ("in", a) not in used and ("out", b) not in used:
                used |= {("in", a), ("out", b)}
                result.append((a, b))
        return result

    def _arc(self, corner: _Corner, node: int) -> None:
        """The way that a corner went: a hip or a valley, or the slanted edge of a gable."""
        if math.dist(self.points[corner.node], self.points[node]) <= self.near and (
            self.time - corner.time <= self.near
        ):
            # The older one counts, so that the corners of the outline stay where they are.
            older, newer = sorted((self._first(corner.node), self._first(node)))
            if older != newer:
                self.same[newer] = older
            return
        self.edges[corner.before][corner.node, node] += 1
        self.edges[corner.after][node, corner.node] += 1

    # --- Result ---

    def _first(self, node: int) -> int:
        while node in self.same:
            node = self.same[node]
        return node

    def _result(self) -> Slopes:
        faces = []
        for front, side, counted in zip(self.fronts, self.sides, self.edges, strict=True):
            edges: Counter[tuple[int, int]] = Counter()
            for (a, b), count in counted.items():
                a, b = self._first(a), self._first(b)
                if a != b:
                    edges[a, b] += count
            # Edges between two parts of the same face are not needed.
            open_edges = [
                edge
                for edge, count in edges.items()
                for _ in range(count - min(count, edges[edge[::-1]]))
            ]

            def at(node: int, front=front, side=side) -> Vec:
                if side.gable:
                    away = _minus(self.points[node], side.start)
                    return dot(away, front.direction), self.depths[node]
                return self.points[node]

            for loops in Tracer(at).polygons(open_edges):
                faces.append(SlopeFace(side, loops))
        return Slopes(self.points, self.depths, faces)


def _velocity(before: _Front, after: _Front) -> Vec:
    """How a corner moves so that it stays on both fronts."""
    turn = cross(before.direction, after.direction)
    (ax, ay), (bx, by) = before.inwards, after.inwards
    if abs(turn) < _PARALLEL and dot(before.direction, after.direction) > 0.0:
        if before.speed != after.speed:
            raise SlopeError("a gable and a slope are in one line")
        return (ax * after.speed, ay * after.speed)
    if turn < 0.0 and not (before.speed and after.speed):
        # The gable would go on through the building, as a wall between two heights.
        raise SlopeError("a gable has to be between two corners that point outwards")
    if abs(turn) < 1e-9:
        raise SlopeError("two slopes face each other without a ridge")
    return (
        (before.speed * by - after.speed * ay) / turn,
        (after.speed * ax - before.speed * bx) / turn,
    )


def _followers(loops: Sequence[Sequence[_Corner]]) -> list[int]:
    """For each corner, the number of the next one in its loop."""
    result = []
    for loop in loops:
        first = len(result)
        result += [first + (index + 1) % len(loop) for index in range(len(loop))]
    return result


def _minus(a: Vec, b: Vec) -> Vec:
    return (a[0] - b[0], a[1] - b[1])


def _mean(points: Sequence[Vec]) -> Vec:
    xs, ys = zip(*points, strict=True)
    return (sum(xs) / len(points), sum(ys) / len(points))
