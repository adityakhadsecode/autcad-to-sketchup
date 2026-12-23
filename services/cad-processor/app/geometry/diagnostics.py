"""Finds common CAD drafting problems. Reports and flags them; never changes a coordinate."""

import math
from collections import defaultdict
from collections.abc import Hashable, Iterable, Sequence

import numpy as np
import shapely

from app.geometry import curves
from app.geometry.entities import open_ends
from app.schemas import ir

MAX_REPORTED = 200

# Shifts the rounding grid so that round coordinates never sit on the edge of a cell, where noise in
# the last digit would put two equal points in different cells.
_GRID_SHIFT = 0.3718


def tolerances(
    extents: ir.Extents | None, units: ir.Units, gap_tolerance_mm: float, flattening_ratio: float
) -> ir.Tolerances:
    """Derives tolerances from the size of the drawing, or from the unit when it is certain."""
    diagonal = curves.distance(extents.min, extents.max) if extents else 0.0
    diagonal = diagonal or 1.0
    coincidence = diagonal * 1e-7
    if units.to_mm is not None and not units.needs_confirmation:
        gap = gap_tolerance_mm / units.to_mm
    else:
        gap = diagonal * 2e-4
    return ir.Tolerances(
        coincidence=coincidence,
        gap=max(gap, coincidence * 10.0),
        flattening_ratio=flattening_ratio,
    )


def _issue(
    code: ir.IssueCode,
    severity: str,
    message: str,
    ids: Iterable[str],
    locations: Iterable[ir.Point],
    count: int,
) -> ir.Issue:
    return ir.Issue(
        code=code,
        severity=severity,
        message=message,
        count=count,
        entity_ids=list(dict.fromkeys(ids))[:MAX_REPORTED],
        locations=list(locations)[:MAX_REPORTED],
    )


def plural(count: int, singular: str, plural_form: str | None = None) -> str:
    return f"{count:,} {singular if count == 1 else plural_form or singular + 's'}"


# --- Duplicates ---


class _Grid:
    def __init__(self, extents: ir.Extents | None, cell: float) -> None:
        self._origin = extents.min if extents else (0.0, 0.0)
        self._cell = cell

    def length(self, value: float) -> int:
        return math.floor(value / self._cell + _GRID_SHIFT)

    def point(self, point: ir.Point) -> tuple[int, int]:
        return self.length(point[0] - self._origin[0]), self.length(point[1] - self._origin[1])


def _path_key(
    points: Sequence[tuple[int, int]], bulges: Sequence[float] | None, closed: bool
) -> Hashable:
    """Same key for the same path, whatever its direction or, when closed, its first vertex."""
    count = len(points)
    turns = [round(value * 1e6) for value in bulges] if bulges else [0] * count
    forward = list(zip(points, turns, strict=True))
    # Reversed, segment i runs from vertex i+1 to vertex i and bends the other way.
    backward = [(points[i], -turns[i - 1]) for i in range(count - 1, -1, -1)]
    if not closed:
        forward[-1] = (forward[-1][0], 0)
        backward[-1] = (backward[-1][0], 0)
        return tuple(min(forward, backward))

    def rotated(path: list) -> list:
        start = min(range(count), key=lambda i: path[i])
        return path[start:] + path[:start]

    return tuple(min(rotated(forward), rotated(backward)))


def _geometry_key(entity: ir.Entity, grid: _Grid) -> Hashable | None:
    match entity:
        case ir.Line():
            return (
                "path",
                False,
                _path_key([grid.point(entity.start), grid.point(entity.end)], None, False),
            )
        case ir.Polyline():
            points = [grid.point(point) for point in entity.coordinates]
            return ("path", entity.closed, _path_key(points, entity.bulges, entity.closed))
        case ir.Circle():
            return ("circle", grid.point(entity.center), grid.length(entity.radius))
        case ir.Arc():
            ends = open_ends(entity)
            return (
                "arc",
                grid.point(entity.center),
                grid.length(entity.radius),
                *(grid.point(point) for point in ends or ()),
            )
        case ir.Ellipse():
            return (
                "ellipse",
                grid.point(entity.center),
                grid.length(entity.major_axis[0]),
                grid.length(entity.major_axis[1]),
                round(entity.ratio * 1e6),
                round(entity.start_param * 1e6),
                round(entity.end_param * 1e6),
            )
        case ir.Spline() | ir.Solid():
            return (entity.type, tuple(grid.point(point) for point in entity.coordinates))
        case ir.Hatch():
            return (
                "hatch",
                entity.pattern,
                tuple(tuple(grid.point(point) for point in loop) for loop in entity.loops),
            )
        case ir.Text():
            return ("text", entity.text, grid.point(entity.position), grid.length(entity.height))
        case ir.Insert():
            return (
                "insert",
                entity.block,
                grid.point(entity.position),
                round(entity.rotation * 1e6) % 360_000_000,
                round(entity.scale[0] * 1e6),
                round(entity.scale[1] * 1e6),
                tuple(sorted(entity.attributes.items())),
            )
        case _:
            return None


