"""Finds stairs: their flights, how these are connected, and which way goes up.

Step lines are easy to find. The direction is not: an arrow on a stair points up in most countries,
but to where one walks from this floor in others, which then write UP or DN next to it. So a text
decides, and an arrow alone is only a suggestion. Without either, nobody but the user can tell.
"""

import itertools
import math
import re
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field

import numpy as np
import shapely
from shapely import Point, Polygon

from app.detection.elements import source_of
from app.detection.layer_names import without_accents
from app.detection.linework import Label, Linework, Ring, Segment, Vec
from app.detection.settings import DetectionSettings
from app.detection.strips import find_frames
from app.geometry.axis import Axis, dot

UP_WORDS = frozenset(
    {"up", "upwards", "auf", "rauf", "hinauf", "aufwarts", "sube", "subir", "subida", "sobe"}
    | {"monte", "montee", "monter", "haut", "salita", "sale"}
)
DOWN_WORDS = frozenset(
    {"dn", "down", "downwards", "ab", "runter", "hinab", "abwarts", "baja", "bajar", "bajada"}
    | {"desce", "descida", "descend", "descendre", "descente", "bas", "scende", "discesa"}
)
#: "16R", "18 risers", "16 STG": how many steps the whole stair has.
_COUNT = re.compile(r"\b(\d{1,3})\s*(?:r|risers?|steps?|stg|steigungen|stufen|peldanos|marches)\b")
#: Things that are never part of a stair, even if they lie on one.
_UNRELATED = frozenset({"door", "window", "furniture", "fixture", "grid", "services"})

#: Sizes of an arrow head, in millimetres.
HEAD_MM = (30.0, 700.0)
#: Flights of one stair are at most this far apart, and not further into each other.
WELL_MM = (-20.0, 800.0)
#: A single step pattern at least this wide may be two flights.
TWO_FLIGHTS_MM = 1500.0
_ALONG = 0.97


@dataclass
class Run:
    """A flight as it is drawn: from one end to the other, not knowing which is lower."""

    axis: Axis
    risers: int
    entity_ids: list[str]
    named: bool
    segments: list[Segment] = field(default_factory=list)
    #: Which ends (0: start, 1: end) are drawn as a longer line, as the edge of a landing.
    long_ends: frozenset[int] = frozenset()
    #: The run as it was found, if this is the same one the other way around.
    origin: "Run | None" = None

    @property
    def width(self) -> float:
        return 2.0 * self.axis.half

    @property
    def tread(self) -> float:
        return self.axis.length / (self.risers - 1)

    def turned(self) -> "Run":
        axis = Axis(self.axis.end, self.axis.start, self.axis.half)
        ends = frozenset(1 - end for end in self.long_ends)
        origin = self.origin or self
        return Run(axis, self.risers, self.entity_ids, self.named, self.segments, ends, origin)


@dataclass
class FoundStair:
    flights: list[Run]
    landings: list[Polygon]
    up: str | None
    confidence: float
    evidence: list[str]

    @property
    def outline(self) -> Polygon:
        shape = shapely.union_all([*(run.axis.quad() for run in self.flights), *self.landings])
        parts = shapely.get_parts(shape)
        if len(parts) == 1:
            return Polygon(parts[0].exterior)
        # Flights that miss their landing by a hair.
        return shape.convex_hull

    @property
    def named(self) -> bool:
        return self.flights[0].named

    @property
    def step_lines(self) -> int:
        return sum(run.risers for run in self.flights)

    @property
    def entity_ids(self) -> list[str]:
        return list(dict.fromkeys(name for run in self.flights for name in run.entity_ids))

    @property
    def segments(self) -> list[Segment]:
        return [segment for run in self.flights for segment in run.segments]


def find_stairs(linework: Linework, settings: DetectionSettings) -> list[FoundStair]:
    runs = find_runs(linework, settings)
    if not runs:
        return []
    tips = _find_tips(linework)
    runs = _split(runs, linework, tips)
    words = [label for label in linework.labels if label.item.role not in _UNRELATED]
    links = _find_links(runs, linework, tips, words)
    stairs = []
    for flights, landings, assumed in _chains(runs, links):
        up, sure, evidence = _direction(flights, runs, tips, words)
        if up == "backward":
            flights, landings = [run.turned() for run in reversed(flights)], landings[::-1]
            up = "forward"
        lines = " and ".join(str(run.risers) for run in flights)
        tread = sum(run.tread for run in flights) / len(flights)
        described = [f"{lines} parallel lines, {tread:.0f} mm apart", *evidence]
        confidence = 0.9 if flights[0].named else 0.65
        if up and not sure:
            confidence = min(confidence, 0.6)
        if assumed:
            described.append(assumed)
            confidence = min(confidence, 0.5)
        stairs.append(FoundStair(flights, landings, up, confidence, described))
    return stairs


