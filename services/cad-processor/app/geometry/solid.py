"""Closed solids from stacked plan areas, and from side views.

Everything in a storey is a pile of horizontal layers: between two heights, a wall covers one area
of the plan, with gaps where its doors and windows are. This module turns such a pile into one
closed surface, without boolean operations on meshes.

The areas of all layers are first cut into cells that share their corners exactly. A face is then
wherever a filled cell meets an empty one. That makes the surface closed for any input. Faces in one
plane are joined, so the side of a wall is a single face with a hole for every window, as a person
would model it.
"""

import itertools
import math
from collections import defaultdict
from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass, field, replace

import numpy as np
import shapely
from shapely import MultiPolygon, Polygon

Vec2 = tuple[float, float]
#: A corner of the cells and a level: the vertex before it gets a number.
Key = tuple[int, int]
Loop = list[Key]
#: Outline and holes, the direction it looks in, and where the vertices are in its plane.
FlatFace = tuple[list[Loop], tuple[float, float, float], Callable[[Key], Vec2]]


@dataclass(frozen=True)
class Slope:
    """A plane over a part of the plan. The height at a place is `base + dx * x + dy * y`."""

    area: Polygon
    base: float
    dx: float
    dy: float

    def at(self, x, y):
        return self.base + self.dx * x + self.dy * y

    @property
    def normal(self) -> tuple[float, float, float]:
        length = math.hypot(self.dx, self.dy, 1.0)
        return (-self.dx / length, -self.dy / length, 1.0 / length)


@dataclass(frozen=True)
class Surface:
    """A height that is not the same everywhere. Next to each other, slopes have the same height."""

    slopes: tuple[Slope, ...]

    def raised(self, by: float) -> "Surface":
        return Surface(tuple(replace(slope, base=slope.base + by) for slope in self.slopes))

    def volume_over(self, area: Polygon | MultiPolygon) -> float:
        total = 0.0
        for slope in self.slopes:
            part = shapely.intersection(slope.area, area)
            if part.area:
                total += part.area * slope.at(*shapely.get_coordinates(shapely.centroid(part))[0])
        return total


@dataclass(frozen=True)
class Layer:
    bottom: float | Surface
    top: float | Surface
    area: Polygon | MultiPolygon

    @property
    def volume(self) -> float:
        return self._below(self.top) - self._below(self.bottom)

    def _below(self, height: float | Surface) -> float:
        if isinstance(height, Surface):
            return height.volume_over(self.area)
        return self.area.area * height


@dataclass(frozen=True)
class Face:
    """A flat face. The first loop is its edge, seen counter-clockwise from outside; then holes."""

    loops: list[list[int]]
    normal: tuple[float, float, float]


@dataclass
class Solid:
    vertices: np.ndarray
    faces: list[Face]
    triangles: np.ndarray
    #: For each triangle, the number of its face.
    face_of: np.ndarray
    #: What the layers add up to, independent of the surface.
    expected_volume: float
    #: What corners were rounded to.
    grid: float
    volume: float = field(init=False)

    def __post_init__(self) -> None:
        self.volume = _enclosed_volume(self.vertices, self.triangles)

    def problems(self) -> list[str]:
        """What is wrong with the surface. Empty for a closed solid of the right size."""
        found = []
        edges = np.concatenate([self.triangles[:, [i, (i + 1) % 3]] for i in range(3)])
        count = len(self.vertices)
        forward = np.sort(edges[:, 0] * count + edges[:, 1])
        backward = np.sort(edges[:, 1] * count + edges[:, 0])
        # Every edge is used once in each direction: no holes, and all faces look outwards.
        if not np.array_equal(forward, backward):
            found.append("the surface is not closed")
        corners = self.vertices[self.triangles]
        doubled = np.linalg.norm(
            np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), axis=1
        )
        if any(self._is_avoidable(index) for index in np.flatnonzero(doubled == 0.0)):
            found.append("a triangle has no area")
        # Rounding moves the surface by less than one grid step, and points left out by up to four.
        allowed = 5.0 * self.grid * doubled.sum() / 2.0 + 1e-9 * abs(self.expected_volume)
        if not abs(self.volume - self.expected_volume) <= allowed:
            found.append(f"the volume is {self.volume:g} instead of {self.expected_volume:g}")
        return found

    def finest(self) -> float:
        """The length of the shortest edge, or the height of the lowest triangle if that is less."""
        corners = self.vertices[self.triangles]
        sides = np.linalg.norm(corners - np.roll(corners, -1, axis=1), axis=2)
        doubled = np.linalg.norm(
            np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]), axis=1
        )
        longest = np.maximum(sides.max(axis=1), np.finfo(float).tiny)
        return float(min(sides.min(), (doubled / longest).min()))

    def _is_avoidable(self, flat: int) -> bool:
        """Whether the face could have been divided without this triangle, which is only a line.

        Not if its longest side is an edge of the face. Then that edge runs exactly over another
        corner, as in a slit that is as narrow as the grid.
        """
        a, b, c = self.triangles[flat].tolist()
        start, end = max(
            ((a, b), (b, c), (c, a)),
            key=lambda side: math.dist(self.vertices[side[0]], self.vertices[side[1]]),
        )
        others = self.triangles[self.face_of == self.face_of[flat]]
        return bool(((others == end) & (np.roll(others, -1, axis=1) == start)).any())


