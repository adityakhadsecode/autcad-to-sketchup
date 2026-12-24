"""Exact helpers for circular and elliptical arcs. Pure functions, no DXF types."""

import math
from collections.abc import Iterable, Sequence

from app.schemas.ir import Extents, Point

TAU = math.tau


def finite(*points: Sequence[float]) -> bool:
    return all(math.isfinite(value) for point in points for value in point)


def distance(a: Point, b: Point) -> float:
    return math.hypot(b[0] - a[0], b[1] - a[1])


def arc_sweep(start_deg: float, end_deg: float) -> float:
    """Counter-clockwise sweep in degrees, in (0, 360]."""
    sweep = (end_deg - start_deg) % 360.0
    return 360.0 if sweep == 0.0 else sweep


def arc_point(center: Point, radius: float, angle_deg: float) -> Point:
    angle = math.radians(angle_deg)
    return (center[0] + radius * math.cos(angle), center[1] + radius * math.sin(angle))


def arc_extents(center: Point, radius: float, start_deg: float, end_deg: float) -> Extents:
    """Tight bounds: both endpoints plus every axis extreme the arc passes through."""
    sweep = arc_sweep(start_deg, end_deg)
    points = [arc_point(center, radius, start_deg), arc_point(center, radius, start_deg + sweep)]
    extremes = ((radius, 0.0), (0.0, radius), (-radius, 0.0), (0.0, -radius))
    for quarter, (dx, dy) in enumerate(extremes):
        if (quarter * 90.0 - start_deg) % 360.0 <= sweep:
            points.append((center[0] + dx, center[1] + dy))
    return bounds(points)


def bulge_to_arc(start: Point, end: Point, bulge: float) -> tuple[Point, float, float, float]:
    """Arc of a polyline segment as (center, radius, start_angle, end_angle), counter-clockwise.

    A bulge is the tangent of a quarter of the included angle; it is negative for clockwise arcs.
    """
    chord = distance(start, end)
    if bulge == 0.0 or chord == 0.0:
        raise ValueError("A straight or zero-length segment has no arc.")
    radius = chord * (1.0 + bulge * bulge) / (4.0 * abs(bulge))
    # Signed distance from the chord midpoint to the centre, along the left normal of the chord.
    offset = chord * (1.0 - bulge * bulge) / (4.0 * bulge)
    ux, uy = (end[0] - start[0]) / chord, (end[1] - start[1]) / chord
    center = (
        (start[0] + end[0]) / 2.0 - uy * offset,
        (start[1] + end[1]) / 2.0 + ux * offset,
    )
    start_angle = math.degrees(math.atan2(start[1] - center[1], start[0] - center[0]))
    end_angle = math.degrees(math.atan2(end[1] - center[1], end[0] - center[0]))
    if bulge < 0.0:
        start_angle, end_angle = end_angle, start_angle
    return center, radius, start_angle % 360.0, end_angle % 360.0


def segments(
    coordinates: Sequence[Point], bulges: Sequence[float] | None, closed: bool
) -> Iterable[tuple[Point, Point, float]]:
    """Segments of a polyline as (start, end, bulge), including the closing one."""
    count = len(coordinates)
    for index in range(count if closed else count - 1):
        bulge = bulges[index] if bulges else 0.0
        yield coordinates[index], coordinates[(index + 1) % count], bulge


def polyline_extents(
    coordinates: Sequence[Point], bulges: Sequence[float] | None, closed: bool
) -> Extents:
    result = bounds(coordinates)
    if bulges:
        for start, end, bulge in segments(coordinates, bulges, closed):
            if bulge != 0.0 and start != end:
                result = merge(result, arc_extents(*bulge_to_arc(start, end, bulge)))
    return result


def flatten_polyline(
    coordinates: Sequence[Point],
    bulges: Sequence[float] | None,
    closed: bool,
    max_angle_deg: float = 10.0,
) -> list[Point]:
    """Vertices with bulged segments replaced by chords. Does not repeat the first vertex."""
    if not bulges:
        return list(coordinates)
    result: list[Point] = [coordinates[0]]
    count = len(coordinates)
    for index, (start, end, bulge) in enumerate(segments(coordinates, bulges, closed)):
        if bulge != 0.0 and start != end:
            center, radius, first, last = bulge_to_arc(start, end, bulge)
            sweep = arc_sweep(first, last)
            steps = max(2, math.ceil(sweep / max_angle_deg))
            angles = [first + sweep * step / steps for step in range(1, steps)]
            if bulge < 0.0:
                angles.reverse()
            result.extend(arc_point(center, radius, angle) for angle in angles)
        if not (closed and index == count - 1):
            result.append(end)
    return result


def ellipse_point(center: Point, major: Point, ratio: float, param: float) -> Point:
    cos, sin = math.cos(param), math.sin(param)
    return (
        center[0] + major[0] * cos - major[1] * ratio * sin,
        center[1] + major[1] * cos + major[0] * ratio * sin,
    )


def flatten_ellipse(
    center: Point,
    major: Point,
    ratio: float,
    start_param: float,
    end_param: float,
    max_angle_deg: float = 10.0,
) -> list[Point]:
    """Points along an elliptical arc. For a whole ellipse, the last one is the first again."""
    sweep = (end_param - start_param) % TAU
    if sweep < 1e-9 or TAU - sweep < 1e-9:
        sweep = TAU
    steps = max(2, math.ceil(math.degrees(sweep) / max_angle_deg - 1e-6))
    points = [
        ellipse_point(center, major, ratio, start_param + sweep * step / steps)
        for step in range(steps + 1)
    ]
    if sweep == TAU:
        points[-1] = points[0]
    return points


def ellipse_extents(
    center: Point, major: Point, ratio: float, start_param: float, end_param: float
) -> Extents:
    sweep = (end_param - start_param) % TAU
    if sweep < 1e-12:
        sweep = TAU
    points = [
        ellipse_point(center, major, ratio, start_param),
        ellipse_point(center, major, ratio, start_param + sweep),
    ]
    extreme_x = math.atan2(-major[1] * ratio, major[0])
    extreme_y = math.atan2(major[0] * ratio, major[1])
    for param in (extreme_x, extreme_x + math.pi, extreme_y, extreme_y + math.pi):
        if (param - start_param) % TAU <= sweep:
            points.append(ellipse_point(center, major, ratio, param))
    return bounds(points)


def bounds(points: Iterable[Point]) -> Extents:
    xs, ys = zip(*points, strict=True)
    return Extents(min=(min(xs), min(ys)), max=(max(xs), max(ys)))


def merge(a: Extents | None, b: Extents | None) -> Extents | None:
    if a is None or b is None:
        return a or b
    return Extents(
        min=(min(a.min[0], b.min[0]), min(a.min[1], b.min[1])),
        max=(max(a.max[0], b.max[0]), max(a.max[1], b.max[1])),
    )