# --- Flights ---


def find_runs(linework: Linework, settings: DetectionSettings) -> list[Run]:
    """Runs of parallel lines of the same length at the same distance."""
    runs = []
    for named in (True, False):
        pool = [
            segment
            for segment in linework.segments
            if (segment.item.role == "stair" if named else segment.item.role is None)
            and 500.0 <= segment.length <= 6000.0
        ]
        for frame, group in find_frames(pool):
            rows = []
            for index in group:
                (s0, rho0), (s1, rho1) = (
                    frame.project(pool[index].start),
                    frame.project(pool[index].end),
                )
                rows.append((round(min(s0, s1) / 50.0), (rho0 + rho1) / 2.0, s0, s1, index))
            for run in _even_runs(rows, settings, 2):
                low = float(np.median([min(row[2], row[3]) for row in run]))
                high = float(np.median([max(row[2], row[3]) for row in run]))
                members = [pool[row[4]] for row in run]
                first, last, count = run[0][1], run[-1][1], len(run)
                first, last, more = _with_end_lines(rows, low, high, first, last, count)
                if count + len(more) < 3:
                    continue
                axis = Axis(
                    frame.point((low + high) / 2.0, first),
                    frame.point((low + high) / 2.0, last),
                    (high - low) / 2.0,
                )
                # The face of a wall can be the first step, but it still belongs to the wall.
                ends_of_run = [pool[index] for index in more.values()]
                members += [segment for segment in ends_of_run if _same_layer(segment, members)]
                ids = list(dict.fromkeys(source_of(item.item) for item in members))
                ends = frozenset(more)
                runs.append(Run(axis, count + len(more), ids, named, members, ends))
    runs = [run for run in runs if run.named or run.risers >= 5 or _belongs(run, runs)]
    # The lines beside the steps form a second, coarser grid; the larger set of steps is the stair.
    runs.sort(key=lambda run: -run.risers)
    result: list[Run] = []
    for run in runs:
        quad = run.axis.quad()
        if not any(_share(quad, other.axis.quad()) > 0.02 for other in result):
            result.append(run)
    return result


def _belongs(run: Run, runs: Sequence[Run]) -> bool:
    """A few lines on a layer without a meaning are only a flight next to a longer one."""
    return any(
        other.risers >= 5
        and _alike(run, other)
        and _same_layer(run.segments[0], other.segments)
        and run.axis.quad().distance(other.axis.quad()) <= 1000.0
        for other in runs
    )


def _alike(first: Run, second: Run) -> bool:
    """Whether both could be flights of one stair."""
    wide = abs(first.width - second.width) <= 0.2 * max(first.width, second.width) + 20.0
    return wide and abs(first.tread - second.tread) <= 0.1 * first.tread + 5.0


def _share(first: Polygon, second: Polygon) -> float:
    if not first.intersects(second):
        return 0.0
    return first.intersection(second).area / min(first.area, second.area)


def _same_layer(line: Segment, members: Sequence[Segment]) -> bool:
    return any(line.item.layer == member.item.layer for member in members)


def _even_runs(rows: list[tuple], settings: DetectionSettings, minimum: int) -> list[list[tuple]]:
    result = []
    rows = sorted(rows)
    start = 0
    for end in range(1, len(rows) + 1):
        if end < len(rows) and rows[end][0] - rows[end - 1][0] <= 1:
            continue
        lines: list[tuple] = []
        for row in sorted(rows[start:end], key=lambda item: item[1]):
            if not lines or row[1] - lines[-1][1] > 5.0:
                lines.append(row)
        start = end
        run = lines[:1]
        for row in lines[1:]:
            step = row[1] - run[-1][1]
            same = len(run) < 2 or abs(step - (run[1][1] - run[0][1])) <= 0.06 * step + 2.0
            longest = abs(run[0][3] - run[0][2])
            if (
                settings.min_tread <= step <= settings.max_tread
                and same
                and abs(abs(row[3] - row[2]) - longest) <= 100.0
            ):
                run.append(row)
                continue
            if len(run) >= minimum:
                result.append(run)
            run = [row]
        if len(run) >= minimum:
            result.append(run)
    return result


