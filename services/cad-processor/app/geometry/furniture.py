"""Furniture and sanitary fixtures: what is wrong with them, and simple forms of them.

A plan shows the outline of a piece, and the height comes from the user. What lies in between, such
as how high the seat of a chair is, is in neither. So the forms below are symbols: they divide the
outline and the height in fixed shares, which make a piece easy to recognise. They never go beyond
the outline or the height.
"""

import itertools
import math
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass

import shapely
from shapely import MultiPolygon, Polygon, STRtree

from app.geometry.axis import Vec
from app.geometry.overlay import GRID_MM, difference, union
from app.geometry.roof import roof_base
from app.geometry.shapes import polygon_parts, shape_polygon
from app.geometry.solid import Layer
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT

#: What is thinner is a rounding error.
JOIN_MM = 1.0
#: Pieces that reach into a wall by less than this were meant to stand against it.
TRIM_MM = 50.0

NAMES: dict[m.FurnitureKind, str] = {
    "bed": "Bed",
    "sofa": "Sofa",
    "chair": "Chair",
    "table": "Table",
    "cabinet": "Cabinet",
    "counter": "Counter",
    "appliance": "Appliance",
    "toilet": "Toilet",
    "basin": "Basin",
    "bathtub": "Bathtub",
    "shower": "Shower",
    "other": "Furniture",
}


def height_of(model: m.BuildingModel, piece: m.Furniture) -> float | None:
    return piece.height or getattr(model.heights.furniture, piece.kind)


def is_too_high(model: m.BuildingModel, piece: m.Furniture) -> bool:
    """Whether it reaches into the roof, or into the floor above."""
    height, limit = height_of(model, piece), roof_base(model)
    join = JOIN_MM / MM_PER_UNIT[model.unit]
    return height is not None and bool(limit) and height > limit + join


# --- Checks ---


def furniture_issues(model: m.BuildingModel, origin: Vec, solid) -> list[m.ModelIssue]:
    """`solid` is where walls and columns are, relative to `origin`."""
    if not model.furniture:
        return []
    mm = 1.0 / MM_PER_UNIT[model.unit]
    issues = []

    def add(code: m.IssueCode, message: str, piece: m.Furniture, outline: Polygon) -> None:
        x, y = outline.centroid.coords[0]
        issues.append(
            m.ModelIssue(
                code=code,
                severity="warning",
                message=message,
                element_ids=[piece.id],
                location=(x + origin[0], y + origin[1]),
            )
        )

    outlines = [shape_polygon(piece.shape, origin) for piece in model.furniture]
    shapely.prepare(solid)
    cores = shapely.buffer(outlines, -TRIM_MM * mm, join_style="mitre")
    deep = shapely.intersects(solid, cores)
    for piece, outline, in_wall in zip(model.furniture, outlines, deep.tolist(), strict=True):
        name = f"This {_plain(piece.kind)}"
        if in_wall:
            add("furniture_in_wall", f"{name} reaches into a wall or column.", piece, outline)
        if is_too_high(model, piece):
            text = f"{name} is higher than the walls. It is left out of the 3D model."
            add("furniture_height", text, piece, outline)
    return issues


def _plain(kind: m.FurnitureKind) -> str:
    return "piece of furniture" if kind == "other" else NAMES[kind].lower()


# --- Forms ---


