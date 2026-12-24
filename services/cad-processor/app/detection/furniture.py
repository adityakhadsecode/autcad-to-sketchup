"""Finds furniture and sanitary fixtures: outline, kind, and which way a piece faces.

What a piece is comes from the name of its block or layer, never from its size. The rest is
measured. A plan does not show heights, so nothing here says anything about them.
"""

import math
import re
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

import numpy as np
import shapely
from shapely import MultiPolygon, Polygon, STRtree

from app.detection.layer_names import furniture_words, without_accents
from app.detection.linework import ArcShape, Curve, Linework, Ring, Segment, Vec
from app.detection.settings import DetectionSettings
from app.geometry.curves import arc_point
from app.geometry.shapes import polygon_parts
from app.schemas import model as m

ROLES = ("furniture", "fixture")
#: Kinds that have a back.
FACING: frozenset[m.FurnitureKind] = frozenset({"bed", "sofa", "chair", "toilet"})
#: Doors of these are often drawn open.
_WITH_DOORS = frozenset({"cabinet", "counter", "appliance"})
#: What follows in a name is something that belongs to the piece: "BED WITH LAMPS", "mesa de noche".
_CONNECTING = re.compile(
    r"\b(with|w|mit|con|avec|com|and|und|de|di|da|do|du|del|della|des|pour|para|per|fur|for)\b"
)
#: More than one chair, or one that is added to a table. A desk chair is a chair.
_CHAIRS = re.compile(
    r"chairs|stools|sillas|chaises|stuhle|stuehle|sedie|cadeiras|[+&]|\bset\b"
    r"|\b(with|w|mit|con|avec|com|and|und) (\d+ ?)?(chair|stool|silla|chaise|stuhl|sedia|cadeira)"
    r"|\d ?(chair|stool|silla|chaise|stuhl|sedia|cadeira|seat)"
)
#: Drawings are often off by a little.
_NEAR = 3.0
#: Parts of one piece, such as those of a toilet, are often drawn with a gap between them.
_GAP = 50.0


@dataclass
class FoundFurniture:
    kind: m.FurnitureKind
    outline: Polygon
    circle: tuple[Vec, float] | None
    #: Direction from the back to the front in degrees.
    front: float | None
    entity_ids: list[str]
    confidence: float
    evidence: list[str]


@dataclass
class _Drawn:
    """The lines of one piece, or all that belong to no block."""

    segments: list[Segment] = field(default_factory=list)
    arcs: list[ArcShape] = field(default_factory=list)
    rings: list[Ring] = field(default_factory=list)
    curves: list[Curve] = field(default_factory=list)

    def lines(self) -> list[np.ndarray]:
        lines = [np.array([segment.start, segment.end]) for segment in self.segments]
        lines += [_flattened(arc) for arc in self.arcs]
        lines += [np.array(curve.points) for curve in self.curves]
        # The sides of other rings are among the segments, except for hatches.
        lines += [_loop(ring) for ring in self.rings if ring.circle or ring.filled]
        return lines


def _flattened(arc: ArcShape) -> np.ndarray:
    # The same steps as in `flatten_polyline`, so that arcs fit the rings that they are part of.
    steps = max(2, math.ceil(arc.sweep / 10.0))
    angles = [arc.start + arc.sweep * step / steps for step in range(steps + 1)]
    return np.array([arc_point(arc.center, arc.radius, angle) for angle in angles])


def _loop(ring: Ring) -> np.ndarray:
    return np.array([*ring.points, ring.points[0]])


def find_furniture(
    linework: Linework, settings: DetectionSettings, solid: Polygon | MultiPolygon | None = None
) -> tuple[list[FoundFurniture], list[str]]:
    """The pieces, and the names of blocks and layers with too many lines to tell pieces apart.

    `solid` is where walls and columns are, in the coordinates of the linework.
    """
    blocks: dict[str, _Drawn] = defaultdict(_Drawn)
    loose = _Drawn()
    owners = _Owners(linework)
    for name in ("segments", "arcs", "rings", "curves"):
        for shape in getattr(linework, name):
            if shape.item.role not in ROLES:
                continue
            owner = owners.of(shape.item.block)
            if owner != "nothing":
                getattr(blocks[owner] if owner else loose, name).append(shape)
    crowded = _crowded([loose, *blocks.values()], settings.max_furniture_contacts)
    names = [linework.nesting[block][0] for block in blocks if id(blocks[block]) in crowded]
    if id(loose) in crowded:
        names += sorted({shape.item.layer for shape in (*loose.segments, *loose.rings)})
        loose = _Drawn()
    found = []
    for block, drawn in blocks.items():
        if id(drawn) not in crowded:
            name = linework.nesting[block][0]
            found += _in_block(drawn, block, *owners.kind(block), name, settings)
    found += _loose(loose, settings)
    if solid is not None and not solid.is_empty:
        found += _built_in(loose, solid, [piece.outline for piece in found], settings)
    return _without_details(found), list(dict.fromkeys(names))