def _with_end_lines(
    rows: list[tuple], low: float, high: float, first: float, last: float, count: int
) -> tuple[float, float, dict[int, int]]:
    """The first or last step line can be longer: the edge of a landing that serves two flights.

    Returns the places of the ends, and the numbers of the long lines at the start (0) and end (1).
    """
    step = (last - first) / (count - 1)
    found = {}
    for side in (0, 1):
        expected = last + step if side else first - step
        for _, rho, s0, s1, index in rows:
            reaches = min(s0, s1) <= low + 50.0 and max(s0, s1) >= high - 50.0
            longer = abs(s1 - s0) > high - low + 100.0
            if reaches and longer and abs(rho - expected) <= 0.06 * step + 2.0:
                first, last = (first, rho) if side else (rho, last)
                found[side] = index
                break
    return first, last, found


def _split(runs: list[Run], linework: Linework, tips: Sequence["Tip"]) -> list[Run]:
    """Two flights whose step lines are drawn in one go, divided by lines along the middle."""
    result = []
    for run in runs:
        axis = run.axis
        places = []
        if run.width >= TWO_FLIGHTS_MM:
            for segment in linework.segments:
                if segment.length < 0.8 * axis.length or not _same_layer(segment, run.segments):
                    continue
                (s0, a0), (s1, a1) = axis.locate(segment.start), axis.locate(segment.end)
                inside = min(s0, s1) < 0.2 * axis.length and max(s0, s1) > 0.8 * axis.length
                if inside and abs(a0 - a1) < 20.0 and abs(a0 + a1) / 2.0 <= 0.15 * run.width:
                    places.append((a0 + a1) / 2.0)
        walked = places and any(_is_walked(axis, place, tips) for place in places)
        if not places or walked:
            result.append(run)
            continue
        for low, high in ((-axis.half, min(places)), (max(places), axis.half)):
            middle = (low + high) / 2.0
            part = Axis(axis.at(0, middle), axis.at(axis.length, middle), (high - low) / 2.0)
            result.append(Run(part, run.risers, run.entity_ids, run.named, run.segments))
    return result


def _is_walked(axis: Axis, across: float, tips: Sequence["Tip"]) -> bool:
    """Whether the line in the middle has an arrow head: then it shows the way, not a railing."""
    ends = (axis.at(0.0, across), axis.at(axis.length, across))
    return any(
        math.dist(tip.point, end) <= 0.35 * axis.length and abs(axis.locate(tip.point)[1]) < 200.0
        for tip in tips
        for end in ends
    )


# --- Landings ---


@dataclass
class _Link:
    """The end of one flight (0: start, 1: end) that is connected to an end of another."""

    first: tuple[int, int]
    second: tuple[int, int]
    landing: Polygon
    score: float
    #: What was assumed, written for the user. Empty if the drawing shows it.
    assumed: str = ""


def _find_links(
    runs: Sequence[Run], linework: Linework, tips: Sequence["Tip"], labels: Sequence[Label]
) -> list[_Link]:
    links = []
    for i, j in itertools.combinations(range(len(runs)), 2):
        a, b = runs[i], runs[j]
        near = 3500.0 + a.width + b.width
        if not _alike(a, b) or a.axis.quad().distance(b.axis.quad()) > near:
            continue
        turn = abs(dot(a.axis.direction, b.axis.direction))
        if turn > 0.999:
            turning = _side_by_side(i, j, runs, linework)
            for link in turning:
                link.score += _hints(a, b, link.first[1], tips, labels)
            if len(turning) == 2 and abs(turning[0].score - turning[1].score) < 0.5:
                better = max(turning, key=lambda link: link.score)
                better.assumed = better.assumed or "The landing could also be at the other end."
            links += turning or _in_line(i, j, runs)
        elif turn < 0.03:
            links += _around_a_corner(i, j, runs, linework)
    return links


def _outward(run: Run, side: int) -> Axis:
    """The flight, seen so that it ends at this side."""
    return run.axis if side else run.turned().axis


