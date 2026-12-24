"""Joining and cutting plan areas so that the result is always valid.

GEOS works with the exact coordinates first. When edges almost coincide, as in most drawings that
were not drawn with snapping, that can fail or, rarely, return an area that crosses itself. The next
operation then fails. Only in those cases, the work is repeated with corners rounded to a grid, for
which GEOS guarantees a valid result.
"""

from collections.abc import Callable, Sequence

import numpy as np
import shapely
from shapely import Geometry

#: Far below anything that matters in a building, and far above the rounding of coordinates.
GRID_MM = 1e-4


def union(shapes: Sequence[Geometry], grid: float) -> Geometry:
    return _checked(lambda **options: shapely.union_all(shapes, **options), grid)


def difference(shape: Geometry, other: Geometry, grid: float) -> Geometry:
    return _checked(lambda **options: shapely.difference(shape, other, **options), grid)


def differences(shapes: Sequence[Geometry], other: Geometry, grid: float) -> list[Geometry]:
    """The same for many shapes. Those that `other` does not touch stay exactly as they are."""
    shapely.prepare(other)
    touched = np.asarray(shapely.intersects(other, np.asarray(shapes, dtype=object)))
    return [
        difference(shape, other, grid) if cut else shape
        for shape, cut in zip(shapes, touched, strict=True)
    ]


def _checked(operation: Callable[..., Geometry], grid: float) -> Geometry:
    try:
        result = operation()
        if result.is_valid:
            return result
    except shapely.errors.GEOSException:
        pass
    return operation(grid_size=grid)