def _crowded(groups: Sequence[_Drawn], limit: int) -> set[int]:
    """Groups, by `id`, to leave out so that all others together stay within the limit.

    Where thousands of lines cross each other, there are too many areas between them to look at.
    A plan must not fail because of its furniture.
    """
    result = set()
    for count, index in sorted((_contacts(group, limit), i) for i, group in enumerate(groups)):
        limit -= count
        if limit < 0:
            result.add(id(groups[index]))
    return result


def _contacts(drawn: _Drawn, limit: int) -> int:
    """How many pairs of lines or closed shapes touch or hold each other.

    Those that cross count more. Lines of real furniture mostly meet at their ends, while the
    areas between lines that cross grow together to large ones. Counts no further than the limit.
    """
    shapes = [shapely.linestrings(line) for line in drawn.lines()]
    shapes += [polygon for ring in drawn.rings for polygon in _valid(ring.points)]
    tree = STRtree(shapes)
    count = 0
    for start in range(0, len(shapes), 64):
        some = shapes[start : start + 64]
        count += tree.query(some, predicate="intersects").shape[1]
        count += 5 * tree.query(some, predicate="crosses").shape[1]
        if count > 2 * limit:
            break
    return count // 2


# --- Names ---


def kind_in(name: str) -> tuple[m.FurnitureKind | None, bool]:
    """What a name says, None for nothing at all, and whether it is a table with its chairs."""
    words = furniture_words(name)
    if not words:
        return None, False
    plain = re.sub(r"[^a-z0-9+&]+", " ", without_accents(name).lower())
    if "table" in words and "chair" in words and _CHAIRS.search(plain):
        return "table", True
    parts = _CONNECTING.split(plain, maxsplit=1)
    # The main word comes last, as in "bedside table", unless the rest is only added.
    words = furniture_words(parts[0]) or words
    return words[-1], False


class _Owners:
    """Which block an entity belongs to when there are blocks in blocks."""

    def __init__(self, linework: Linework) -> None:
        self._nesting = linework.nesting
        self._known: dict[str | None, str | None] = {None: None}

    def of(self, block: str | None) -> str | None:
        """A block that is one piece, `nothing` for what is not worth building, None for no block.

        The innermost one whose name says what it is. Without such a name, the outermost.
        """
        if block in self._known:
            return self._known[block]
        chain = []
        current = block
        while current is not None:
            chain.append(current)
            current = self._nesting[current][2]
        kinds = [kind_in(self._nesting[item][0])[0] for item in chain]
        # A pillow belongs to its bed, but a carpet by itself is left out.
        owner = next((item for item, kind in zip(chain, kinds, strict=True) if _real(kind)), None)
        if owner is None:
            owner = "nothing" if "nothing" in kinds else chain[-1]
        self._known[block] = owner
        return owner

    def kind(self, block: str) -> tuple[m.FurnitureKind, bool, str]:
        """Kind, whether it is a table with chairs, and what says so."""
        name, layer, _ = self._nesting[block]
        kind, has_chairs = kind_in(name)
        if _real(kind):
            return kind, has_chairs, f"Block “{name}”"
        kind, _ = kind_in(layer)
        if _real(kind):
            return kind, False, f"Block “{name}” on layer “{layer}”"
        return "other", False, f"Block “{name}” on layer “{layer}”"


def _real(kind: str | None) -> bool:
    return kind is not None and kind != "nothing"


# --- Pieces that are blocks ---