def _side_by_side(i: int, j: int, runs: Sequence[Run], linework: Linework) -> list[_Link]:
    """Two flights next to each other: one turns around on the landing."""
    links = []
    for side in (0, 1):
        axis = _outward(runs[i], side)
        ends = [axis.locate(point) for point in (runs[j].axis.start, runs[j].axis.end)]
        other = max((0, 1), key=lambda end: ends[end][0])
        across = ends[other][1]
        gap = abs(across) - axis.half - runs[j].axis.half
        if not WELL_MM[0] <= gap <= WELL_MM[1]:
            return []
        ahead = ends[other][0] - axis.length
        if abs(ahead) > 1.2 * runs[i].tread:
            continue
        sign = math.copysign(1.0, across)
        near, far = -axis.half * sign, across + runs[j].axis.half * sign
        front = axis.length + max(ahead, 0.0)
        depth = _depth(axis, front, min(near, far), max(near, far), linework)
        smaller = min(runs[i].width, runs[j].width)
        known = depth is not None and 0.5 * smaller <= depth <= 3.0 * smaller
        deep = depth if depth is not None and known else smaller
        middle = (axis.half * sign + across - runs[j].axis.half * sign) / 2.0
        start, edge = axis.length, ends[other][0]
        landing = Polygon(
            [
                axis.at(start, near),
                axis.at(start, middle),
                axis.at(edge, middle),
                axis.at(edge, far),
                axis.at(front + deep, far),
                axis.at(front + deep, near),
            ]
        ).simplify(0.0)
        crossed = _is_crossed(axis, front, across, linework)
        score = 1.0 + 3.0 * crossed + 1.0 * known - 0.1 * deep / smaller
        links.append(
            _Link(
                (i, side),
                (j, other),
                landing,
                score,
                "" if known else "The drawing does not show how deep the landing is.",
            )
        )
    return links


def _hints(a: Run, b: Run, side: int, tips: Sequence["Tip"], labels: Sequence[Label]) -> float:
    """What speaks for a landing at this side of the first of two flights next to each other."""
    axis = _outward(a, side)
    across = axis.locate(b.axis.at(b.axis.length / 2.0))[1]
    other = b.axis if dot(b.axis.direction, axis.direction) > 0 else b.turned().axis
    score = 0.0
    if side in a.long_ends:
        score += 2.0
    for flight in (axis, other):
        for tip in tips:
            # Arrows that end on a flight point to the landing. One that goes over the landing is
            # found by the line on it, which counts more.
            if dot(tip.direction, flight.direction) > _ALONG and _is_on(flight, tip.point):
                score += 1.0
    numbers: tuple[list, list] = ([], [])
    for label in labels:
        along, aside = axis.locate(label.position)
        if not min(0.0, across) - axis.half <= aside <= max(0.0, across) + axis.half:
            continue
        if re.fullmatch(r"\d{1,2}", label.text.strip()) and -300.0 < along < axis.length + 300.0:
            numbers[abs(aside) > abs(aside - across)].append((along, int(label.text)))
        # UP and DN are where one starts.
        elif _words(label) and axis.length - 200.0 < along < axis.length + 700.0:
            score -= 2.0
    if all(numbers):
        jumps = [abs(end(numbers[0])[1] - end(numbers[1])[1]) for end in (min, max)]
        score += 2.0 if jumps[1] < jumps[0] else -2.0
    return score


def _depth(axis: Axis, front: float, low: float, high: float, linework: Linework) -> float | None:
    """How far it is from the end of the flights to a wall or line that closes the landing."""
    covered: dict[int, list[tuple[float, float]]] = defaultdict(list)
    lines = [
        (segment.start, segment.end)
        for segment in linework.segments
        if segment.item.role not in _UNRELATED
    ]
    for ring in linework.rings:
        if ring.item.role in ("wall", "stair", "column", "hatch", None) and not ring.circle:
            lines += itertools.pairwise([*ring.points, ring.points[0]])
    for band in linework.bands:
        edge = Axis(band.start, band.end, band.width / 2.0)
        lines += [
            (edge.at(0, side), edge.at(edge.length, side)) for side in (-edge.half, edge.half)
        ]
    for start, end in lines:
        (s0, a0), (s1, a1) = axis.locate(start), axis.locate(end)
        if abs(s0 - s1) > 10.0 or not 300.0 < (s0 + s1) / 2.0 - front < 6000.0:
            continue
        left, right = max(min(a0, a1), low), min(max(a0, a1), high)
        if right > left:
            covered[round((s0 + s1) / 2.0 / 10.0)].append((left, right))
    for place in sorted(covered):
        pieces = [*covered[place], *covered.get(place + 1, [])]
        # A window in the wall behind the landing leaves a gap in its lines. The line that one walks
        # goes from the middle of one flight to that of the other, not from side to side.
        margin = 0.15 * (high - low)
        reaches = (
            min(p[0] for p in pieces) < low + margin and max(p[1] for p in pieces) > high - margin
        )
        if reaches and _length(pieces) >= 0.4 * (high - low):
            return place * 10.0 - front
    return None


