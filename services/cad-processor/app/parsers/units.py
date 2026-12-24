"""Works out the drawing unit and how sure we can be about it.

`$INSUNITS` is often missing, or left at the default of the template the drawing was started from,
so a declared unit is checked against the size of the drawing and of its door swings. When it does
not fit, the unit that fits best is suggested. Anything other than a plausible declared unit has to
be confirmed by a person.
"""

import math
from collections.abc import Iterable, Sequence
from statistics import median
from typing import get_args

from app.geometry import curves
from app.schemas import ir

_INSUNITS: dict[int, ir.Unit] = {
    1: "in",
    2: "ft",
    4: "mm",
    5: "cm",
    6: "m",
    7: "km",
    10: "yd",
    14: "dm",
}
_UNIT_NAMES: dict[ir.Unit, str] = {
    "mm": "millimetres",
    "cm": "centimetres",
    "dm": "decimetres",
    "m": "metres",
    "km": "kilometres",
    "in": "inches",
    "ft": "feet",
    "yd": "yards",
}
_METRIC: tuple[ir.Unit, ...] = ("mm", "cm", "m")
_IMPERIAL: tuple[ir.Unit, ...] = ("in", "ft")
#: Ways to show lengths ($LUNITS), engineering and architectural, in which one unit is one inch.
_FEET_AND_INCHES = (3, 4)

# Broad limits used only to question a unit, never to set a dimension.
_PLAN_SIZE_M = (2.0, 500.0)
_TYPICAL_PLAN_SIZE_M = 25.0
_DOOR_LEAF_M = (0.55, 1.35)
_MIN_DOORS = 2


def door_swing_radii(entities: Iterable[ir.Entity]) -> list[float]:
    """Radii of quarter-circle arcs, which on a floor plan are nearly always door swings."""
    return [
        entity.radius
        for entity in entities
        if isinstance(entity, ir.Arc)
        and 80.0 <= curves.arc_sweep(entity.start_angle, entity.end_angle) <= 100.0
    ]


def detect_units(
    insunits: int,
    measurement: int | None,
    extents: ir.Extents | None,
    door_radii: Sequence[float],
    linear_format: int | None = None,
) -> ir.Units:
    width = extents.max[0] - extents.min[0] if extents else 0.0
    height = extents.max[1] - extents.min[1] if extents else 0.0

    def candidate(unit: ir.Unit) -> ir.UnitCandidate:
        to_m = ir.MM_PER_UNIT[unit] / 1000.0
        size = max(width, height) * to_m
        return ir.UnitCandidate(
            unit=unit,
            width_m=width * to_m,
            height_m=height * to_m,
            plausible=_PLAN_SIZE_M[0] <= size <= _PLAN_SIZE_M[1],
        )

    def doors(unit: ir.Unit) -> list[float]:
        """Door widths in metres among the quarter arcs, if this unit were the right one.

        The other quarter arcs are rounded corners of furniture and the like.
        """
        widths = [radius * _to_m(unit) for radius in door_radii]
        return [width for width in widths if _DOOR_LEAF_M[0] <= width <= _DOOR_LEAF_M[1]]

    units = (*_METRIC, *_IMPERIAL)
    candidates = [candidate(unit) for unit in units]

    declared = _INSUNITS.get(insunits)
    others = candidates
    if declared is not None:
        name = _UNIT_NAMES[declared]
        size = candidate(declared)
        # Only oversized arcs are suspicious: small quarter arcs are ordinary rounded corners.
        typical_arc = median(door_radii) * _to_m(declared) if door_radii else 0.0
        oversized = typical_arc > _DOOR_LEAF_M[1] and not doors(declared)
        doors_elsewhere = any(len(doors(option.unit)) >= _MIN_DOORS for option in candidates)
        problem = None
        if width == height == 0.0:
            problem = "there is no linework to check that against"
        elif not size.plausible:
            problem = f"that would make the drawing {_size(size)}"
        elif oversized and doors_elsewhere:
            problem = f"that would make the door swings about {_metres(typical_arc)} wide"
        if problem is None:
            return ir.Units(
                value=declared,
                source="header",
                insunits=insunits,
                to_mm=ir.MM_PER_UNIT[declared],
                needs_confirmation=False,
                reason=f"The file says {name}. The drawing is {_size(size)}.",
                candidates=candidates,
            )
        missing = f"The file says {name}, but {problem}"
        # The measurement system comes from the same template, so it is worth no more.
        measurement = None
        others = [option for option in candidates if option.unit != declared]
    else:
        missing = (
            "The file does not say which unit it uses"
            if insunits == 0
            else "The file uses a unit that is not supported"
        )
    preferred = {0: _IMPERIAL, 1: _METRIC}.get(measurement, get_args(ir.Unit))
    if linear_format in _FEET_AND_INCHES:
        preferred = ("in",)
    best = _best_guess(others, preferred, {unit: len(doors(unit)) for unit in units})
    if best is None and declared is not None:
        return ir.Units(
            value=declared,
            source="header",
            insunits=insunits,
            to_mm=ir.MM_PER_UNIT[declared],
            needs_confirmation=True,
            reason=f"{missing}.",
            candidates=candidates,
        )
    if best is None:
        return ir.Units(
            value=None,
            source="unknown",
            insunits=insunits,
            to_mm=None,
            needs_confirmation=True,
            reason=f"{missing}, and its size does not suggest one.",
            candidates=candidates,
        )
    widths = doors(best.unit)
    evidence = (
        f"doors would be about {_metres(median(widths))} wide"
        if len(widths) >= _MIN_DOORS
        else f"the drawing would be {_size(best)}"
    )
    return ir.Units(
        value=best.unit,
        source="inferred",
        insunits=insunits,
        to_mm=ir.MM_PER_UNIT[best.unit],
        needs_confirmation=True,
        reason=f"{missing}. {_UNIT_NAMES[best.unit].capitalize()} is the best fit: {evidence}.",
        candidates=candidates,
    )


def _best_guess(
    candidates: Sequence[ir.UnitCandidate],
    preferred: Sequence[ir.Unit],
    door_counts: dict[ir.Unit, int],
) -> ir.UnitCandidate | None:
    options = [option for option in candidates if option.plausible]
    # Door swings separate the units far better than the overall size does.
    most_doors = max((door_counts[option.unit] for option in options), default=0)
    if most_doors >= _MIN_DOORS:
        options = [option for option in options if door_counts[option.unit] == most_doors]
    options = [option for option in options if option.unit in preferred] or options
    return min(options, key=_size_mismatch, default=None)


def _size_mismatch(option: ir.UnitCandidate) -> float:
    return abs(math.log(max(option.width_m, option.height_m) / _TYPICAL_PLAN_SIZE_M))


def _to_m(unit: ir.Unit) -> float:
    return ir.MM_PER_UNIT[unit] / 1000.0


def _metres(value: float) -> str:
    if value >= 1000.0:
        return f"{value / 1000.0:,.1f} km"
    return f"{value:.3g} m" if value < 10.0 else f"{value:.1f} m"


def _size(option: ir.UnitCandidate) -> str:
    return f"{_metres(option.width_m)} × {_metres(option.height_m)}"