def _in_block(
    drawn: _Drawn,
    block: str,
    kind: m.FurnitureKind,
    has_chairs: bool,
    evidence: str,
    name: str,
    settings: DetectionSettings,
) -> list[FoundFurniture]:
    if kind in _WITH_DOORS or kind == "other":
        drawn = _without_doors(drawn)
    shape, doubt = _area(drawn)
    if shape is None:
        return []
    # A bed and a table are one shape each. What is close to them is something else.
    parts = _parts(shape, 2 * _NEAR if kind in ("table", "bed") else _GAP)
    main = max(parts, key=lambda part: part.area)
    others = [part for part in parts if part is not main]
    if kind in ("table", "bed", "other"):
        main, *beside = _apart(kind, drawn, main)
        others += [
            piece for part in beside for piece in polygon_parts(shapely.intersection(part, shape))
        ]
    certain = 0.95 if kind != "other" else 0.75
    notes = [evidence] + ([doubt] if doubt else [])
    result = []
    for part in (main, *others):
        which, confidence, says = kind, certain, notes
        if part is not main and part.area < 0.5 * main.area:
            which = "chair" if kind == "table" else "other"
            if not (has_chairs and which == "chair"):
                confidence = 0.6
                says = [*notes, "Drawn next to the main part of the block"]
        if doubt:
            confidence -= 0.25
        piece = _piece(which, part, drawn, [block], confidence, says, settings)
        if piece:
            result.append(piece)
    return result


def _piece(
    kind: m.FurnitureKind,
    outline: Polygon,
    drawn: _Drawn,
    entity_ids: list[str],
    confidence: float,
    evidence: list[str],
    settings: DetectionSettings,
) -> FoundFurniture | None:
    outline = Polygon(outline.exterior)
    short, long = sides(outline)
    if short < settings.min_furniture or long < 2.0 * settings.min_furniture:
        return None
    circle = next(
        (
            ring.circle
            for ring in drawn.rings
            if ring.circle and _is_same(Polygon(ring.points), outline)
        ),
        None,
    )
    front = _front(kind, outline, drawn) if kind in FACING and not circle else None
    return FoundFurniture(kind, outline, circle, front, entity_ids, confidence, list(evidence))


def sides(polygon: Polygon) -> tuple[float, float]:
    corners = list(shapely.minimum_rotated_rectangle(polygon).exterior.coords)
    if len(corners) < 4:
        return 0.0, 0.0
    a, b = math.dist(corners[0], corners[1]), math.dist(corners[1], corners[2])
    return min(a, b), max(a, b)


def _is_same(first: Polygon, second: Polygon) -> bool:
    return first.symmetric_difference(second).area < 0.02 * second.area


def _without_doors(drawn: _Drawn) -> _Drawn:
    """Leaves out quarter circles with a line from their centre to an end, and that line."""
    closed = {ring.item.id for ring in drawn.rings}
    for arc in drawn.arcs:
        if not _is_swing(arc) or arc.item.id in closed:
            continue
        choices = []
        for leaf in (*drawn.segments, *drawn.rings):
            if not _is_leaf(leaf, arc):
                continue
            rest = _Drawn(
                [item for item in drawn.segments if item.item.id != leaf.item.id]
                if isinstance(leaf, Ring)
                else [item for item in drawn.segments if item is not leaf],
                [item for item in drawn.arcs if item is not arc],
                [item for item in drawn.rings if item is not leaf],
                drawn.curves,
            )
            shape, doubt = _area(rest)
            if shape is not None and not doubt:
                choices.append((shape.area, len(choices), rest))
        # The front of the piece also goes from the hinge to an end of the arc. Without that line,
        # nothing would be left of it.
        if choices:
            drawn = max(choices)[2]
    return drawn


def _is_swing(arc: ArcShape) -> bool:
    return 60.0 <= arc.sweep <= 120.0 and arc.radius >= 200.0


def _is_leaf(shape: Segment | Ring, arc: ArcShape) -> bool:
    if isinstance(shape, Segment):
        ends = [arc_point(arc.center, arc.radius, arc.start + turn) for turn in (0.0, arc.sweep)]
        pairs = ((shape.start, shape.end), (shape.end, shape.start))
        return any(
            math.dist(near, arc.center) < 40.0 and min(math.dist(far, end) for end in ends) < 40.0
            for near, far in pairs
        )
    if shape.circle or len(shape.points) != 4:
        return False
    outline = Polygon(shape.points)
    thin, long = sides(outline)
    return (
        thin < 60.0
        and abs(long - arc.radius) < 60.0
        and outline.distance(shapely.Point(arc.center)) < 40.0
    )


