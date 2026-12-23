"""Geometry queries on IR entities."""

from app.geometry import curves
from app.schemas import ir


def entity_extents(entity: ir.Entity) -> ir.Extents | None:
    match entity:
        case ir.Line():
            return curves.bounds([entity.start, entity.end])
        case ir.Polyline():
            return curves.polyline_extents(entity.coordinates, entity.bulges, entity.closed)
        case ir.Arc():
            return curves.arc_extents(
                entity.center, entity.radius, entity.start_angle, entity.end_angle
            )
        case ir.Circle():
            (x, y), r = entity.center, entity.radius
            return ir.Extents(min=(x - r, y - r), max=(x + r, y + r))
        case ir.Ellipse():
            return curves.ellipse_extents(
                entity.center,
                entity.major_axis,
                entity.ratio,
                entity.start_param,
                entity.end_param,
            )
        case ir.Spline() | ir.Solid():
            return curves.bounds(entity.coordinates)
        case ir.Hatch():
            return curves.bounds(point for loop in entity.loops for point in loop)
        case ir.Text() | ir.PointEntity():
            return curves.bounds([entity.position])
        case ir.Insert():
            return entity.extents
        case _:
            return None


def open_ends(entity: ir.Entity) -> tuple[ir.Point, ir.Point] | None:
    """Start and end point of an open curve, or None for closed or non-linear entities."""
    match entity:
        case ir.Line():
            return entity.start, entity.end
        case ir.Polyline() | ir.Spline() if not entity.closed:
            return entity.coordinates[0], entity.coordinates[-1]
        case ir.Arc() if curves.arc_sweep(entity.start_angle, entity.end_angle) < 360.0:
            return (
                curves.arc_point(entity.center, entity.radius, entity.start_angle),
                curves.arc_point(entity.center, entity.radius, entity.end_angle),
            )
        case _:
            return None