@dataclass(frozen=True)
class _Frame:
    """An outline seen from its front. Depth is counted from the back, both sides from 0 to 1."""

    outline: Polygon
    corner: Vec
    ahead: Vec
    depth: float
    aside: Vec
    width: float

    @classmethod
    def of(cls, outline: Polygon, front: float) -> "_Frame":
        angle = math.radians(front)
        ahead = (math.cos(angle), math.sin(angle))
        aside = (-ahead[1], ahead[0])
        points = outline.exterior.coords
        depths = [x * ahead[0] + y * ahead[1] for x, y in points]
        widths = [x * aside[0] + y * aside[1] for x, y in points]
        back, left = min(depths), min(widths)
        corner = (back * ahead[0] + left * aside[0], back * ahead[1] + left * aside[1])
        return cls(outline, corner, ahead, max(depths) - back, aside, max(widths) - left)

    def at(self, depth: float, width: float) -> Vec:
        d, w = depth * self.depth, width * self.width
        return (
            self.corner[0] + d * self.ahead[0] + w * self.aside[0],
            self.corner[1] + d * self.ahead[1] + w * self.aside[1],
        )

    def box(self, depths: tuple[float, float], widths: tuple[float, float]) -> Polygon:
        (near, far), (left, right) = depths, widths
        return Polygon(
            [self.at(near, left), self.at(far, left), self.at(far, right), self.at(near, right)]
        )

    def part(self, depths: tuple[float, float], widths=(-0.01, 1.01)) -> Polygon | MultiPolygon:
        return shapely.intersection(self.outline, self.box(depths, widths))

    def legs(self, size: float) -> MultiPolygon | None:
        """Four posts in the corners, or None if the outline has other corners."""
        d, w = size / self.depth, size / self.width
        posts = [
            self.box(depths, widths)
            for depths in ((0.0, d), (1.0 - d, 1.0))
            for widths in ((0.0, w), (1.0 - w, 1.0))
        ]
        if d > 0.3 or w > 0.3:
            return None
        inside = [shapely.intersection(self.outline, post) for post in posts]
        if any(part.area < 0.98 * post.area for part, post in zip(inside, posts, strict=True)):
            return None
        return MultiPolygon([part for post in inside for part in polygon_parts(post)])


_BEFORE, _BEYOND = -0.01, 1.01


def _layers(piece: m.Furniture, outline: Polygon, height: float) -> list[Layer]:
    """From the floor up. Without a known front, everything that has one is a plain block."""
    if piece.kind == "table":
        return _table(outline, height)
    if piece.kind in ("basin", "bathtub"):
        return _hollow(outline, height, 0.82 if piece.kind == "basin" else 0.25)
    plain = [Layer(0.0, height, outline)]
    if piece.front is None:
        return plain
    frame = _Frame.of(outline, piece.front)
    match piece.kind:
        case "chair":
            back = frame.part((_BEFORE, 0.12))
            seat = Layer(0.44 * height, 0.5 * height, outline)
            legs = frame.legs(0.1 * min(frame.depth, frame.width))
            return [
                Layer(0.0, seat.bottom, legs or outline),
                seat,
                Layer(seat.top, height, back),
            ]
        case "sofa":
            back = frame.part((_BEFORE, 0.25))
            arms = [frame.part((_BEFORE, _BEYOND), side) for side in ((-0.01, 0.1), (0.9, 1.01))]
            return [
                Layer(0.0, 0.5 * height, outline),
                Layer(0.5 * height, 0.72 * height, shapely.union_all([back, *arms])),
                Layer(0.72 * height, height, back),
            ]
        case "toilet":
            return [
                Layer(0.0, 0.54 * height, outline),
                Layer(0.54 * height, height, frame.part((_BEFORE, 0.28))),
            ]
        case "bed":
            return [
                Layer(0.0, 0.8 * height, outline),
                Layer(0.8 * height, height, frame.part((0.05, 0.27), (0.06, 0.94))),
            ]
    return plain


def _table(outline: Polygon, height: float) -> list[Layer]:
    """On four legs, or on one if it has no four corners."""
    top = Layer(0.94 * height, height, outline)
    corners = list(shapely.minimum_rotated_rectangle(outline).exterior.coords)
    angle = math.degrees(math.atan2(corners[1][1] - corners[0][1], corners[1][0] - corners[0][0]))
    frame = _Frame.of(outline, angle)
    stand = frame.legs(0.08 * min(frame.depth, frame.width))
    if stand is None:
        middle = outline.centroid
        stand = shapely.affinity.scale(outline, 0.2, 0.2, origin=middle)
        if not outline.contains(stand):
            return [Layer(0.0, height, outline)]
    return [Layer(0.0, top.bottom, stand), top]