# --- Outlines ---


def _valid(points: Sequence[Vec]) -> list[Polygon]:
    polygon = Polygon(points)
    return [polygon] if polygon.is_valid and polygon.area > 1.0 else []


def _faces(lines: list[np.ndarray], rings: Iterable[Ring]) -> Polygon | MultiPolygon:
    """The area that lines enclose, without holes."""
    nodes = shapely.union_all([shapely.linestrings(line) for line in lines], grid_size=0.1)
    faces = list(shapely.get_parts(shapely.polygonize([nodes])))
    faces += [polygon for ring in rings for polygon in _valid(ring.points)]
    return _filled(shapely.union_all(faces, grid_size=0.1))


def _filled(shape) -> Polygon | MultiPolygon:
    return shapely.union_all([Polygon(part.exterior) for part in polygon_parts(shape)])


def _area(drawn: _Drawn) -> tuple[Polygon | MultiPolygon | None, str | None]:
    """The area of a piece, and what is uncertain about it."""
    lines = drawn.lines()
    if not lines:
        return None, None
    shape = _faces(lines, drawn.rings)
    if _outside(lines, shape) <= 0.35:
        return shape, None
    shape = _faces([_longer(line) for line in lines], drawn.rings)
    if _outside(lines, shape) <= 0.35:
        return shape, None
    hull = shapely.convex_hull(shapely.multipoints(np.concatenate(lines)))
    if hull.geom_type != "Polygon":
        return None, None
    return hull, "Its lines do not enclose an area, so this is the space that they take up"


def _longer(line: np.ndarray, by: float = 8.0) -> np.ndarray:
    """A straight line that reaches the corner that it was meant to end in.

    What goes on beyond a corner encloses nothing, so this does no harm to lines that are exact.
    """
    if len(line) != 2:
        return line
    offset = line[1] - line[0]
    length = float(np.hypot(*offset))
    if length < 5.0 * by:
        return line
    ahead = offset / length * by
    return np.array([line[0] - ahead, line[1] + ahead])


def _outside(lines: list[np.ndarray], shape) -> float:
    """Share of the lines that are not in or around an area."""
    drawn = shapely.multilinestrings([shapely.linestrings(line) for line in lines])
    total = drawn.length
    if shape.is_empty or not total:
        return 1.0
    return shapely.difference(drawn, shape.buffer(_NEAR)).length / total


def _parts(shape: Polygon | MultiPolygon, gap: float = _GAP) -> list[Polygon]:
    """Separate pieces, where narrow gaps are closed."""
    parts = polygon_parts(shape)
    if len(parts) == 1:
        return parts
    near = shape.buffer(gap / 2, join_style="mitre").buffer(-gap / 2)
    result = []
    for joined in polygon_parts(_filled(near)):
        inside = [part for part in parts if joined.intersects(part)]
        result.append(inside[0] if len(inside) == 1 else joined)
    return result


def _apart(kind: str, drawn: _Drawn, whole: Polygon) -> list[Polygon]:
    """A table and its chairs, or a bed and its nightstands, where they are drawn side by side.

    The largest piece comes first. `whole` alone, if there is only one.
    """
    ways = [_largest_ring, _widest_part]
    for find in reversed(ways) if kind == "bed" else ways:
        main = find(drawn, whole)
        if main is None or not 0.5 * whole.area < main.area < 0.97 * whole.area:
            continue
        rest = polygon_parts(shapely.difference(whole, main.buffer(_NEAR, join_style="mitre")))
        beside = [part for part in rest if part.area > 0.03 * main.area]
        # Without a name, one more part can also be the tank of a toilet or the back of a chair.
        if len(beside) > (1 if kind == "other" else 0):
            return [main, *beside]
    return [whole]


def _largest_ring(drawn: _Drawn, whole: Polygon) -> Polygon | None:
    rings = [polygon for ring in drawn.rings for polygon in _valid(ring.points)]
    largest = max(rings, key=lambda ring: ring.area, default=None)
    if largest is None or largest.intersection(whole).area < 0.9 * largest.area:
        return None
    return largest