def stack(layers: Sequence[Layer], grid: float) -> Solid | None:
    """The solid made of layers that do not overlap in height. None if they are all empty.

    Corners are rounded to `grid`, which has to be far below anything that matters. Surfaces have to
    be above all layers with a level top, and in the order of the layers.
    """
    layers = [layer for layer in layers if layer.area.area > 0 and _is_open(layer)]
    ends = [height for layer in layers for height in (layer.bottom, layer.top)]
    surfaces = list(dict.fromkeys(end for end in ends if isinstance(end, Surface)))
    flat = sorted({end for end in ends if not isinstance(end, Surface)})
    levels: list[float | Surface] = [*flat, *surfaces]
    edges = [
        slope.area
        for surface in surfaces
        for slope in surface.slopes
        if any(slope.area.intersects(layer.area) for layer in layers)
    ]
    cells = _Cells.of([layer.area for layer in layers], edges, grid) if layers else None
    if cells is None:
        return None
    # One column for each space between two levels, with empty ones below and above everything.
    filled = np.zeros((len(cells.rings), len(levels) + 1), dtype=bool)
    for index, layer in enumerate(layers):
        first, last = levels.index(layer.bottom), levels.index(layer.top)
        filled[:, first + 1 : last + 1] |= cells.inside[:, [index]]
    heights = _Heights(cells, levels, 4.0 * grid)
    # Where two levels meet, there is nothing between them.
    filled[:, 1:-1] &= heights.are_apart

    tracer = Tracer(cells.at)
    faces: list[FlatFace] = []
    for level in range(len(levels)):
        below, above = filled[:, level], filled[:, level + 1]
        for chosen, up in ((below & ~above, True), (above & ~below, False)):
            for part, upwards in heights.planes(level, chosen):
                normal = upwards if up else (-upwards[0], -upwards[1], -upwards[2])
                for loops in tracer.polygons(cells.outline(part)):
                    keyed = [[heights.key(node, level) for node in loop] for loop in loops]
                    if not up:
                        keyed = [loop[::-1] for loop in keyed]
                    faces.append((keyed, normal, _mirrored(cells.points, not up)))
    for chain, exposed in _sides(cells, filled):
        faces += _side_faces(cells.points, heights, chain, exposed)
    volume = sum(layer.volume for layer in layers)
    return _assemble(cells.points, heights, faces, grid, volume)


def _is_open(layer: Layer) -> bool:
    if isinstance(layer.bottom, Surface) or isinstance(layer.top, Surface):
        return layer.bottom != layer.top
    return layer.top > layer.bottom