def _hollow(outline: Polygon, height: float, share: float) -> list[Layer]:
    """Open at the top, down to a share of its height."""
    size = math.sqrt(outline.area)
    inside = polygon_parts(outline.buffer(-0.1 * size, join_style="mitre"))
    if len(inside) != 1:
        return [Layer(0.0, height, outline)]
    rim = Polygon(outline.exterior, [inside[0].exterior.coords])
    return [Layer(0.0, share * height, outline), Layer(share * height, height, rim)]


def furniture_layers(
    model: m.BuildingModel, pieces: Iterable[m.Furniture], origin: Vec, taken
) -> list[list[Layer]]:
    """The layers of each piece, which must have a height.

    Nothing is built in the place that is `taken` by walls, columns and stairs. Where two pieces
    would be in the same place, it belongs to the smaller one, like a sink in a counter.
    """
    pieces = list(pieces)
    if not pieces:
        return []
    mm = 1.0 / MM_PER_UNIT[model.unit]
    grid, join = GRID_MM * mm, JOIN_MM * mm
    outlines = [shape_polygon(piece.shape, origin) for piece in pieces]
    result: list[list[Layer]] = []
    shapely.prepare(taken)
    for piece, outline in zip(pieces, outlines, strict=True):
        height = height_of(model, piece)
        assert height is not None
        layers = _layers(piece, outline, height)
        if taken.intersects(outline):
            free = difference(outline, taken, grid)
            # What is left on the other side of a wall is no piece of furniture.
            kept = MultiPolygon(
                [part for part in polygon_parts(free) if part.area > 0.1 * outline.area]
            )
            layers = [
                Layer(layer.bottom, layer.top, _clean(shapely.intersection(layer.area, kept), join))
                for layer in layers
            ]
        result.append(layers)

    tree = STRtree(outlines)
    smaller: dict[int, list[int]] = defaultdict(list)
    for first, second in zip(*tree.query(outlines, predicate="intersects").tolist(), strict=True):
        if (outlines[first].area, first) < (outlines[second].area, second):
            smaller[second].append(first)
    for index in sorted(smaller, key=lambda item: (outlines[item].area, item)):
        result[index] = _without(
            result[index], [layer for other in smaller[index] for layer in result[other]], mm
        )
    return result


def _without(layers: list[Layer], others: list[Layer], mm: float) -> list[Layer]:
    grid, join = GRID_MM * mm, JOIN_MM * mm
    result = []
    for layer in layers:
        near = [
            other
            for other in others
            if other.top > layer.bottom + grid
            and other.bottom < layer.top - grid
            and other.area.intersects(layer.area)
        ]
        ends = {edge for other in near for edge in (other.bottom, other.top)}
        inside = sorted(edge for edge in ends if layer.bottom + join < edge < layer.top - join)
        for bottom, top in itertools.pairwise([layer.bottom, *inside, layer.top]):
            # A counter does not fill the bowl of the sink in it.
            beside = [_filled(o.area) for o in near if o.top > bottom and o.bottom < top]
            area = layer.area
            if beside:
                area = _clean(difference(area, union(beside, grid), grid), join)
            result.append(Layer(bottom, top, area))
    return result


def _filled(area: Polygon | MultiPolygon) -> MultiPolygon:
    return MultiPolygon([Polygon(part.exterior) for part in polygon_parts(area)])


def _clean(area, thinnest: float) -> MultiPolygon:
    """Without slivers. They come from lines that almost meet."""
    parts = polygon_parts(area)
    if not parts:
        return MultiPolygon()
    cores = shapely.buffer(parts, -thinnest / 2.0, join_style="mitre")
    return MultiPolygon(
        [part for part, core in zip(parts, cores, strict=True) if not core.is_empty]
    )