def _widest_part(drawn: _Drawn, whole: Polygon, narrow: float = 500.0) -> Polygon | None:
    """What is left without everything that is narrower than a bed or a table."""
    core = whole.buffer(-narrow / 2, join_style="mitre")
    parts = polygon_parts(core.buffer(narrow / 2, join_style="mitre").intersection(whole))
    return parts[0] if len(parts) == 1 else None


# --- Pieces that are not blocks ---


def _loose(drawn: _Drawn, settings: DetectionSettings) -> list[FoundFurniture]:
    """Closed shapes, or lines that enclose an area. Shapes in shapes are their details."""
    shapes: list[tuple[Polygon, list[str], str]] = []
    in_rings = set()
    for ring in drawn.rings:
        for polygon in _valid(ring.points):
            shapes.append((polygon, [ring.item.id], ring.item.layer))
            in_rings.add(ring.item.id)
    if any(item.item.id not in in_rings for item in (*drawn.segments, *drawn.arcs, *drawn.curves)):
        shapes += _between_lines(drawn, in_rings, [polygon for polygon, _, _ in shapes])
    shapes = [shape for shape in shapes if sides(shape[0])[0] < settings.max_furniture]
    shapes = _merged(_outermost(shapes), settings)
    result = []
    for polygon, ids, layer in shapes:
        kind, _ = kind_in(layer)
        if kind == "nothing":
            continue
        near = polygon.buffer(_NEAR)
        inside = _Drawn(
            [s for s in drawn.segments if near.covers(shapely.linestrings([s.start, s.end]))]
            if kind in FACING
            else [],
            [],
            [ring for ring in drawn.rings if ring.item.id in ids],
        )
        evidence = [f"Closed shape on layer “{layer}”"]
        confidence = 0.85 if kind else 0.75
        piece = _piece(kind or "other", polygon, inside, ids, confidence, evidence, settings)
        if piece:
            result.append(piece)
    return result


_Shape = tuple[Polygon, list[str], str]


def _between_lines(drawn: _Drawn, in_rings: set[str], rings: list[Polygon]) -> list[_Shape]:
    """Areas that single lines enclose, also together with the sides of closed shapes."""
    lines = drawn.lines()
    longer = [_longer(line) for line in lines]
    nodes = shapely.union_all([shapely.linestrings(line) for line in longer], grid_size=0.1)
    faces = np.array(shapely.get_parts(shapely.polygonize([nodes])), dtype=object)
    if rings and len(faces):
        covered = STRtree(rings).query(shapely.point_on_surface(faces), predicate="intersects")[0]
        faces = np.delete(faces, np.unique(covered))
    items: list[Segment | ArcShape | Curve] = [*drawn.segments, *drawn.arcs, *drawn.curves]
    paths = [shapely.linestrings(line) for line in lines[: len(items)]]
    tree = STRtree(paths)
    result: list[_Shape] = []
    for part in polygon_parts(_filled(shapely.union_all(faces, grid_size=0.1))):
        around = part.buffer(_NEAR)
        own = [
            items[index]
            for index in sorted(tree.query(around, predicate="intersects").tolist())
            if items[index].item.id not in in_rings
            and paths[index].intersection(around).length > 0.5 * paths[index].length
        ]
        segments = [item for item in own if isinstance(item, Segment)]
        arcs = [item for item in own if isinstance(item, ArcShape)]
        # The space in front of a closed shape that its door needs.
        is_doors = len(own) == 2 * len(arcs) == 2 * len(segments) and all(
            _is_swing(arc) and any(_is_leaf(item, arc) for item in segments) for arc in arcs
        )
        if is_doors:
            continue
        shut = _without_doors(
            _Drawn(
                segments,
                arcs,
                [],
                [item for item in own if isinstance(item, Curve)],
            )
        )
        has_door = len(shut.arcs) < len(arcs)
        parts = polygon_parts(_area(shut)[0]) if has_door else _apart("other", shut, part)
        ids = list(dict.fromkeys(item.item.id for item in own))
        result += [(polygon, ids, own[0].item.layer) for polygon in parts]
    return result


