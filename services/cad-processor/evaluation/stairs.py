"""Random stairs with a known answer, drawn in the ways people draw them.

`uv run python -m evaluation.stairs` counts how often flights, landings and the direction are
found. A wrong direction is worse than none, because nobody asks the user about it.
"""

import argparse
import math
import random
import tempfile
from collections import Counter, defaultdict
from dataclasses import dataclass, replace
from pathlib import Path

import ezdxf
from ezdxf.math import Vec2
from shapely import Polygon, box

from app.detection.detect import detect
from app.geometry.axis import Axis, Vec
from app.pipeline import parse_drawing
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT
from evaluation.draw import INSUNITS, Pen, Style

FORMS = ("straight", "landing", "corner", "turn", "three")
#: An arrow that points up, with or without a text; one that points down; one from each end; ...
SIGNS = ("arrow", "up", "down", "both", "text", "numbers", "none")
HEADS = ("open", "filled", "taper", "leader", "block")


@dataclass(frozen=True)
class StairCase:
    #: From the bottom to the top, in millimetres.
    flights: list[tuple[Axis, int]]
    landings: list[Polygon]
    form: str
    sign: str
    head: str
    #: Step lines of both flights in one go, with a line between them.
    joined: bool
    #: The edge of the landing is drawn from one side of the stair to the other.
    shared: bool
    sides: bool
    named: bool
    window: bool
    style: Style

    @property
    def way(self) -> list[Vec]:
        """The line that one walks from the bottom to the top."""
        points = [self.flights[0][0].at(150.0)]
        for (axis, _), landing, (after, _) in zip(
            self.flights, self.landings, self.flights[1:], strict=False
        ):
            if self.form == "landing":
                continue
            turn = landing.centroid.coords[0]
            along = axis.locate(turn)[0]
            before = after.locate(turn)[0]
            points += [axis.at(along), after.at(before)]
        last = self.flights[-1][0]
        return [*points, last.at(last.length - 150.0)]


def random_case(seed: int) -> StairCase:
    rng = random.Random(seed)
    form = FORMS[seed % len(FORMS)]
    width, tread = float(rng.randrange(800, 1500, 50)), float(rng.choice([250, 270, 280, 300]))
    count = [rng.randint(5, 12) for _ in range(3)]
    gap = float(rng.choice([0, 0, 50, 100, 200]))
    first = _flight((width / 2, 0.0), (0.0, 1.0), width, tread, count[0])
    top = first.length
    if form == "straight":
        count[0] += 5
        flights = [(_flight((width / 2, 0.0), (0.0, 1.0), width, tread, count[0]), count[0])]
        landings = []
    elif form == "landing":
        deep = float(rng.randrange(900, 1600, 100))
        second = _flight((width / 2, top + deep), (0.0, 1.0), width, tread, count[1])
        flights = [(first, count[0]), (second, count[1])]
        landings = [box(0, top, width, top + deep)]
    elif form == "corner":
        second = _flight((width, top + width / 2), (1.0, 0.0), width, tread, count[1])
        flights = [(first, count[0]), (second, count[1])]
        landings = [box(0, top, width, top + width)]
    elif form == "turn":
        # Often one flight is longer than the other, at its lower or upper end.
        count[1] = count[0] + rng.choice([0, 0, 0, 1, 2, -2])
        deep = width * rng.choice([1.0, 1.0, 1.1, 1.3])
        middle = width * 1.5 + gap
        second = _flight((middle, top), (0.0, -1.0), width, tread, count[1])
        flights = [(first, count[0]), (second, count[1])]
        landings = [box(0, top, 2 * width + gap, top + deep)]
    else:
        across = _flight((width, top + width / 2), (1.0, 0.0), width, tread, count[1])
        x = width + across.length
        third = _flight((x + width / 2, top), (0.0, -1.0), width, tread, count[0])
        flights = [(first, count[0]), (across, count[1]), (third, count[0])]
        landings = [box(0, top, width, top + width), box(x, top, x + width, top + width)]
    if rng.random() < 0.5:
        flights = [(_mirrored(axis), risers) for axis, risers in flights]
        landings = [Polygon([(-x, y) for x, y in shape.exterior.coords]) for shape in landings]
    signs = SIGNS if form in ("corner", "turn", "three") else [s for s in SIGNS if s != "both"]
    joined = form == "turn" and count[0] == count[1] and rng.random() < 0.25
    return StairCase(
        flights,
        landings,
        form,
        sign=rng.choice(signs),
        head=rng.choice(HEADS),
        joined=joined,
        shared=form == "turn" and not joined and rng.random() < 0.4,
        sides=rng.random() < 0.6,
        named=rng.random() < 0.75,
        window=rng.random() < 0.3,
        style=Style(
            unit=rng.choice(["mm", "mm", "cm", "m", "in", "ft"]),
            rotation=rng.choice([0.0, 0.0, 90.0, 180.0, 270.0, rng.uniform(0, 360)]),
            offset=(rng.choice([0.0, 4.5e8]), 0.0),
        ),
    )


