"""Random plans with curved walls and a known answer, drawn in the ways people draw them.

`uv run python -m evaluation.curves [--plans N] [--first SEED] [--only STYLE] [--failures]`
"""

import argparse
import itertools
import math
import os
import random
import tempfile
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

import ezdxf
import numpy as np
import shapely
from shapely import LineString, Point, Polygon

from app.detection.detect import detect
from app.geometry.axis import Axis, Vec, cross
from app.detection.strips import subtract
from app.pipeline import ParseOptions, parse_drawing
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT
from evaluation.draw import DOOR_BLOCKS, INSUNITS, Pen, Style, dxf_bytes
from evaluation.score import Tally

FORMS = ("ring", "apse", "rounded", "round", "partition")


@dataclass(frozen=True)
class Curve:
    """A straight or curved centre line. The circle is exact, unlike the flat pieces of `Axis`."""

    start: Vec
    end: Vec
    bulge: float
    thickness: float
    inner: bool = False

    @property
    def axis(self) -> Axis:
        return Axis.curved(self.start, self.end, self.thickness / 2.0, self.bulge, 1.0)

    @property
    def length(self) -> float:
        return self.axis.length

    def at(self, along: float, across: float = 0.0) -> Vec:
        axis = self.axis
        return axis.arc.point(along, across) if axis.arc else axis.at(along, across)

    def line(self, low: float, high: float, across: float = 0.0) -> LineString:
        steps = max(1, math.ceil((high - low) / 15.0)) if self.bulge else 1
        return LineString(
            [self.at(low + (high - low) * i / steps, across) for i in range(steps + 1)]
        )

    def area(self, low: float, high: float, half: float) -> Polygon:
        return Polygon(
            [*self.line(low, high, -half).coords, *reversed(self.line(low, high, half).coords)]
        )


@dataclass(frozen=True)
class Gap:
    wall: int
    position: float
    width: float
    kind: str


@dataclass
class CurvedPlan:
    form: str
    walls: list[Curve]
    gaps: list[Gap] = field(default_factory=list)
    rooms: int = 1
    #: Everything that is wall, with its openings cut out.
    solid: Polygon = field(default_factory=Polygon)
    #: Between the inner faces of the outer walls.
    hole: Polygon = field(default_factory=Polygon)
    #: For each outer wall and face, where it begins and ends.
    reach: list[list[tuple[float, float]]] = field(default_factory=list)


def random_curved_plan(seed: int) -> CurvedPlan:
    rng = random.Random(seed)
    form = FORMS[seed % len(FORMS)]
    thickness = float(rng.choice([200, 240, 300, 365]))
    inner = float(rng.choice([100, 115, 150]))
    plan = CurvedPlan(form, _ring(rng, form, thickness))
    room = Polygon([p for wall in plan.walls for p in wall.line(0, wall.length).coords[:-1]])
    plan.reach = _corners(plan.walls)
    outer, plan.hole = (
        Polygon(
            [
                point
                for wall, reach in zip(plan.walls, plan.reach, strict=True)
                for point in wall.line(*reach[side], (side - 0.5) * thickness).coords[:-1]
            ]
        )
        for side in (0, 1)
    )
    taken: dict[int, list[tuple[float, float]]] = defaultdict(list)
    count = 1 if form == "partition" else rng.choice([0, 1, 1])
    for _ in range(count):
        wall = _partition(rng, plan, room, inner, curved=form == "partition", taken=taken)
        if wall is not None:
            plan.walls.append(wall)
            plan.rooms += 1
    parts = [outer - plan.hole]
    parts += [wall.area(0, wall.length, inner / 2.0) for wall in plan.walls if wall.inner]
    _place_gaps(rng, plan, taken)
    cut = [
        plan.walls[gap.wall].area(
            gap.position - gap.width / 2, gap.position + gap.width / 2, thickness
        )
        for gap in plan.gaps
    ]
    plan.solid = shapely.union_all(parts) - shapely.union_all(cut)
    return plan