def _length(pieces: Iterable[tuple[float, float]]) -> float:
    total, reached = 0.0, -math.inf
    for low, high in sorted(pieces):
        total += max(high - max(low, reached), 0.0)
        reached = max(reached, high)
    return total


def _is_crossed(axis: Axis, front: float, across: float, linework: Linework) -> bool:
    """Whether a line on the landing leads from one flight to the other."""
    for segment in linework.segments:
        if segment.item.role in _UNRELATED or segment.item.role == "wall":
            continue
        (s0, a0), (s1, a1) = axis.locate(segment.start), axis.locate(segment.end)
        beyond = min(s0, s1) > front + 100.0 and max(s0, s1) < front + 3000.0
        if beyond and abs(abs(a1 - a0) - abs(across)) < 0.35 * abs(across):
            middle = (a0 + a1) / 2.0
            if abs(middle - across / 2.0) < 0.2 * abs(across):
                return True
    for arc in linework.arcs:
        if arc.item.role in _UNRELATED or not 100.0 < abs(arc.sweep) < 260.0:
            continue
        along, aside = axis.locate(arc.center)
        same = abs(2.0 * arc.radius - abs(across)) < 0.2 * abs(across)
        if same and abs(aside - across / 2.0) < 0.2 * abs(across) and along > front - 300.0:
            return True
    return False


def _in_line(i: int, j: int, runs: Sequence[Run]) -> list[_Link]:
    """One flight after the other, with a landing between them."""
    links = []
    for side in (0, 1):
        axis = _outward(runs[i], side)
        ends = [axis.locate(point) for point in (runs[j].axis.start, runs[j].axis.end)]
        nearest = min((0, 1), key=lambda end: ends[end][0])
        ahead, across = ends[nearest]
        gap = ahead - axis.length
        if abs(across) > 50.0 or not 1.3 * runs[i].tread < gap <= 3000.0:
            continue
        landing = axis.strip(axis.length, ahead, axis.half)
        links.append(_Link((i, side), (j, nearest), landing, 2.0 - gap / 3000.0))
    return links


def _around_a_corner(i: int, j: int, runs: Sequence[Run], linework: Linework) -> list[_Link]:
    links = []
    for side, other in itertools.product((0, 1), (0, 1)):
        axis = _outward(runs[i], side)
        point = runs[j].axis.end if other else runs[j].axis.start
        away = runs[j].axis.start if other else runs[j].axis.end
        along, across = axis.locate(point)
        outside = math.copysign(1.0, across)
        # The other flight starts at the side of the landing and leads away from it.
        leaves = (axis.locate(away)[1] - across) * outside > 0
        beside = abs(across) - axis.half
        spare = along - axis.length - runs[j].axis.half
        if not leaves or abs(beside) > 60.0 or not -60.0 <= spare <= 400.0:
            continue
        landing = axis.strip(axis.length, along + runs[j].axis.half, axis.half)
        winding = _oblique(landing, axis, linework) >= 2
        links.append(
            _Link(
                (i, side),
                (j, other),
                landing,
                2.0 - abs(spare) / 400.0,
                "The turning steps are counted as a landing." if winding else "",
            )
        )
    return links


def _oblique(landing: Polygon, axis: Axis, linework: Linework) -> int:
    """Lines of winding steps across the corner."""
    inside = landing.buffer(20.0)
    count = 0
    for segment in linework.segments:
        if segment.item.role not in ("stair", None) or segment.length < 400.0:
            continue
        direction = Axis(segment.start, segment.end, 0.0).direction
        slant = abs(dot(direction, axis.direction))
        if 0.1 < slant < 0.995 and inside.contains(Point(segment.start)):
            count += inside.contains(Point(segment.end))
    return count