def _built_in(
    drawn: _Drawn,
    solid: Polygon | MultiPolygon,
    found: list[Polygon],
    settings: DetectionSettings,
) -> list[FoundFurniture]:
    """Lines that enclose an area only together with walls, such as the front of a counter."""
    items: list[Segment | ArcShape | Curve] = [*drawn.segments, *drawn.arcs, *drawn.curves]
    lines = drawn.lines()[: len(items)]
    if not items:
        return []
    paths = np.array([shapely.linestrings(line) for line in lines], dtype=object)
    free = np.ones(len(items), dtype=bool)
    if found:
        known = STRtree(shapely.buffer(found, _NEAR))
        free[known.query(paths, predicate="within")[0]] = False
    if not free.any():
        return []
    tree = STRtree(paths[free])
    owners = np.flatnonzero(free)
    reaching = [_longer(lines[index], 25.0) for index in owners]
    # The faces of walls cut the lines, so that these end where the wall begins.
    edges = [*map(shapely.linestrings, reaching), shapely.boundary(solid)]
    nodes = shapely.union_all(edges, grid_size=0.1)
    faces = np.array(shapely.get_parts(shapely.polygonize([nodes])), dtype=object)
    shapely.prepare(solid)
    near_walls = solid.buffer(_NEAR)
    shapely.prepare(near_walls)
    faces = faces[~shapely.intersects(solid, shapely.point_on_surface(faces))]
    # A room is wide. What is left of it next to a counter is no piece of furniture.
    cores = shapely.buffer(faces, -settings.max_built_in / 2.0, join_style="mitre")
    faces = faces[shapely.is_empty(cores)]
    result = []
    for area in polygon_parts(_filled(shapely.union_all(faces, grid_size=0.1))):
        outline = area.exterior
        if outline.length > 2.0 * settings.max_built_in_length:
            continue
        if not near_walls.intersects(outline):
            continue
        if shapely.intersection(outline, near_walls).length < 0.2 * outline.length:
            continue
        near = sorted(tree.query(area.buffer(_NEAR), predicate="intersects").tolist())
        if not near:
            continue
        front = shapely.union_all(paths[owners[near]])
        if shapely.intersection(outline, front.buffer(_NEAR)).length < 0.2 * outline.length:
            continue
        ids = list(dict.fromkeys(items[owners[index]].item.id for index in near))
        layer = items[owners[near[0]]].item.layer
        kind, _ = kind_in(layer)
        if kind == "nothing":
            continue
        evidence = [f"Lines on layer “{layer}” that end at walls"]
        confidence = 0.8 if kind else 0.7
        piece = _piece(kind or "other", area, _Drawn(), ids, confidence, evidence, settings)
        if piece:
            result.append(piece)
    return result


def _inside(polygons: Sequence[Polygon]) -> list[list[int]]:
    """For every shape, the larger ones that hold at least nine tenths of it."""
    holders: list[list[int]] = [[] for _ in polygons]
    if not polygons:
        return holders
    tree = STRtree(polygons)
    for first, second in zip(*tree.query(polygons, predicate="intersects").tolist(), strict=True):
        small, large = polygons[first], polygons[second]
        # Of two equal ones, the first is the larger.
        if (large.area, -second) <= (small.area, -first):
            continue
        if small.intersection(large).area >= 0.9 * small.area:
            holders[first].append(second)
    return holders


def _outermost(shapes: list[_Shape]) -> list[_Shape]:
    holders = _inside([polygon for polygon, _, _ in shapes])
    held: dict[int, list[int]] = defaultdict(list)
    for index, around in enumerate(holders):
        for other in around:
            held[other].append(index)
    # A carpet or a line around a whole group, larger than any bed.
    areas = {
        index
        for index, inside in held.items()
        if shapes[index][0].area > _GROUP and any(shapes[i][0].area > 0.3e6 for i in inside)
    }
    return [
        shape
        for index, shape in enumerate(shapes)
        if index not in areas and all(other in areas for other in holders[index])
    ]


#: In square millimetres.
_GROUP = 5e6