def _corners(walls: list[Curve]) -> list[list[tuple[float, float]]]:
    """For each wall and face, from where to where it goes: up to the face of the next wall."""
    ends = [[[0.0, wall.length], [0.0, wall.length]] for wall in walls]
    for index, wall in enumerate(walls):
        after = (index + 1) % len(walls)
        other = walls[after]
        corner = Point(wall.end)
        turn = cross(wall.axis.direction_at(wall.length), other.axis.direction_at(0.0))
        if abs(turn) < 1e-3:
            continue
        for side in (0, 1):
            across, far = (side - 0.5) * wall.thickness, 8.0 * wall.thickness
            first = wall.line(max(wall.length - far, 0.0), wall.length + far, across)
            second = other.line(-far, min(far, other.length), across)
            met = min(shapely.get_parts(first.intersection(second)).tolist(), key=corner.distance)
            ends[index][side][1] = _place_of(wall, met, wall.length)
            ends[after][side][0] = _place_of(other, met, 0.0)
    return [[(low, high) for low, high in sides] for sides in ends]


def _place_of(wall: Curve, point: Point, near: float) -> float:
    axis = wall.axis
    if axis.arc is None:
        return axis.locate((point.x, point.y))[0]
    angle = math.atan2(point.y - axis.arc.center[1], point.x - axis.arc.center[0])
    place = axis.arc.turn * (angle - axis.arc.first) * axis.arc.radius
    around = math.tau * axis.arc.radius
    return place + around * round((near - place) / around)


def _ring(rng: random.Random, form: str, thickness: float) -> list[Curve]:
    width, depth = float(rng.randrange(6000, 14000, 100)), float(rng.randrange(5000, 10000, 100))
    if form == "round":
        radius = float(rng.randrange(2200, 6000, 100))
        ends = [(-radius, 0.0), (radius, 0.0)]
        return [Curve(ends[0], ends[1], 1.0, thickness), Curve(ends[1], ends[0], 1.0, thickness)]
    corners: list[tuple[Vec, float]] = []
    if form == "ring":
        count, size = rng.randint(3, 7), rng.uniform(4000, 9000)
        for index in range(count):
            angle = math.tau * (index + rng.uniform(-0.2, 0.2)) / count
            corner = (round(size * math.cos(angle)), round(size * math.sin(angle)))
            corners.append((corner, rng.choice([0.0, rng.uniform(-0.2, 0.55)])))
        corners[0] = (corners[0][0], rng.uniform(0.15, 0.5))
    elif form == "apse":
        # Half a circle, or a flatter arc, in place of one side.
        bulge = rng.choice([1.0, 1.0, rng.uniform(0.2, 0.8)])
        corners = [((0, 0), 0.0), ((width, 0), bulge), ((width, depth), 0.0), ((0, depth), 0.0)]
    elif form == "rounded":
        r = float(rng.randrange(800, 2300, 100))
        quarter = math.tan(math.pi / 8.0)
        for x, y, dx, dy in (
            (0, 0, 1, 0), (width, 0, 0, 1), (width, depth, -1, 0), (0, depth, 0, -1)
        ):  # fmt: skip
            if rng.random() < 0.6:
                corners.append(((x - dy * r, y + dx * r), quarter))
                corners.append(((x + dx * r, y + dy * r), 0.0))
            else:
                corners.append(((x, y), 0.0))
    else:
        corners = [((0, 0), 0.0), ((width, 0), 0.0), ((width, depth), 0.0), ((0, depth), 0.0)]
    result = []
    for (start, bulge), (end, _) in itertools.pairwise([*corners, corners[0]]):
        if math.dist(start, end) > 1.0:
            result.append(Curve(start, end, bulge, thickness))
    return result


