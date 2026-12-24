"""Stairs: what is still unknown about them, and the solids they are made of.

A stair goes from this floor to the next one in steps of the same height. That height follows from
the height of the storey and the number of steps, so none is ever assumed.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass

import shapely
from shapely import MultiPolygon, Polygon

from app.geometry.axis import Axis, Vec
from app.geometry.overlay import GRID_MM, difference
from app.geometry.solid import Layer, Solid, extrude, stack
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT

#: Step lines that run into a wall by less than this were meant to end at it.
TRIM_MM = 50.0
#: Points of a side view that are closer together are one.
SAME_MM = 0.5
#: Steps outside of this are pointed out, but built all the same.
USUAL_RISER_MM = (100.0, 240.0)


def next_floor(model: m.BuildingModel, stair: m.Stair) -> float | None:
    """The height that the stair climbs."""
    return stair.height if stair.height is not None else model.heights.stair


def climbing(stair: m.Stair) -> tuple[list[m.Flight], list[m.Outline]]:
    """Flights and landings from the bottom to the top."""
    if stair.up != "backward":
        return stair.flights, stair.landings
    flights = [
        flight.model_copy(update={"start": flight.end, "end": flight.start})
        for flight in reversed(stair.flights)
    ]
    return flights, list(reversed(stair.landings))


def riser_height(model: m.BuildingModel, stair: m.Stair) -> float | None:
    height = next_floor(model, stair)
    counts = [flight.risers for flight in stair.flights]
    if height is None or not counts or None in counts:
        return None
    return height / sum(count for count in counts if count)


def is_known(stair: m.Stair) -> bool:
    """Whether the plan says all that a plan can say about a stair."""
    return bool(stair.flights and stair.up) and all(flight.risers for flight in stair.flights)


# --- Checks ---


def stair_issues(model: m.BuildingModel, origin: Vec, solid) -> list[m.ModelIssue]:
    """`solid` is where walls and columns are, relative to `origin`."""
    issues = []
    mm = 1.0 / MM_PER_UNIT[model.unit]
    for stair in model.stairs:

        def add(code: m.IssueCode, message: str, stair=stair) -> None:
            xs, ys = zip(*stair.outline, strict=True)
            middle = ((min(xs) + max(xs)) / 2.0, (min(ys) + max(ys)) / 2.0)
            issues.append(
                m.ModelIssue(
                    code=code,
                    severity="warning",
                    message=message,
                    element_ids=[stair.id],
                    location=middle,
                )
            )

        if not is_known(stair):
            add(
                "stair_incomplete",
                f"Set {_unknown(stair)} of this stair. Without, it is left out of the 3D model.",
            )
        riser = riser_height(model, stair)
        if riser is not None and not (
            USUAL_RISER_MM[0] * mm <= riser * (1 + 1e-9) and riser <= USUAL_RISER_MM[1] * mm
        ):
            add(
                "stair_steps",
                f"Each step of this stair is {_length(riser, model.unit)} high. Check the number "
                "of steps and the height to the next floor.",
            )
        if any(_overlap(axis, solid, mm)[2] for axis in _axes(stair, origin)):
            add("stair_in_wall", "This stair runs into a wall or column.")
    return issues


def _unknown(stair: m.Stair) -> str:
    if not stair.flights:
        return "the form"
    missing = [] if stair.up else ["which way is up"]
    if not all(flight.risers for flight in stair.flights):
        missing.append("the number of steps")
    return " and ".join(missing)


def _length(value: float, unit: str) -> str:
    if unit in ("in", "ft"):
        return f"{value * MM_PER_UNIT[unit] / 25.4:.1f} inches"
    return f"{value * MM_PER_UNIT[unit]:.0f} mm"


def _axes(stair: m.Stair, origin: Vec) -> list[Axis]:
    return [_axis(flight, origin) for flight in stair.flights]


def _axis(flight: m.Flight, origin: Vec) -> Axis:
    start, end = (
        (point[0] - origin[0], point[1] - origin[1]) for point in (flight.start, flight.end)
    )
    return Axis(start, end, flight.width / 2.0)


def _overlap(axis: Axis, solid, mm: float) -> tuple[float, float, bool]:
    """From where to where the flight is free, and whether it runs into something for good."""
    low, high = -axis.half, axis.half
    deep = False
    quad = axis.quad()
    if not quad.intersects(solid):
        return low, high, deep
    for part in shapely.get_parts(quad.intersection(solid)):
        places = [axis.locate((x, y)) for x, y in shapely.get_coordinates(part)]
        along, across = zip(*places, strict=True)
        left, right = min(across), max(across)
        # Touching it, or crossing the ends of the flight a little.
        if min(right - left, max(along) - min(along)) <= SAME_MM * mm:
            continue
        if left <= -axis.half + SAME_MM * mm and right - left <= TRIM_MM * mm:
            low = max(low, right)
        elif right >= axis.half - SAME_MM * mm and right - left <= TRIM_MM * mm:
            high = min(high, left)
        elif max(along) - min(along) > TRIM_MM * mm:
            deep = True
    return low, high, deep


# --- Solids ---


@dataclass(frozen=True)
class Part:
    #: Flight, landing, or empty for a stair of one piece.
    name: str
    solid: Solid


def stair_parts(model: m.BuildingModel, stair: m.Stair, origin: Vec, solid) -> list[Part]:
    """One closed solid for each flight and landing, from the bottom to the top.

    The step onto the next floor belongs to that floor, as the one onto a landing belongs to the
    landing. So the upper end of a stair is one step below the next floor.
    """
    riser = riser_height(model, stair)
    if riser is None or not is_known(stair):
        raise ValueError("the stair is not complete")
    mm = 1.0 / MM_PER_UNIT[model.unit]
    slab = model.heights.stair_slab
    flights, landings = climbing(stair)
    parts = []
    level = 0.0
    for index, flight in enumerate(flights):
        axis = _axis(flight, origin)
        low, high, _ = _overlap(axis, solid, mm)
        steps = flight.risers or 0
        landing = _local(landings[index], origin) if index < len(landings) else None
        profile = _profile(
            axis.length, steps, riser, level, slab, _depth(landing, axis) if landing else None
        )
        profile = _without_doubles(profile, SAME_MM * mm)
        name = f"flight {index + 1}" if landings else ""
        parts.append(Part(name, extrude(profile, axis.at, low, high, GRID_MM * mm)))
        level += steps * riser
        if landing:
            if landing.intersects(solid):
                landing = difference(landing, solid, GRID_MM * mm)
            bottom = max(level - slab, 0.0) if slab else 0.0
            built = stack([Layer(bottom, level, _thick(landing, mm))], GRID_MM * mm)
            if built:
                parts.append(Part(f"landing {index + 1}", built))
    return parts


def _local(outline: m.Outline, origin: Vec) -> Polygon:
    polygon = Polygon([(x - origin[0], y - origin[1]) for x, y in outline])
    return polygon if polygon.is_valid else polygon.convex_hull


def _thick(area, mm: float) -> MultiPolygon:
    parts = [part for part in shapely.get_parts(area) if isinstance(part, Polygon)]
    return MultiPolygon([part for part in parts if not part.buffer(-0.5 * mm).is_empty])


def _depth(landing: Polygon, axis: Axis) -> float:
    """How far the landing goes on in the direction of the flight that ends at it."""
    beyond = [axis.locate((x, y))[0] for x, y in landing.exterior.coords]
    return max(max(beyond) - axis.length, 0.0)


def _profile(
    length: float,
    risers: int,
    riser: float,
    level: float,
    slab: float | None,
    landing: float | None,
) -> list[Vec]:
    """Side view of a flight that starts at `level`. `landing` is how deep the one at its end is.

    The underside is parallel to the slope. It starts at the underside of the landing or floor
    below, and ends where it meets the underside of the landing above.
    """
    tread = length / (risers - 1)
    steps: list[Vec] = []
    for step in range(1, risers):
        height = level + step * riser
        steps += [((step - 1) * tread, height), (step * tread, height)]
    if slab is None:
        return [(0.0, 0.0), (length, 0.0), *reversed(steps)]

    slope = riser / tread
    # Measured straight down instead of at right angles to the slope.
    thickness = slab * math.hypot(1.0, slope)
    lowest = max(level - slab, 0.0)

    def underside(along: float) -> float:
        return max(level + slope * along - thickness, lowest)

    points: list[Vec] = [(0.0, lowest)]
    leaves = (lowest - level + thickness) / slope
    end, ceiling = length, None
    if landing is not None:
        ceiling = max(level + risers * riser - slab, 0.0)
        # At the end of the flight, the underside is always lower than that of the landing.
        end = max(min((ceiling - level + thickness) / slope, length + landing), length)
    if leaves < end:
        points.append((leaves, lowest))
    points.append((end, underside(end)))
    if ceiling is not None and end > length:
        points += [(end, ceiling), (length, ceiling)]
    return [*points, *reversed(steps)]


def _without_doubles(points: Sequence[Vec], near: float) -> list[Vec]:
    """Without points on top of the one before, and without those in the middle of a line."""
    kept: list[Vec] = []
    for point in points:
        if not kept or math.dist(point, kept[-1]) > near:
            kept.append(point)
    if math.dist(kept[0], kept[-1]) <= near:
        kept.pop()
    result = []
    for before, here, after in zip([kept[-1], *kept], kept, [*kept[1:], kept[0]], strict=False):
        turn = (here[0] - before[0]) * (after[1] - here[1]) - (here[1] - before[1]) * (
            after[0] - here[0]
        )
        if abs(turn) > 1e-9 * math.dist(before, here) * math.dist(here, after):
            result.append(here)
    return result