def _chains(runs: Sequence[Run], links: list[_Link]) -> list[tuple[list[Run], list[Polygon], str]]:
    """Connects flights to stairs, with the best links first."""
    taken: dict[tuple[int, int], tuple[tuple[int, int], _Link]] = {}
    chain = list(range(len(runs)))

    def root(index: int) -> int:
        while chain[index] != index:
            index = chain[index]
        return index

    for link in sorted(links, key=lambda link: -link.score):
        a, b = root(link.first[0]), root(link.second[0])
        if link.first in taken or link.second in taken or a == b:
            continue
        taken[link.first], taken[link.second] = (link.second, link), (link.first, link)
        chain[a] = b

    result = []
    seen: set[int] = set()
    for index in range(len(runs)):
        if index in seen or ((index, 0) in taken and (index, 1) in taken):
            continue
        # Start at an end that leads nowhere, and go on to the other end each time.
        here = (index, 1 if (index, 0) not in taken else 0)
        flights, landings, assumed = [], [], ""
        while True:
            number, end = here
            seen.add(number)
            flights.append(runs[number] if end else runs[number].turned())
            if here not in taken or len(flights) == 10:
                break
            (number, entry), link = taken[here]
            landings.append(link.landing)
            assumed = assumed or link.assumed
            here = (number, 1 - entry)
        result.append((flights, landings, assumed))
    return result


# --- Direction ---


@dataclass(frozen=True)
class Tip:
    """An arrow head and where it points."""

    point: Vec
    direction: Vec


def _find_tips(linework: Linework) -> list[Tip]:
    tips = [
        Tip(end, Axis(start, end, 0.0).direction)
        for start, end, item in linework.tapers
        if item.role not in _UNRELATED
    ]
    for ring in linework.rings:
        if ring.item.role not in _UNRELATED and not ring.circle and (tip := _triangle(ring)):
            tips.append(tip)
    return tips + _open_heads(linework)