def extrude(
    profile: Sequence[Vec2],
    at: Callable[[float, float], Vec2],
    low: float,
    high: float,
    grid: float,
) -> Solid:
    """The solid with this side view: distance along a line and height, counter-clockwise.

    `at` gives the place in the plan of a distance along the line and to its left. The solid reaches
    from `low` to `high` across.
    """
    count = len(profile)
    corners = [(*at(along, across), up) for across in (low, high) for along, up in profile]
    ahead = np.subtract(at(1.0, 0.0), at(0.0, 0.0))
    left = (-ahead[1], ahead[0], 0.0)
    keys = [(index, 0) for index in range(count)]
    side = _triangulate([keys], lambda key: profile[key[0]], lambda key: key[0], 4.0 * grid)

    # The right side is seen from outside with the line going to the right, the left one mirrored.
    faces = [
        Face([list(range(count))], (-left[0], -left[1], 0.0)),
        Face([[count + index for index in reversed(range(count))]], left),
    ]
    triangles = side + [(count + a, count + c, count + b) for a, b, c in side]
    face_of = [0] * len(side) + [1] * len(side)
    for here, (start, end) in enumerate(itertools.pairwise([*profile, profile[0]])):
        there, length = (here + 1) % count, math.dist(start, end)
        out, up = (end[1] - start[1]) / length, (start[0] - end[0]) / length
        loop = [here, count + here, count + there, there]
        faces.append(Face([loop], (float(ahead[0] * out), float(ahead[1] * out), up)))
        triangles += [(loop[0], loop[1], loop[2]), (loop[0], loop[2], loop[3])]
        face_of += [len(faces) - 1] * 2
    return Solid(
        vertices=np.round(np.array(corners) / grid) * grid,
        faces=faces,
        triangles=np.array(triangles, dtype=np.int64),
        face_of=np.array(face_of, dtype=np.int64),
        expected_volume=_area(profile) * (high - low),
        grid=grid,
    )


def _mirrored(points: list[Vec2], mirror: bool) -> Callable[[Key], Vec2]:
    """Position in a face that is seen from above, or from below."""
    if mirror:
        return lambda key: (-points[key[0]][0], points[key[0]][1])
    return lambda key: points[key[0]]


# --- Cells ---


class _Cells:
    """Pieces of the plan that share their corners exactly."""

    def __init__(self, pieces: list[Polygon], areas: Sequence, grid: float) -> None:
        self.middles = _middles(pieces)
        self.points: list[Vec2] = []
        self.straight = 4.0 * grid
        numbers: dict[Vec2, int] = {}
        self.rings: list[list[list[int]]] = []
        #: For each edge, the cell on its left.
        self.left: dict[tuple[int, int], int] = {}
        for index, piece in enumerate(pieces):
            rings = []
            for ring in (piece.exterior, *piece.interiors):
                nodes = []
                for point in ring.coords[:-1]:
                    if point not in numbers:
                        numbers[point] = len(self.points)
                        self.points.append(point)
                    nodes.append(numbers[point])
                rings.append(nodes)
                for edge in zip(nodes, [*nodes[1:], nodes[0]], strict=True):
                    self.left[edge] = index
            self.rings.append(rings)
        self.inside = self.are_in(areas)

    def are_in(self, areas: Sequence[Polygon | MultiPolygon]) -> np.ndarray:
        """One row for each cell, one column for each area."""
        xs, ys = self.middles.T
        return np.column_stack([shapely.contains_xy(area, xs, ys) for area in areas])

    def over(self, areas: Sequence[Polygon]) -> tuple[np.ndarray, np.ndarray]:
        """For each cell that is used, whether it is in one of the areas, and in which one.

        For those in none, as at a rounded edge, this is the closest one.
        """
        over = self.are_in(areas)
        used, within = self.inside.any(axis=1), over.any(axis=1)
        result = np.where(within & used, over.argmax(axis=1), -1)
        for cell in np.flatnonzero(~within & used):
            result[cell] = shapely.distance(areas, shapely.Point(self.middles[cell])).argmin()
        return within, result

    @classmethod
    def of(
        cls,
        areas: Sequence[Polygon | MultiPolygon],
        dividers: Sequence[Polygon],
        grid: float,
    ) -> "_Cells | None":
        """The pieces between the edges of all areas and dividers."""
        edges = shapely.boundary(np.array([*areas, *dividers]))
        lines = shapely.unary_union(edges, grid_size=grid)
        pieces = shapely.get_parts(shapely.polygonize(shapely.get_parts(lines)))
        pieces = shapely.orient_polygons(pieces, exterior_cw=False)
        return cls(list(pieces), areas, grid) if len(pieces) else None

    def at(self, node: int) -> Vec2:
        return self.points[node]

    def outline(self, chosen: np.ndarray) -> list[tuple[int, int]]:
        """Edges around the chosen cells, which are on the left."""
        if not chosen.any():
            return []
        return [
            (a, b)
            for (a, b), cell in self.left.items()
            if chosen[cell] and not ((other := self.left.get((b, a))) is not None and chosen[other])
        ]

    def continues(self, a: int, b: int, c: int) -> bool:
        """Whether the way from a over b to c is straight."""
        return _is_straight(self.points[a], self.points[b], self.points[c], self.straight)

    def in_line(self, nodes: list[int]) -> bool:
        """Whether all points are on the line from the first to the last."""
        points = [self.points[node] for node in nodes]
        return _farthest(points)[1] <= self.straight