def _partition(rng, plan: CurvedPlan, room: Polygon, thickness: float, curved: bool, taken):
    """A wall between two walls of the ring that leaves room for doors on both sides."""
    for _ in range(60):
        a, b = rng.sample(range(len(plan.walls)), 2)
        places = [plan.walls[i].length * rng.uniform(0.3, 0.7) for i in (a, b)]
        start, end = plan.walls[a].at(places[0]), plan.walls[b].at(places[1])
        bulge = rng.choice([-1, 1]) * rng.uniform(0.12, 0.45) if curved else 0.0
        wall = Curve(start, end, bulge, thickness, inner=True)
        middle = wall.line(300, wall.length - 300) if wall.length > 2500 else None
        if middle is None or not room.buffer(-250).contains(middle):
            continue
        steep = [
            abs(cross(plan.walls[i].axis.direction_at(place), wall.axis.direction_at(at)))
            for i, place, at in ((a, places[0], 0.0), (b, places[1], wall.length))
        ]
        if min(steep) < 0.6:
            continue
        for index, place in zip((a, b), places, strict=True):
            taken[index].append((place, 400.0))
        return wall
    return None


def _place_gaps(rng: random.Random, plan: CurvedPlan, taken) -> None:
    for index, wall in enumerate(plan.walls):
        kinds = ["door"] if wall.inner else ["door", "window", "window", "window", "opening"]
        for _ in range(1 if wall.length < 5000 else 2):
            if rng.random() < 0.25:
                continue
            kind = rng.choice(kinds)
            width = float(rng.choice([800, 900, 1000] if kind == "door" else [900, 1200, 1800]))
            margin = width / 2.0 + 550.0
            if wall.length < 2 * margin:
                continue
            place = round(rng.uniform(margin, wall.length - margin))
            if all(abs(place - other) > (width + size) / 2 + 250 for other, size in taken[index]):
                taken[index].append((place, width))
                plan.gaps.append(Gap(index, place, width, kind))


# --- Drawing ---

STYLES: dict[str, tuple[str, str, Style]] = {
    # Faces, windows and names.
    "lines and arcs": ("lines", "arcs", Style()),
    "polylines": ("outline", "polyline", Style(layers="german", unit="m")),
    "hatched, turned": ("hatched", "arcs", Style(layers="plain", rotation=31.0, unit="cm")),
    "only filled": ("filled", "arcs", Style(layers="spanish")),
    "wide polylines": ("wide", "arcs", Style(layers="plain", unit="in")),
    "short lines": ("chords", "chords", Style(layers="plain", doors="loose")),
    "one layer": ("lines", "arcs", Style(layers="zero")),
    "one layer, loose": ("lines", "polyline", Style(layers="zero", doors="loose", unit="m")),
    "single lines": ("single", "arcs", Style(layers="plain", doors="loose")),
}


@dataclass(frozen=True)
class Piece:
    wall: Curve
    low: float
    high: float
    across: float

    @property
    def ends(self) -> tuple[Vec, Vec]:
        return self.wall.at(self.low, self.across), self.wall.at(self.high, self.across)

    @property
    def bulge(self) -> float:
        axis = self.wall.axis
        if not axis.arc:
            return 0.0
        return axis.arc.turn * math.tan((self.high - self.low) / axis.arc.radius / 4.0)


def faces(plan: CurvedPlan) -> list[Piece]:
    """The parts of both faces of each wall that are the edge of the solid."""
    result = []
    inner = [wall.area(0, wall.length, wall.thickness / 2.0) for wall in plan.walls if wall.inner]
    for index, wall in enumerate(plan.walls):
        for side in (0, 1):
            across = (side - 0.5) * wall.thickness
            low, high = (0.0, wall.length) if wall.inner else plan.reach[index][side]
            parts = [(low, high)]
            if wall.inner:
                parts = _inside(wall, across, low, high, plan.hole)
            elif side == 1:
                for shape in inner:
                    parts = subtract_all(parts, _inside(wall, across, low, high, shape))
            cuts = [
                (gap.position - gap.width / 2, gap.position + gap.width / 2)
                for gap in plan.gaps
                if gap.wall == index
            ]
            result += [Piece(wall, a, b, across) for a, b in subtract_all(parts, cuts)]
    return result


def subtract_all(parts, holes):
    return [piece for part in parts for piece in subtract(part, holes) if piece[1] - piece[0] > 0.5]