def _flight(start: Vec, direction: Vec, width: float, tread: float, risers: int) -> Axis:
    length = tread * (risers - 1)
    end = (start[0] + direction[0] * length, start[1] + direction[1] * length)
    return Axis(start, end, width / 2)


def _mirrored(axis: Axis) -> Axis:
    return Axis((-axis.start[0], axis.start[1]), (-axis.end[0], axis.end[1]), axis.half)


# --- Drawing ---


def draw_case(case: StairCase) -> ezdxf.document.Drawing:
    doc = ezdxf.new("R2010", setup=True)
    doc.header["$INSUNITS"] = INSUNITS[case.style.unit]
    pen = Pen(doc, case.style, random.Random(0))
    if not case.named:
        pen.names = pen.names | {"stair": "X-77", "text": "X-78"}
    _walls(case, pen)
    if case.joined:
        (first, risers), (second, _) = case.flights
        low, high = -first.half, first.locate(second.at(0.0))[1]
        low, high = (low, high + first.half) if high > 0 else (high - first.half, -low)
        for step in range(risers):
            along = first.length * step / (risers - 1)
            pen.line(first.at(along, low), first.at(along, high), "stair")
        near = math.copysign(first.half, high + low)
        far = first.locate(second.at(0.0))[1] - near
        for place in {near, far}:
            pen.line(first.at(0.0, place), first.at(first.length, place), "stair")
    else:
        for index, (axis, risers) in enumerate(case.flights):
            _steps(case, index, axis, risers, pen)
    if case.shared:
        (first, _), (second, _) = case.flights
        across = first.locate(second.at(0.0))[1]
        side = math.copysign(first.half, across)
        pen.line(first.at(first.length, -side), first.at(first.length, across + side), "stair")
    _signs(case, pen)
    return doc


def _steps(case: StairCase, index: int, axis: Axis, risers: int, pen: Pen) -> None:
    for step in range(risers):
        if case.shared and step == (0 if index else risers - 1):
            continue
        along = axis.length * step / (risers - 1)
        pen.line(axis.at(along, -axis.half), axis.at(along, axis.half), "stair")
    if case.sides:
        for side in (-axis.half, axis.half):
            pen.line(axis.at(0.0, side), axis.at(axis.length, side), "stair")


def _walls(case: StairCase, pen: Pen) -> None:
    """A room with the stair at its walls, and a door where one gets in."""
    shapes = [axis.quad() for axis, _ in case.flights] + case.landings
    bounds = [shape.bounds for shape in shapes]
    x0, y0 = min(b[0] for b in bounds), min(b[1] for b in bounds) - 1500.0
    x1, y1 = max(b[2] for b in bounds), max(b[3] for b in bounds)
    if case.form in ("straight", "landing"):
        y1 += 1500.0
        x1 += 1200.0
    if case.form == "corner":
        # The upper end leads out of the room.
        x1 += 1300.0
    t = 200.0
    inner = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    outer = [(x0 - t, y0 - t), (x1 + t, y0 - t), (x1 + t, y1 + t), (x0 - t, y1 + t)]
    middle, half = (x0 + x1) / 2, 450.0
    for ring in (inner, outer):
        for index in range(4):
            start, end = ring[index], ring[(index + 1) % 4]
            opened = index == 0 or (index == 2 and case.window)
            if not opened:
                pen.line(start, end, "wall")
                continue
            low, high = (middle - half, middle + half)
            if start[0] > end[0]:
                low, high = high, low
            pen.line(start, (low, start[1]), "wall")
            pen.line((high, start[1]), end, "wall")
    for x in (middle - half, middle + half):
        pen.line((x, y0), (x, y0 - t), "wall")
        if case.window:
            pen.line((x, y1), (x, y1 + t), "wall")


def _signs(case: StairCase, pen: Pen) -> None:
    way = case.way
    bottom, top = case.flights[0][0], case.flights[-1][0]
    if case.sign in ("arrow", "up"):
        _arrow(case, way, pen)
    if case.sign == "down":
        _arrow(case, way[::-1], pen)
        pen.text("DN", top.at(top.length + 250.0), 150, "text")
    if case.sign in ("up", "text"):
        word = "UP" if case.style.unit != "cm" else "AUF"
        pen.text(word, bottom.at(-250.0), 150, "text")
    if case.sign == "both":
        _arrow(case, [bottom.at(150.0), bottom.at(bottom.length - 100.0)], pen)
        pen.text("UP", bottom.at(-250.0), 150, "text")
        _arrow(case, [top.at(top.length - 150.0), top.at(100.0)], pen)
        pen.text("DN", top.at(top.length + 250.0), 150, "text")
    if case.sign == "numbers":
        number = 0
        for axis, risers in case.flights:
            tread = axis.length / (risers - 1)
            for step in range(risers - 1):
                number += 1
                pen.text(str(number), axis.at((step + 0.5) * tread, 0.3 * axis.half), 90, "text")
            number += 1