def flag_duplicates(
    entities: Sequence[ir.Entity], extents: ir.Extents | None, coincidence: float
) -> list[ir.Issue]:
    """Sets `duplicate_of` on every repeat of an entity on the same layer."""
    grid = _Grid(extents, coincidence)
    first_with: dict[Hashable, str] = {}
    repeats: list[ir.Entity] = []
    duplicate_parents: set[str] = set()
    for entity in entities:
        if entity.parent in duplicate_parents:
            duplicate_parents.add(entity.id)
        key = _geometry_key(entity, grid)
        if key is None:
            continue
        original = first_with.setdefault((entity.layer, key), entity.id)
        if original == entity.id:
            continue
        entity.duplicate_of = original
        if isinstance(entity, ir.Insert):
            duplicate_parents.add(entity.id)
        # The contents of a repeated block are flagged, but it counts as one problem.
        if entity.parent not in duplicate_parents:
            repeats.append(entity)
    if not repeats:
        return []
    return [
        _issue(
            "duplicate_geometry",
            "info",
            f"{plural(len(repeats), 'object')} drawn more than once in the same place. "
            "The copies are kept in the file data and ignored.",
            (entity.id for entity in repeats),
            (),
            len(repeats),
        )
    ]


# --- Overlaps ---


def _straight_segments(
    entities: Iterable[ir.Entity],
) -> Iterable[tuple[str, str, ir.Point, ir.Point]]:
    for entity in entities:
        if entity.duplicate_of or entity.parent:
            continue
        if isinstance(entity, ir.Line):
            yield entity.id, entity.layer, entity.start, entity.end
        elif isinstance(entity, ir.Polyline):
            for start, end, bulge in curves.segments(
                entity.coordinates, entity.bulges, entity.closed
            ):
                if bulge == 0.0 and start != end:
                    yield entity.id, entity.layer, start, end


def find_overlaps(
    entities: Sequence[ir.Entity], extents: ir.Extents | None, tol: ir.Tolerances
) -> list[ir.Issue]:
    """Collinear segments on one layer that share more than a point."""
    if extents is None:
        return []
    # Offsets are measured from the middle of the drawing, so angle noise is not amplified by large
    # map coordinates.
    cx = (extents.min[0] + extents.max[0]) / 2.0
    cy = (extents.min[1] + extents.max[1]) / 2.0
    minimum = tol.gap
    lines: dict[Hashable, list[tuple[float, float, str, float]]] = defaultdict(list)
    for entity_id, layer, start, end in _straight_segments(entities):
        x1, y1, x2, y2 = start[0] - cx, start[1] - cy, end[0] - cx, end[1] - cy
        angle = math.atan2(y2 - y1, x2 - x1) % math.pi
        if math.pi - angle < 1e-7:
            angle = 0.0
        ux, uy = math.cos(angle), math.sin(angle)
        offset = x1 * -uy + y1 * ux
        low, high = sorted((x1 * ux + y1 * uy, x2 * ux + y2 * uy))
        key = (
            layer,
            math.floor(angle * 1e5 + _GRID_SHIFT),
            math.floor(offset / (tol.coincidence * 10.0) + _GRID_SHIFT),
        )
        lines[key].append((low, high, entity_id, angle))

    ids: list[str] = []
    locations: list[ir.Point] = []
    count = 0
    for (_, _, offset_cell), members in lines.items():
        if len(members) < 2:
            continue
        members.sort()
        _, reach, reach_id, _ = members[0]
        for low, high, entity_id, angle in members[1:]:
            shared = min(reach, high) - low
            if shared > minimum:
                count += 1
                ids += [reach_id, entity_id]
                along = low + shared / 2.0
                offset = (offset_cell + 0.5 - _GRID_SHIFT) * tol.coincidence * 10.0
                ux, uy = math.cos(angle), math.sin(angle)
                locations.append((cx + along * ux - offset * uy, cy + along * uy + offset * ux))
            if high > reach:
                reach, reach_id = high, entity_id
    if not count:
        return []
    return [
        _issue(
            "overlapping_lines",
            "info",
            f"{plural(count, 'place')} where lines on the same layer partly cover each other.",
            ids,
            locations,
            count,
        )
    ]