def _merged(shapes: list[_Shape], settings: DetectionSettings) -> list[_Shape]:
    """Joins what is drawn as several shapes side by side, such as the back and arms of a sofa."""
    if len(shapes) < 2:
        return shapes
    polygons = [polygon for polygon, _, _ in shapes]
    tree = STRtree(polygons)
    shared: dict[int, dict[int, float]] = defaultdict(dict)
    beside: dict[int, dict[int, float]] = defaultdict(dict)
    pairs = tree.query(polygons, predicate="dwithin", distance=_GAP)
    for first, second in zip(*pairs.tolist(), strict=True):
        if first >= second:
            continue
        for reach, links in ((_GAP, beside), (_NEAR, shared)):
            edge = polygons[first].buffer(reach).intersection(polygons[second]).area / reach
            if edge > 50.0:
                links[first][second] = links[second][first] = edge
    group = list(range(len(shapes)))

    def find(index: int) -> int:
        while group[index] != index:
            index = group[index]
        return index

    narrow = [sides(polygon)[0] < settings.min_loose_furniture for polygon in polygons]
    held: dict[int, list[int]] = defaultdict(list)
    for index in range(len(shapes)):
        if narrow[index] and beside[index]:
            held[max(beside[index], key=beside[index].__getitem__)].append(index)
    for host, parts in held.items():
        # Like the back of a chair. More than one are rather the chairs at a table.
        if len(parts) == 1:
            group[find(parts[0])] = find(host)
    for members in _clusters(shared, len(shapes)):
        if len(members) < 2 or not any(narrow[index] for index in members):
            continue
        joined = shapely.union_all([polygons[index] for index in members])
        short, long = sides(joined)
        if long <= settings.max_joined_furniture and joined.area >= 0.95 * short * long:
            for index in members:
                group[find(index)] = find(members[0])
    members_of: dict[int, list[int]] = defaultdict(list)
    for index in range(len(shapes)):
        members_of[find(index)].append(index)
    result = []
    for members in members_of.values():
        if len(members) == 1:
            result.append(shapes[members[0]])
            continue
        exact = shapely.union_all([polygons[index] for index in members], grid_size=0.1)
        ids = [source for index in members for source in shapes[index][1]]
        for outline in _parts(_filled(exact)):
            result.append((outline, list(dict.fromkeys(ids)), shapes[members[0]][2]))
    return result


def _clusters(links: dict[int, dict[int, float]], count: int) -> list[list[int]]:
    seen: set[int] = set()
    result = []
    for start in range(count):
        if start in seen:
            continue
        members, waiting = [], [start]
        seen.add(start)
        while waiting:
            index = waiting.pop()
            members.append(index)
            for other in links.get(index, ()):
                if other not in seen:
                    seen.add(other)
                    waiting.append(other)
        result.append(sorted(members))
    return result


def _without_details(found: list[FoundFurniture]) -> list[FoundFurniture]:
    """A sink in a counter is a piece of its own; a pillow, or the same bed again, is not."""
    holders = _inside([piece.outline for piece in found])
    held = {other for around in holders for other in around}
    dropped = {
        index
        for index in held
        if found[index].kind == "other"
        and found[index].outline.area > _GROUP
        and any(index in around and found[i].kind != "other" for i, around in enumerate(holders))
    }
    result = []
    for index, piece in enumerate(found):
        around = [other for other in holders[index] if other not in dropped]
        detail = around and (
            piece.kind == "other" or any(found[other].kind == piece.kind for other in around)
        )
        if index not in dropped and not detail:
            result.append(piece)
    return result


# --- Which way a piece faces ---


def _front(kind: m.FurnitureKind, outline: Polygon, drawn: _Drawn) -> float | None:
    """The side with the pillows, the backrest or the tank is the back.

    That side has a line along it that the opposite side does not have. Where the lines leave a
    doubt, the answer is None: a piece the wrong way round is worse than a plain one.
    """
    lines = [line for line in drawn.lines() if len(line) >= 2]
    if not lines:
        return None
    pairs = np.concatenate([np.stack([line[:-1], line[1:]], axis=1) for line in lines])
    edges = np.array(outline.exterior.coords)
    angle = _main_angle(np.concatenate([pairs, np.stack([edges[:-1], edges[1:]], axis=1)]))
    turn = np.array(
        [[math.cos(angle), -math.sin(angle)], [math.sin(angle), math.cos(angle)]]
    )  # Multiplying rows of points by this turns them back by the angle.
    corners = edges @ turn
    low, high = corners.min(axis=0), corners.max(axis=0)
    middles = pairs.mean(axis=1)
    inner = shapely.contains_properly(
        shapely.buffer(outline, -_NEAR, join_style="mitre"), shapely.points(middles)
    )
    turned = pairs[inner] @ turn - low
    size = high - low
    # Along each of the two axes: which end is the back, and how clearly.
    # The back of a sofa is never as thin as a line along its seat.
    thinnest = 100.0 if kind == "sofa" else 0.0
    votes = [_back(turned, size, axis, thinnest) for axis in (0, 1)]
    if kind == "toilet" and not any(votes):
        votes = [_square_end(outline, turn, low, high, axis) for axis in (0, 1)]
    first, second = (abs(vote) for vote in votes)
    if max(first, second) < 1.5 * min(first, second) or not max(first, second):
        return None
    axis = 0 if first > second else 1
    degrees = math.degrees(angle) + 90.0 * axis + (0.0 if votes[axis] < 0 else 180.0)
    return round(degrees, 3) % 360.0


