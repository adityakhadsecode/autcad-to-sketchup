"""Shapes of the building model as polygons, relative to the origin of a plan."""

import shapely
from shapely import Point, Polygon

from app.geometry.axis import Vec
from app.schemas import model as m


def shape_points(shape: m.PolygonShape | m.CircleShape) -> list[Vec]:
    return [shape.center] if isinstance(shape, m.CircleShape) else list(shape.points)


def shape_polygon(shape: m.PolygonShape | m.CircleShape, origin: Vec) -> Polygon:
    if isinstance(shape, m.CircleShape):
        center = (shape.center[0] - origin[0], shape.center[1] - origin[1])
        return Point(center).buffer(shape.radius, quad_segs=16)
    return outline_polygon(shape.points, origin)


def outline_polygon(outline: m.Outline, origin: Vec) -> Polygon:
    polygon = Polygon([(x - origin[0], y - origin[1]) for x, y in outline])
    return polygon if polygon.is_valid else polygon.convex_hull


def polygon_parts(geometry) -> list[Polygon]:
    return [
        part
        for part in shapely.get_parts(geometry)
        if part.geom_type == "Polygon" and not part.is_empty
    ]