def _inside(wall: Curve, across: float, low: float, high: float, area: Polygon):
    """Which parts of a face lie in an area."""
    places = np.linspace(low, high, max(3, int((high - low) / 10.0)))
    shapely.prepare(area)
    within = shapely.contains_xy(area, *np.array([wall.at(p, across) for p in places]).T)

    def there(place: float) -> bool:
        return bool(shapely.contains_xy(area, *wall.at(place, across)))

    result = []
    for value, group in itertools.groupby(range(len(places)), key=lambda i: bool(within[i])):
        run = list(group)
        if value:
            a, b = float(places[run[0]]), float(places[run[-1]])
            if run[0]:
                a = _edge(there, a, places[run[0] - 1])
            if run[-1] + 1 < len(places):
                b = _edge(there, b, places[run[-1] + 1])
            result.append((a, b))
    return result


def _edge(there, inside: float, outside: float) -> float:
    for _ in range(25):
        middle = (inside + outside) / 2.0
        if there(middle):
            inside = middle
        else:
            outside = middle
    return inside


def _add(pen: Pen, piece: Piece, role: str, how: str = "arcs", width: float = 0.0) -> None:
    start, end = piece.ends
    if how == "chords" and piece.bulge:
        sweep = 4.0 * abs(math.atan(piece.bulge))
        count = max(2, math.ceil(sweep / math.radians(6.0)))
        places = [piece.low + (piece.high - piece.low) * i / count for i in range(count + 1)]
        for a, b in itertools.pairwise(piece.wall.at(place, piece.across) for place in places):
            pen.line(a, b, role)
    elif how == "polyline" or width:
        pen.space.add_lwpolyline(
            [(*pen.at(start), piece.bulge), (*pen.at(end), 0.0)],
            format="xyb",
            dxfattribs=pen.attribs(role) | {"const_width": width * pen.scale},
        )
    elif piece.bulge:
        arc = piece.wall.axis.arc
        assert arc
        angles = [
            math.degrees(math.atan2(y - arc.center[1], x - arc.center[0]))
            for x, y in ((start, end) if arc.turn > 0 else (end, start))
        ]
        pen.arc(arc.center, math.dist(start, arc.center), *angles, role)
    else:
        pen.line(start, end, role)


def draw(plan: CurvedPlan, name: str, seed: int):
    walls, windows, style = STYLES[name]
    doc = ezdxf.new("R2010")
    doc.header["$INSUNITS"] = INSUNITS[style.unit]
    pen = Pen(doc, style, random.Random(seed))
    for layer in pen.names.values():
        doc.layers.add(layer)
    if walls in ("wide", "single"):
        for index, wall in enumerate(plan.walls):
            for low, high in _between_gaps(plan, index):
                piece = Piece(wall, low, high, 0.0)
                _add(pen, piece, "wall", width=wall.thickness if walls == "wide" else 0.0)
    else:
        pieces = faces(plan)
        jambs = [
            (plan.walls[gap.wall], gap.position + side * gap.width / 2)
            for gap in plan.gaps
            for side in (-1, 1)
        ]
        if walls in ("hatched", "filled"):
            for part in shapely.get_parts(plan.solid):
                pen.hatch(part.simplify(0.3), "fill", "SOLID" if walls == "filled" else "ANSI31")
        if walls == "outline":
            _outlines(pen, pieces, jambs)
        elif walls != "filled":
            for piece in pieces:
                _add(pen, piece, "wall", "chords" if walls == "chords" else "arcs")
            for wall, place in jambs:
                half = wall.thickness / 2
                pen.line(wall.at(place, -half), wall.at(place, half), "wall")
    for gap in plan.gaps:
        wall = plan.walls[gap.wall]
        low, high = gap.position - gap.width / 2, gap.position + gap.width / 2
        if gap.kind == "window":
            half = wall.thickness / 2
            for across in (-half, 0.0, half):
                _add(pen, Piece(wall, low, high, across), "window", windows)
        elif gap.kind == "door":
            _draw_door(pen, wall, low, high)
    return doc