def _triangle(ring: Ring) -> Tip | None:
    points: list[Vec] = []
    for point in ring.points:
        if all(math.dist(point, other) > 1.0 for other in points):
            points.append(point)
    if len(points) != 3:
        return None
    sides = [math.dist(points[i - 2], points[i - 1]) for i in range(3)]
    base = min(range(3), key=lambda index: sides[index])
    legs = [side for index, side in enumerate(sides) if index != base]
    # Side number i is opposite to corner number i.
    if not HEAD_MM[0] <= max(legs) <= HEAD_MM[1] or sides[base] > 0.95 * min(legs):
        return None
    if max(legs) - min(legs) > 0.15 * max(legs):
        return None
    a, b = (points[index] for index in range(3) if index != base)
    middle = ((a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0)
    return Tip(points[base], Axis(middle, points[base], 0.0).direction)


def _open_heads(linework: Linework) -> list[Tip]:
    """A line whose end has two short ones that go back on both sides of it."""
    ends: dict[tuple[int, int], list[tuple[Vec, Segment]]] = defaultdict(list)
    for segment in linework.segments:
        if segment.item.role in _UNRELATED or segment.item.role == "wall":
            continue
        for here, there in ((segment.start, segment.end), (segment.end, segment.start)):
            ends[round(here[0] / 5.0), round(here[1] / 5.0)].append(
                (here, Segment(there, here, segment.item))
            )
    tips = []
    for meeting in ends.values():
        if len(meeting) < 3:
            continue
        for point, shaft in meeting:
            barbs = {
                math.copysign(1.0, angle)
                for _, line in meeting
                if HEAD_MM[0] <= line.length <= HEAD_MM[1]
                and line.length < 0.7 * shaft.length
                and 8.0 < abs(angle := _between(shaft, line)) < 65.0
            }
            if len(barbs) == 2:
                tips.append(Tip(point, Axis(shaft.start, shaft.end, 0.0).direction))
    return tips


def _between(first: Segment, second: Segment) -> float:
    """Degrees from one to the other."""
    angles = [
        math.degrees(math.atan2(line.end[1] - line.start[1], line.end[0] - line.start[0]))
        for line in (first, second)
    ]
    return (angles[1] - angles[0] + 180.0) % 360.0 - 180.0


def _direction(
    flights: Sequence[Run], runs: Sequence[Run], tips: Sequence[Tip], labels: Sequence[Label]
) -> tuple[str | None, bool, list[str]]:
    """Which way is up, whether that is sure, and why."""
    votes: list[float] = []
    evidence: list[str] = []
    said = [_words(label) for label in labels]
    quads = [run.axis.quad() for run in flights]
    these = {id(run.origin or run) for run in flights}
    others = [run.axis.quad() for run in runs if id(run) not in these]
    own: dict[int, list[tuple[Label, str]]] = defaultdict(list)
    for label, word in zip(labels, said, strict=True):
        if not word:
            continue
        away = [quad.distance(Point(label.position)) for quad in quads]
        nearest = min(range(len(quads)), key=lambda index: away[index])
        foreign = any(quad.distance(Point(label.position)) < away[nearest] for quad in others)
        if away[nearest] <= 700.0 and not foreign:
            own[nearest].append((label, word))

    arrows = [
        (index, math.copysign(1.0, towards))
        for index, run in enumerate(flights)
        for tip in tips
        if abs(towards := dot(tip.direction, run.axis.direction)) > _ALONG
        and _is_on(run.axis, tip.point)
    ]
    words = [word for found in own.values() for _, word in found]
    sure = True
    for index, sign in arrows:
        near = [word for _, word in own[index]] or (words if len(arrows) == 1 else [])
        if near:
            word = Counter(near).most_common(1)[0][0]
            votes.append(sign if word == "up" else -sign)
            evidence.append(f"Arrow with the text “{'UP' if word == 'up' else 'DOWN'}”")
        else:
            votes.append(0.5 * sign)
            evidence.append("Arrow without a text. In most countries, it points up")
    if not arrows:
        for index, found in own.items():
            for label, word in found:
                place = flights[index].axis.locate(label.position)[0] / flights[index].axis.length
                if 0.35 < place < 0.65:
                    continue
                # One reads it before walking, so it is at the end where one starts.
                votes.append(0.6 if (place < 0.5) == (word == "up") else -0.6)
                evidence.append(f"The text “{label.text.strip()[:40]}” at one end")
                sure = False
    if numbered := _numbers(flights, labels):
        votes.append(1.5 * numbered)
        evidence.append("Numbers on the steps")
    for label in labels:
        count = _COUNT.search(_plain(label.text))
        near = any(quad.distance(Point(label.position)) <= 700.0 for quad in quads)
        drawn = sum(run.risers for run in flights)
        if count and near and int(count[1]) not in (drawn, drawn - 1):
            evidence.append(f"The text says {count[1]} steps, but {drawn} lines are drawn")
            sure = False
    total = sum(votes)
    evidence = list(dict.fromkeys(evidence))[:6]
    if abs(total) < 0.5 or (votes and min(votes) < 0 < max(votes) and abs(total) < 1.0):
        return None, False, evidence
    sure = sure and abs(total) >= 1.0
    return ("forward" if total > 0 else "backward"), sure, evidence


def _is_on(axis: Axis, point: Vec) -> bool:
    along, across = axis.locate(point)
    return -400.0 <= along <= axis.length + 400.0 and abs(across) <= axis.half


def _plain(text: str) -> str:
    return without_accents(text).lower()


def _words(label: Label) -> str | None:
    found = set(re.findall(r"[a-z]+", _plain(label.text)))
    if len(found) > 6:
        return None
    up, down = bool(found & UP_WORDS), bool(found & DOWN_WORDS)
    return None if up == down else "up" if up else "down"


def _numbers(flights: Sequence[Run], labels: Sequence[Label]) -> int:
    """1 if the numbers on the steps grow from the first flight to the last, -1 if they shrink."""
    grows = 0
    passed = 0.0
    places = []
    for run in flights:
        for label in labels:
            along, across = run.axis.locate(label.position)
            on_it = -300.0 <= along <= run.axis.length + 300.0 and abs(across) <= run.axis.half
            if on_it and re.fullmatch(r"\d{1,2}", label.text.strip()):
                places.append((passed + along, int(label.text)))
        passed += run.axis.length + 1000.0
    places.sort()
    for (_, before), (_, after) in itertools.pairwise(places):
        grows += (after > before) - (after < before)
    if len(places) < 3 or abs(grows) < 0.8 * (len(places) - 1):
        return 0
    return 1 if grows > 0 else -1