def _arrow(case: StairCase, points: list[Vec], pen: Pen) -> None:
    axis = Axis(points[-2], points[-1], 0.0)
    size = 200.0
    base = axis.length - size
    left, right, tip = axis.at(base, 60.0), axis.at(base, -60.0), points[-1]
    if case.head == "leader":
        scale = pen.scale
        pen.space.add_leader(
            [Vec2(pen.at(point)) for point in reversed(points)],
            dimstyle="Standard",
            override={"dimasz": size * scale, "dimscale": 1.0},
            dxfattribs=pen.attribs("stair"),
        )
        return
    if case.head == "taper":
        rows = [(*pen.at(point), 0.0, 0.0) for point in points[:-1]]
        rows += [(*pen.at(axis.at(base)), 120.0 * pen.scale, 0.0), (*pen.at(tip), 0.0, 0.0)]
        pen.space.add_lwpolyline(rows, format="xyse", dxfattribs=pen.attribs("stair"))
        return
    if case.head == "open":
        pen.polyline(points, "stair")
        pen.line(tip, left, "stair")
        pen.line(tip, right, "stair")
        return
    pen.polyline([*points[:-1], axis.at(base)], "stair")
    if case.head == "filled":
        pen.hatch(Polygon([left, right, tip]), "stair")
        return
    head = pen.block("ARROW")
    if head is not None:
        s = pen.scale
        head.add_solid([(0, 0), (-size * s, 60 * s), (-size * s, -60 * s)])
    angle = math.degrees(math.atan2(axis.direction[1], axis.direction[0]))
    pen.insert("ARROW", tip, angle, "stair")


# --- Score ---


def judge(case: StairCase, model: m.BuildingModel) -> dict[str, str]:
    """right, wrong or missing for each question."""
    mm = MM_PER_UNIT[model.unit]
    turn = math.radians(-case.style.rotation)

    def at(point: Vec) -> Vec:
        x, y = point[0] * mm - case.style.offset[0], point[1] * mm - case.style.offset[1]
        return (x * math.cos(turn) - y * math.sin(turn), x * math.sin(turn) + y * math.cos(turn))

    if len(model.stairs) != 1:
        return {"form": "missing" if not model.stairs else "wrong"}
    stair = model.stairs[0]
    found = [
        (Axis(at(flight.start), at(flight.end), flight.width * mm / 2), flight.risers)
        for flight in stair.flights
    ]
    landings = [Polygon([at(point) for point in outline]) for outline in stair.landings]
    turned = [(Axis(axis.end, axis.start, axis.half), risers) for axis, risers in found[::-1]]
    result = {"form": "wrong"}
    for order, places, up in (
        (found, landings, "forward"),
        (turned, landings[::-1], "backward"),
    ):
        if not _same(order, case.flights):
            continue
        result["form"] = "right"
        fits = all(
            place.symmetric_difference(true).area < 0.05 * true.area
            for place, true in zip(places, case.landings, strict=True)
        )
        if case.landings:
            result["landing"] = "right" if fits else "wrong"
        result["direction"] = (
            "missing" if stair.up is None else "right" if stair.up == up else "wrong"
        )
    return result


def _same(found: list[tuple[Axis, int | None]], true: list[tuple[Axis, int]]) -> bool:
    return len(found) == len(true) and all(
        risers == count
        and math.dist(axis.start, other.start) < 30.0
        and math.dist(axis.end, other.end) < 30.0
        and abs(axis.half - other.half) < 15.0
        for (axis, risers), (other, count) in zip(found, true, strict=True)
    )


def detect_case(case: StairCase, folder: Path) -> m.DetectionResult:
    path = folder / "stair.dxf"
    draw_case(case).saveas(path)
    drawing = parse_drawing(path)
    return detect(drawing, m.DetectionOptions(unit=case.style.unit))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--first", type=int, default=0)
    parser.add_argument("--count", type=int, default=300)
    parser.add_argument("--show", action="store_true", help="list everything that is not right")
    options = parser.parse_args()
    totals: dict[str, Counter] = defaultdict(Counter)
    by_sign: dict[str, Counter] = defaultdict(Counter)
    by_form: dict[str, Counter] = defaultdict(Counter)
    with tempfile.TemporaryDirectory() as folder:
        for seed in range(options.first, options.first + options.count):
            case = random_case(seed)
            result = judge(case, detect_case(case, Path(folder)).model)
            for question, answer in result.items():
                totals[question][answer] += 1
            by_form[case.form][result["form"]] += 1
            by_sign[case.sign][result.get("direction", "no form")] += 1
            if options.show and any(answer != "right" for answer in result.values()):
                hidden = replace(case, flights=[], landings=[])
                print(seed, result, hidden)
    for title, table in (("", totals), ("form", by_form), ("direction", by_sign)):
        for name, counts in table.items():
            print(f"{title:10}{name:12}", dict(counts.most_common()))


if __name__ == "__main__":
    main()