def _between_gaps(plan: CurvedPlan, index: int) -> list[tuple[float, float]]:
    cuts = sorted(
        (gap.position - gap.width / 2, gap.position + gap.width / 2)
        for gap in plan.gaps
        if gap.wall == index
    )
    places = [0.0, *(place for cut in cuts for place in cut), plan.walls[index].length]
    return list(zip(places[::2], places[1::2], strict=True))


def _outlines(pen: Pen, pieces: list[Piece], jambs: list[tuple[Curve, float]]) -> None:
    """Closed polylines around everything that is wall."""
    sides = [(*piece.ends, piece.bulge) for piece in pieces]
    sides += [(w.at(at, -w.thickness / 2), w.at(at, w.thickness / 2), 0.0) for w, at in jambs]

    def key(point: Vec) -> Vec:
        return round(point[0] / 2.0), round(point[1] / 2.0)

    def near(point: Vec) -> list[tuple[int, int]]:
        x, y = key(point)
        return [
            entry
            for dx in (-1, 0, 1)
            for dy in (-1, 0, 1)
            for entry in ends.get((x + dx, y + dy), [])
            if math.dist(sides[entry[0]][entry[1]], point) < 2.0
        ]

    ends: dict[Vec, list[tuple[int, int]]] = defaultdict(list)
    for index, side in enumerate(sides):
        for end in (0, 1):
            ends[key(side[end])].append((index, end))
    left = set(range(len(sides)))
    while left:
        index, end = min(left), 0
        loop = []
        while index in left:
            left.remove(index)
            bulge = sides[index][2] if end == 0 else -sides[index][2]
            loop.append((*pen.at(sides[index][end]), bulge))
            ways = [entry for entry in near(sides[index][1 - end]) if entry[0] in left]
            if not ways:
                break
            index, end = ways[0]
        pen.space.add_lwpolyline(loop, format="xyb", close=True, dxfattribs=pen.attribs("wall"))


def _draw_door(pen: Pen, wall: Curve, low: float, high: float) -> None:
    hinge, latch = wall.at(low), wall.at(high)
    radius = math.dist(hinge, latch)
    angle = math.degrees(math.atan2(latch[1] - hinge[1], latch[0] - hinge[0]))
    if pen.style.doors == "block":
        name = DOOR_BLOCKS.get(pen.style.layers, "Door")
        block = pen.block(name)
        if block is not None:
            size = 1000 * pen.scale
            block.add_line((0, 0), (0, size))
            block.add_arc((0, 0), size, 0, 90)
        pen.insert(name, hinge, angle, "door", xscale=radius / 1000, yscale=radius / 1000)
        return
    turned = math.radians(angle + 90.0)
    tip = (hinge[0] + radius * math.cos(turned), hinge[1] + radius * math.sin(turned))
    pen.line(hinge, tip, "door")
    pen.arc(hinge, radius, angle, angle + 90.0, "door")


# --- Scoring ---


@dataclass
class Result:
    straight: Tally = field(default_factory=Tally)
    curved: Tally = field(default_factory=Tally)
    openings: Tally = field(default_factory=Tally)
    rooms: Tally = field(default_factory=Tally)
    #: Largest distance between the true centre line and the one that was found, in millimetres.
    off: list[float] = field(default_factory=list)