# --- Gaps and outlines ---


def find_gaps(
    entities: Sequence[ir.Entity], extents: ir.Extents | None, tol: ir.Tolerances
) -> list[ir.Issue]:
    """Loose line ends that stop just short of another line end."""
    grid = _Grid(extents, tol.coincidence)
    nodes: dict[tuple[int, int], tuple[ir.Point, list[str]]] = {}
    for entity in entities:
        if entity.duplicate_of or entity.parent or (ends := open_ends(entity)) is None:
            continue
        for point in ends:
            nodes.setdefault(grid.point(point), (point, []))[1].append(entity.id)
    if len(nodes) < 2:
        return []

    points = [node[0] for node in nodes.values()]
    owners = [node[1] for node in nodes.values()]
    geometry = shapely.points(np.array(points))
    tree = shapely.STRtree(geometry)
    left, right = tree.query(geometry, predicate="dwithin", distance=tol.gap)

    ids: list[str] = []
    locations: list[ir.Point] = []
    count = 0
    for i, j in zip(left.tolist(), right.tolist(), strict=True):
        if i >= j or curves.distance(points[i], points[j]) <= tol.coincidence:
            continue
        loose = len(owners[i]) == 1 or len(owners[j]) == 1
        # Both ends of one short line, or of an outline that is reported as open.
        same_entity = set(owners[i]) & set(owners[j])
        if loose and not same_entity:
            count += 1
            ids += owners[i] + owners[j]
            locations.append(
                ((points[i][0] + points[j][0]) / 2.0, (points[i][1] + points[j][1]) / 2.0)
            )
    if not count:
        return []
    return [
        _issue(
            "endpoint_gap",
            "warning",
            f"{plural(count, 'small gap')} between line ends that look like they should meet.",
            ids,
            locations,
            count,
        )
    ]


def find_open_outlines(entities: Sequence[ir.Entity], tol: ir.Tolerances) -> list[ir.Issue]:
    """Polylines that almost return to their first vertex."""
    found = [
        entity
        for entity in entities
        if isinstance(entity, ir.Polyline)
        and not entity.closed
        and not entity.duplicate_of
        and len(entity.coordinates) >= 4
        and curves.distance(entity.coordinates[0], entity.coordinates[-1]) <= tol.gap
    ]
    if not found:
        return []
    return [
        _issue(
            "open_outline",
            "warning",
            f"{plural(len(found), 'outline')} almost closed, with a small gap left.",
            (entity.id for entity in found),
            (entity.coordinates[0] for entity in found),
            len(found),
        )
    ]


def find_self_intersections(entities: Sequence[ir.Entity]) -> list[ir.Issue]:
    outlines = [
        entity
        for entity in entities
        if isinstance(entity, ir.Polyline)
        and entity.closed
        and not entity.duplicate_of
        and len(entity.coordinates) >= 4
    ]
    if not outlines:
        return []
    rings = [
        shapely.linearrings(curves.flatten_polyline(entity.coordinates, entity.bulges, True))
        for entity in outlines
    ]
    found = [
        entity
        for entity, simple in zip(outlines, shapely.is_simple(rings), strict=True)
        if not simple
    ]
    if not found:
        return []
    return [
        _issue(
            "self_intersecting",
            "warning",
            f"{plural(len(found), 'closed outline')} crossing over itself.",
            (entity.id for entity in found),
            (entity.coordinates[0] for entity in found),
            len(found),
        )
    ]