class _Heights:
    """How high each level is at each corner of the cells."""

    def __init__(self, cells: _Cells, levels: Sequence[float | Surface], near: float) -> None:
        self.count = len(levels)
        self._at = np.empty((len(cells.points), len(levels)))
        #: For each surface, the slope over each cell.
        self._slopes: dict[int, tuple[Surface, np.ndarray]] = {}
        for index, level in enumerate(levels):
            if isinstance(level, Surface):
                within, chosen = cells.over([slope.area for slope in level.slopes])
                self._slopes[index] = level, chosen
                self._at[:, index] = self._of_surface(cells, level, within, chosen)
            else:
                self._at[:, index] = level
        # Points that are at the same place on two levels are one.
        self._lowest = np.zeros(self._at.shape, dtype=int)
        for level in range(1, len(levels)):
            same = self._at[:, level] - self._at[:, level - 1] <= near
            self._lowest[:, level] = np.where(same, self._lowest[:, level - 1], level)
        #: For each cell and each space between two levels, whether there is something between them.
        self.are_apart = np.array(
            [
                (self._lowest[ring, 1:] == np.arange(1, len(levels))).any(axis=0)
                for ring in ([node for loop in rings for node in loop] for rings in cells.rings)
            ]
        ).reshape(len(cells.rings), len(levels) - 1)

    @staticmethod
    def _of_surface(
        cells: _Cells, surface: Surface, within: np.ndarray, chosen: np.ndarray
    ) -> np.ndarray:
        result = np.full(len(cells.points), np.nan)
        # Slopes only go on beyond their edge where there is no other.
        used = chosen >= 0
        for cell in (*np.flatnonzero(used & within), *np.flatnonzero(used & ~within)):
            slope = surface.slopes[chosen[cell]]
            for node in (node for ring in cells.rings[cell] for node in ring):
                if np.isnan(result[node]):
                    result[node] = slope.at(*cells.points[node])
        return result

    def key(self, node: int, level: int) -> Key:
        return node, int(self._lowest[node, level])

    def at(self, key: Key) -> float:
        return float(self._at[key])

    def planes(
        self, level: int, chosen: np.ndarray
    ) -> Iterable[tuple[np.ndarray, tuple[float, float, float]]]:
        """The chosen cells in groups that are in one plane on this level, with its direction."""
        if level not in self._slopes:
            yield chosen, (0.0, 0.0, 1.0)
            return
        surface, over = self._slopes[level]
        for index in np.unique(over[chosen]).tolist():
            yield chosen & (over == index), surface.slopes[index].normal