def score(plan: CurvedPlan, style: Style, found: m.DetectionResult) -> Result:
    mm = MM_PER_UNIT[found.model.unit]
    angle = math.radians(-style.rotation)
    cos, sin = math.cos(angle), math.sin(angle)

    def back(point: Vec) -> Vec:
        x, y = point[0] * mm, point[1] * mm
        return x * cos - y * sin, x * sin + y * cos

    walls = [
        Curve(back(wall.start), back(wall.end), wall.bulge, (wall.thickness or 0.0) * mm)
        for wall in found.model.walls
    ]
    result = Result()
    for truth in plan.walls:
        tally = result.curved if truth.bulge else result.straight
        for place in _places(truth):
            tally.expected += 1
            away = _covered(truth, place, walls)
            if away is not None:
                tally.found += 1
                result.off.append(away)
    for wall in walls:
        tally = result.curved if wall.bulge else result.straight
        for place in _places(wall):
            tally.detected += 1
            tally.right += _covered(wall, place, plan.walls) is not None
    index = {wall.id: number for number, wall in enumerate(found.model.walls)}
    placed = [
        (item.kind, walls[index[item.wall_id]].at(item.position * mm), item.width * mm)
        for item in found.model.openings
    ]
    result.openings.expected, result.openings.detected = len(plan.gaps), len(placed)
    for gap in plan.gaps:
        middle = plan.walls[gap.wall].at(gap.position)
        for item in placed:
            kind, place, width = item
            if kind == gap.kind and math.dist(place, middle) < 30 and abs(width - gap.width) < 40:
                placed.remove(item)
                result.openings.found += 1
                result.openings.right += 1
                break
    result.rooms.expected, result.rooms.detected = plan.rooms, len(found.resolution.rooms)
    result.rooms.found = result.rooms.right = min(plan.rooms, len(found.resolution.rooms))
    return result


def _places(wall: Curve) -> list[float]:
    count = max(1, round(wall.length / 100.0))
    return [wall.length * (i + 0.5) / count for i in range(count)]


def _covered(wall: Curve, place: float, others: list[Curve]) -> float | None:
    point, best = wall.at(place), None
    for other in others:
        if other.thickness and wall.thickness and abs(other.thickness - wall.thickness) > 5.0:
            continue
        along, across = other.axis.locate(point)
        if abs(across) > 10.0 or not -30.0 <= along <= other.length + 30.0:
            continue
        turn = cross(wall.axis.direction_at(place), other.axis.direction_at(along))
        if abs(turn) <= 0.03 and (best is None or abs(across) < best):
            best = abs(across)
    return best


def run(name: str, seed: int) -> tuple[str, int, Result]:
    plan, style = random_curved_plan(seed), STYLES[name][2]
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "plan.dxf"
        path.write_bytes(dxf_bytes(draw(plan, name, seed)))
        drawing = parse_drawing(path, ParseOptions())
    found = detect(drawing, m.DetectionOptions(unit=style.unit))
    return name, seed, score(plan, style, found)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--plans", type=int, default=50)
    parser.add_argument("--first", type=int, default=1)
    parser.add_argument("--only", choices=STYLES, metavar="STYLE")
    parser.add_argument("--failures", action="store_true", help="list the plans with mistakes")
    options = parser.parse_args()
    seeds = range(options.first, options.first + options.plans)
    names = [name for name in STYLES if options.only in (None, name)]
    jobs = [(name, seed) for name in names for seed in seeds]
    parts = ("straight", "curved", "openings", "rooms")
    totals = {name: Result() for name in [*names, "all"]}
    with ProcessPoolExecutor(os.cpu_count()) as pool:
        for name, seed, result in pool.map(run, *zip(*jobs, strict=True), chunksize=4):
            for title in (name, "all"):
                for part in parts:
                    tally = getattr(totals[title], part)
                    tally += getattr(result, part)
                totals[title].off += result.off
            wrong = [
                f"{part} {tally.found:g}/{tally.expected:g} {tally.right:g}/{tally.detected:g}"
                for part in parts
                if min((tally := getattr(result, part)).recall, tally.precision) < 0.995
            ]
            if options.failures and wrong:
                print(f"{name} #{seed} {FORMS[seed % len(FORMS)]}: " + ", ".join(wrong))
    print(
        f"{'recall / precision in %':24}" + "".join(f"{part:>14}" for part in parts) + "   off mm"
    )
    for title, result in totals.items():
        cells = "".join(
            f"{100 * getattr(result, part).recall:7.1f}/{100 * getattr(result, part).precision:5.1f} "
            for part in parts
        )
        print(f"{title:24}{cells}{max(result.off, default=0.0):8.2f}")


if __name__ == "__main__":
    main()