def _main_angle(pairs: np.ndarray) -> float:
    """The direction, up to quarter turns, that most of the lines have. In radians."""
    offsets = pairs[:, 1] - pairs[:, 0]
    lengths = np.hypot(offsets[:, 0], offsets[:, 1])
    angles = np.degrees(np.arctan2(offsets[:, 1], offsets[:, 0])) % 90.0
    # Short lines are mostly parts of curves.
    weights = lengths * np.minimum(lengths / 100.0, 1.0)
    # For every line, the weight of all lines within one degree. 0° and 90° are the same.
    order = np.argsort(angles, kind="stable")
    around = np.concatenate([angles[order] - 90.0, angles[order], angles[order] + 90.0])
    total = np.concatenate([[0.0], np.cumsum(np.tile(weights[order], 3))])
    first = np.searchsorted(around, angles - 1.0, side="right")
    last = np.searchsorted(around, angles + 1.0, side="left")
    # Rounded, so that the first of several equal ones is taken.
    best = int(np.round(total[last] - total[first], 3).argmax())
    shift = (angles - angles[best] + 45.0) % 90.0 - 45.0
    near = np.abs(shift) < 1.0
    shift = shift[near]
    mean = np.average(shift, weights=weights[near]) if weights[near].any() else 0.0
    return math.radians(float(angles[best] + mean))


def _back(pairs: np.ndarray, size: np.ndarray, axis: int, thinnest: float) -> float:
    """Negative if the low end of an axis is the back, positive for the high end, 0 for neither."""
    across = 1 - axis
    along = pairs[:, 1] - pairs[:, 0]
    flat = np.abs(along[:, axis]) <= 0.14 * np.abs(along[:, across])
    rows = sorted(
        (float(line[:, axis].mean()), *sorted(map(float, line[:, across]))) for line in pairs[flat]
    )
    bands: list[tuple[float, float]] = []
    index = 0
    while index < len(rows):
        end = index
        while end + 1 < len(rows) and rows[end + 1][0] - rows[index][0] <= 15.0:
            end += 1
        members = sorted((low, high) for _, low, high in rows[index : end + 1])
        covered, reach = 0.0, -math.inf
        for low, high in members:
            covered += max(0.0, high - max(low, reach))
            reach = max(reach, high)
        if covered >= 0.45 * size[across]:
            place = sum(row[0] for row in rows[index : end + 1]) / (end + 1 - index)
            bands.append((place, covered / float(size[across])))
        index = end + 1
    length = float(size[axis])
    bands = [(place, share) for place, share in bands if thinnest < place < length - thinnest]
    # Lines all around, such as the frame of a bed, say nothing.
    single = [
        (place, share)
        for place, share in bands
        if not any(abs(place + other - length) <= 20.0 for other, _ in bands)
    ]
    low = sum(share for place, share in single if place < 0.5 * length)
    high = sum(share for place, share in single if place > 0.5 * length)
    if low >= 3.0 * high and low:
        return -low
    if high >= 3.0 * low and high:
        return high
    return 0.0


def _square_end(outline: Polygon, turn, low, high, axis: int) -> float:
    """A toilet is round in front. Like `_back`."""
    turned = Polygon(np.array(outline.exterior.coords) @ turn)
    depth = 0.12 * (high[axis] - low[axis])
    shares = []
    for start in (low[axis], high[axis] - depth):
        first, last = np.array(low, dtype=float), np.array(high, dtype=float)
        first[axis], last[axis] = start, start + depth
        strip = shapely.box(*first, *last)
        shares.append(turned.intersection(strip).area / strip.area)
    difference = shares[1] - shares[0]
    return difference if abs(difference) > 0.15 else 0.0