def _middles(pieces: list[Polygon]) -> np.ndarray:
    """A point in each piece, well away from its edges.

    Shapely has functions for a point inside, but it can be so close to an edge that rounding
    decides in which area it is. This takes the middle of the largest circle in a triangle.
    """
    triangles, owner = shapely.get_parts(
        shapely.constrained_delaunay_triangles(pieces), return_index=True
    )
    corners = shapely.get_coordinates(triangles).reshape(-1, 4, 2)[:, :3]
    # The length of the side opposite to each corner.
    sides = np.linalg.norm(np.roll(corners, -1, axis=1) - np.roll(corners, 1, axis=1), axis=2)
    around = sides.sum(axis=1)
    middles = (corners * sides[:, :, None]).sum(axis=1) / around[:, None]
    by_radius = np.lexsort((shapely.area(triangles) / around, owner))
    # The last triangle of each piece in this order has the largest circle.
    last = np.flatnonzero(np.diff(owner[by_radius], append=len(pieces)))
    return middles[by_radius[last]]


def _farthest(points: Sequence[Vec2]) -> tuple[int, float]:
    """The point between the ends that is farthest from the line between them, and how far."""
    (x0, y0), (x1, y1) = points[0], points[-1]
    dx, dy = x1 - x0, y1 - y0
    square = dx * dx + dy * dy
    best, distance = 0, 0.0
    for index in range(1, len(points) - 1):
        x, y = points[index][0] - x0, points[index][1] - y0
        along = min(1.0, max(0.0, (x * dx + y * dy) / square)) if square else 0.0
        away = math.hypot(x - along * dx, y - along * dy)
        if away > distance:
            best, distance = index, away
    return best, distance


def _is_straight(a: Vec2, b: Vec2, c: Vec2, tolerance: float) -> bool:
    ax, ay, cx, cy = a[0] - b[0], a[1] - b[1], c[0] - b[0], c[1] - b[1]
    if ax * cx + ay * cy >= 0.0:
        return False
    return abs(ax * cy - ay * cx) <= tolerance * math.hypot(cx - ax, cy - ay)


# --- Faces ---


class Tracer:
    """Joins directed edges to loops, and loops to polygons with holes."""

    def __init__(self, at: Callable[[int], Vec2]) -> None:
        self.at = at

    def polygons(self, edges: Iterable[tuple[int, int]]) -> list[list[list[int]]]:
        outer, holes = [], []
        for loop in self._loops(edges):
            (outer if _area([self.at(node) for node in loop]) > 0 else holes).append(loop)
        if not holes:
            return [[loop] for loop in outer]
        if len(outer) == 1:
            return [[outer[0], *holes]]
        shapes = [Polygon([self.at(node) for node in loop]) for loop in outer]
        polygons = [[loop] for loop in outer]
        for hole in holes:
            edge = Polygon([self.at(node) for node in hole])
            inside = edge.representative_point()
            # Smaller ones around the point are islands in the hole.
            around = [
                i
                for i, shape in enumerate(shapes)
                if shape.area > edge.area and shape.contains(inside)
            ]
            polygons[min(around, key=lambda i: shapes[i].area)].append(hole)
        return polygons

    def _loops(self, edges: Iterable[tuple[int, int]]) -> list[list[int]]:
        onward: dict[int, list[int]] = defaultdict(list)
        for a, b in edges:
            onward[a].append(b)
        loops = []
        while onward:
            start = before = next(iter(onward))
            path, places = [start], {start: 0}
            while path[-1] in onward:
                here = path[-1]
                options = onward[here]
                following = options[0]
                if len(options) > 1 and before != here:
                    turns = [(self._sweep(before, here, node), node) for node in options]
                    following = min(turns)[1]
                options.remove(following)
                if not options:
                    del onward[here]
                before = here
                if following not in places:
                    places[following] = len(path)
                    path.append(following)
                    continue
                # Back at an earlier point. Where areas touch in one point, others are still open.
                first = places[following]
                loops.append(path[first:])
                for node in path[first + 1 :]:
                    del places[node]
                del path[first + 1 :]
        return loops

    def _sweep(self, before: int, here: int, after: int) -> float:
        """Angle through the area on the left, from where the path came to where it could go on."""
        (px, py), (x, y), (qx, qy) = self.at(before), self.at(here), self.at(after)
        turn = math.atan2(py - y, px - x) - math.atan2(qy - y, qx - x)
        return turn % math.tau


def _sides(cells: _Cells, filled: np.ndarray) -> Iterable[tuple[list[int], np.ndarray]]:
    """Vertical faces: straight runs of edges, and between which levels each edge is a face."""
    exposed: dict[tuple[int, int], np.ndarray] = {}
    for (a, b), cell in cells.left.items():
        other = cells.left.get((b, a))
        faces = filled[cell] if other is None else filled[cell] & ~filled[other]
        if faces.any():
            exposed[a, b] = faces
    after: dict[tuple[int, int], tuple[int, int]] = {}
    starts: dict[int, list[int]] = defaultdict(list)
    for a, b in exposed:
        starts[a].append(b)
    # Two edges that are almost parallel can both lead straight into a third. Only one may have it.
    followers: set[tuple[int, int]] = set()
    for a, b in exposed:
        for c in starts.get(b, ()):
            if (b, c) not in followers and cells.continues(a, b, c):
                after[a, b] = (b, c)
                followers.add((b, c))
                break
    waiting = dict.fromkeys(exposed)
    # Those without a predecessor come first. The rest only follows itself, around something tiny.
    for edge in (*(edge for edge in exposed if edge not in followers), *exposed):
        while edge in waiting:
            chain, run = list(edge), [edge]
            del waiting[edge]
            while (edge := after.get(edge)) in waiting and cells.in_line([*chain, edge[1]]):
                chain.append(edge[1])
                run.append(edge)
                del waiting[edge]
            yield chain, np.array([exposed[item] for item in run])


def _side_faces(points: list[Vec2], heights: _Heights, chain: list[int], exposed: np.ndarray):
    """Joins the exposed parts of one plane. Seen from outside, the chain runs to the right."""
    (x0, y0), (x1, y1) = points[chain[0]], points[chain[-1]]
    length = math.hypot(x1 - x0, y1 - y0)
    dx, dy = (x1 - x0) / length, (y1 - y0) / length
    along = [0.0]
    for a, b in itertools.pairwise(chain):
        along.append(along[-1] + math.dist(points[a], points[b]))
    count = heights.count

    # Numbered in one sequence, because the tracer works with single numbers.
    def number(column: int, level: int) -> int:
        return column * count + heights.key(chain[column], level)[1]

    def key(corner: int) -> Key:
        return chain[corner // count], corner % count

    def at(corner: int) -> Vec2:
        return along[corner // count], heights.at(key(corner))

    # Level i is the lower end of space i + 1.
    parts = {(int(column), int(space) - 1) for column, space in np.argwhere(exposed)}
    edges: dict[tuple[int, int], None] = {}
    for column, level in parts:
        corners = [
            number(column, level),
            number(column + 1, level),
            number(column + 1, level + 1),
            number(column, level + 1),
        ]
        neighbours = [
            (column, level - 1),
            (column + 1, level),
            (column, level + 1),
            (column - 1, level),
        ]
        for side, neighbour in enumerate(neighbours):
            start, end = corners[side], corners[(side + 1) % 4]
            if neighbour in parts or start == end:
                continue
            # Where two levels meet, the upper and the lower edge can be the same.
            if (end, start) in edges:
                del edges[end, start]
            else:
                edges[start, end] = None
    positions = dict(zip(chain, along, strict=True))
    for loops in Tracer(at).polygons(edges):
        keyed = [[key(corner) for corner in loop] for loop in loops]
        yield keyed, (dy, -dx, 0.0), lambda key: (positions[key[0]], heights.at(key))


def _assemble(
    points: list[Vec2],
    heights: _Heights,
    faces: list[FlatFace],
    grid: float,
    expected_volume: float,
) -> Solid:
    """Numbers the vertices and splits the faces into triangles.

    A point in the middle of a straight edge is dropped only if it is one in every face around it.
    Neighbouring faces therefore always share all points of their edge.
    """
    corners = _corners(faces, grid)
    numbers: dict[Key, int] = {}
    vertices: list[tuple[float, float, float]] = []

    def number(key: Key) -> int:
        if key not in numbers:
            numbers[key] = len(vertices)
            vertices.append((*points[key[0]], heights.at(key)))
        return numbers[key]

    result: list[Face] = []
    triangles: list[tuple[int, int, int]] = []
    face_of: list[int] = []
    for loops, normal, at in faces:
        kept = _with_corners(loops, corners)
        if not kept:
            continue
        result.append(Face([[number(key) for key in loop] for loop in kept], normal))
        triangles += _triangulate(kept, at, number, 4.0 * grid)
        face_of += [len(result) - 1] * (len(triangles) - len(face_of))
    return Solid(
        vertices=np.array(vertices, dtype=float),
        faces=result,
        triangles=np.array(triangles, dtype=np.int64),
        face_of=np.array(face_of, dtype=np.int64),
        expected_volume=expected_volume,
        grid=grid,
    )


def _corners(faces: list[FlatFace], grid: float) -> set[Key]:
    """The points that are needed. All others are on the straight line between two of these."""
    tolerance = 4.0 * grid
    corners: set[Key] = set()
    neighbours: dict[Key, set[Key]] = defaultdict(set)
    for loops, _, at in faces:
        for loop in loops:
            for before, here, after in zip(
                [loop[-1], *loop], loop, [*loop[1:], loop[0]], strict=False
            ):
                neighbours[here] |= {before, after}
                if here not in corners and not _is_straight(
                    at(before), at(here), at(after), tolerance
                ):
                    corners.add(here)
    # Where more than two edges meet, the faces would not fit together without the point.
    corners.update(key for key, others in neighbours.items() if len(others) > 2)
    count = -1
    while len(corners) > count:
        count = len(corners)
        for loops, _, at in faces:
            for loop in loops:
                _keep_shape(loop, at, corners, tolerance)
        # Without a point, an edge moves by up to the tolerance. In a face or next to a gap that is
        # thinner, it can end up on the other side. Such faces get all their points back.
        for index in np.flatnonzero(~_are_sound([_outline(face, corners) for face in faces])):
            corners.update(key for loop in faces[index][0] for key in loop)
    return corners


def _keep_shape(loop: Loop, at: Callable[[Key], Vec2], corners: set[Key], tolerance: float) -> None:
    """Adds corners until the loop between them is where it was.

    Asking each point about its neighbours is not enough: when they are close together, a whole turn
    can hide between them.
    """
    kept = [index for index, key in enumerate(loop) if key in corners]
    if len(kept) == len(loop):
        return
    if len(kept) < 2:
        start = kept[0] if kept else 0
        origin = at(loop[start])
        other = max(range(len(loop)), key=lambda index: math.dist(origin, at(loop[index])))
        if math.dist(origin, at(loop[other])) <= tolerance:
            return
        kept = sorted({start, other})
        corners.update(loop[index] for index in kept)
    parts = [(first, last) for first, last in itertools.pairwise([*kept, kept[0] + len(loop)])]
    while parts:
        first, last = parts.pop()
        if last - first < 2:
            continue
        keys = [loop[index % len(loop)] for index in range(first, last + 1)]
        index, distance = _farthest([at(key) for key in keys])
        if distance > tolerance:
            corners.add(keys[index])
            parts += [(first, first + index), (first + index, last)]


def _outline(face: FlatFace, corners: set[Key]) -> list[list[Vec2]]:
    loops, _, at = face
    return [[at(key) for key in loop] for loop in _with_corners(loops, corners)]


def _are_sound(faces: list[list[list[Vec2]]]) -> np.ndarray:
    """Which faces do not cross themselves and still have their area on the left of each loop."""
    shapes = [Polygon(rings[0], rings[1:]) if rings else Polygon() for rings in faces]
    return shapely.is_valid(shapes) & [
        all((_area(ring) > 0) == (index == 0) for index, ring in enumerate(rings))
        for rings in faces
    ]


def _area(ring: Sequence[Vec2]) -> float:
    """Positive if it runs counter-clockwise."""
    x0, y0 = ring[0]
    points = [(x - x0, y - y0) for x, y in ring]
    return sum(a[0] * b[1] - a[1] * b[0] for a, b in itertools.pairwise(points)) / 2.0


def _with_corners(loops: list[Loop], corners: set[Key]) -> list[Loop]:
    kept = [[key for key in loop if key in corners] for loop in loops]
    if len(kept[0]) < 3:
        # Thinner than the grid: both long sides are the same line.
        return []
    return [loop for loop in kept if len(loop) > 2]


def _triangulate(
    loops: list[Loop], at: Callable[[Key], Vec2], number: Callable[[Key], int], flat: float
) -> list[tuple[int, int, int]]:
    rings = [[at(key) for key in loop] for loop in loops]
    if len(loops) == 1 and len(loops[0]) <= 4 and _is_convex(rings[0]):
        first, *rest = [number(key) for key in loops[0]]
        return [(first, a, b) for a, b in itertools.pairwise(rest)]
    names = {
        point: number(key)
        for ring, loop in zip(rings, loops, strict=True)
        for point, key in zip(ring, loop, strict=True)
    }
    # Keeps all points of the edges, also those on straight ones, and adds none.
    pieces = shapely.constrained_delaunay_triangles(Polygon(rings[0], rings[1:]))
    where = {index: point for point, index in names.items()}
    triangles = [
        tuple(names[point] for point in piece.exterior.coords[:3])
        for piece in shapely.get_parts(pieces)
    ]
    # All have the same direction. Asking each one would not work for those that are almost a line.
    if sum(_doubled_area(where, triangle) for triangle in triangles) < 0:
        triangles = [(a, c, b) for a, b, c in triangles]
    return _without_flat(where, triangles, flat)


def _doubled_area(where: dict[int, Vec2], triangle: tuple[int, int, int]) -> float:
    (ax, ay), (bx, by), (cx, cy) = (where[corner] for corner in triangle)
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)


def _without_flat(
    where: dict[int, Vec2], triangles: list[tuple[int, int, int]], flat: float
) -> list[tuple[int, int, int]]:
    """Replaces triangles whose corners are in line, which occur where a diagonal meets a corner.

    Such a triangle and its neighbour along the longest edge are divided the other way, if that is
    better. Between points that are very close together, a thin triangle can be the best there is.
    """

    def longest_first(triangle: tuple[int, int, int]) -> tuple[tuple[int, int, int], float]:
        turned = [(*triangle[i:], *triangle[:i]) for i in range(3)]
        best = max(turned, key=lambda item: math.dist(where[item[0]], where[item[1]]))
        return best, _doubled_area(where, best) / math.dist(where[best[0]], where[best[1]])

    heights = {triangle: longest_first(triangle)[1] for triangle in triangles}
    if min(heights.values(), default=flat) >= flat:
        return triangles
    owner = {}
    for triangle in triangles:
        for i in range(3):
            owner[triangle[i], triangle[(i + 1) % 3]] = triangle
    changed = True
    # Each change makes the worst triangle of a pair better, so this comes to an end.
    while changed:
        changed = False
        for triangle in [triangle for triangle, height in heights.items() if height < flat]:
            if triangle not in heights:
                continue
            a, b, c = longest_first(triangle)[0]
            neighbour = owner.get((b, a))
            if neighbour is None:
                continue
            (d,) = set(neighbour) - {a, b}
            fresh = {new: longest_first(new)[1] for new in ((a, d, c), (d, b, c))}
            if min(fresh.values()) <= min(heights[triangle], heights[neighbour]):
                continue
            del heights[triangle], heights[neighbour], owner[a, b], owner[b, a]
            heights.update(fresh)
            for new in fresh:
                for i in range(3):
                    owner[new[i], new[(i + 1) % 3]] = new
            changed = True
    return list(heights)


def _is_convex(ring: list[Vec2]) -> bool:
    count = len(ring)
    for index in range(count):
        a, b, c = ring[index], ring[(index + 1) % count], ring[(index + 2) % count]
        turn = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
        # Clearly convex only, so that no triangle is almost a line.
        if turn <= 1e-9 * (math.dist(a, b) * math.dist(b, c)):
            return False
    return True


def _enclosed_volume(vertices: np.ndarray, triangles: np.ndarray) -> float:
    if not len(triangles):
        return 0.0
    # Relative to one corner, so that large coordinates do not cost precision.
    a, b, c = (vertices[triangles[:, i]] - vertices[0] for i in range(3))
    return float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6.0)
