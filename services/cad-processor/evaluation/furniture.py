"""Random furniture with known answers, drawn in the ways people draw it.

`uv run python -m evaluation.furniture` counts how often a piece is found with its outline, what
it is, and which way it faces. A wrong kind or front is worse than none: nobody asks about it.
"""

import argparse
import math
import random
import tempfile
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path

import ezdxf
import numpy as np
import shapely
from ezdxf.math import Matrix44, Vec2
from shapely import Point, Polygon, box

from app.detection.detect import detect
from app.geometry.axis import Vec
from app.geometry.shapes import shape_polygon
from app.pipeline import parse_drawing
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT
from evaluation.draw import INSUNITS

#: Names of blocks. The first list is what most libraries use.
NAMES: dict[str, list[str]] = {
    "bed": ["BED_DOUBLE", "Bed-Queen", "Bett 180x200", "CAMA_MATRIMONIAL", "Lit double", "LETTO"],
    "sofa": ["SOFA", "Couch 3-Seat", "SOFA-2P", "Canapé", "Divano 3 posti", "ARMCHAIR"],
    "chair": ["CHAIR", "Office Chair", "Stuhl", "SILLA", "Chaise", "Silla de escritorio"],
    "table": ["TABLE", "Coffee Table", "DESK", "Schreibtisch", "MESA DE CENTRO", "Tavolo"],
    "cabinet": ["WARDROBE", "Kleiderschrank", "ARMARIO", "CABINET_600", "Bookshelf", "Placard-X"],
    "counter": ["COUNTER", "KITCHEN", "Worktop", "Encimera", "Kitchen counter", "Küche"],
    "appliance": ["FRIDGE", "STOVE-4", "Kühlschrank", "LAVADORA", "Washer", "Herd"],
    "toilet": ["WC", "TOILET-2D", "Inodoro", "WC wall", "Toilette", "UP_WC_01"],
    "basin": ["SINK", "Washbasin", "Waschtisch", "LAVABO", "Lavatory-600", "Kitchen Sink"],
    "bathtub": ["BATHTUB", "BATH_1700", "Badewanne", "BAÑERA", "Baignoire", "TUB"],
    "shower": ["SHOWER", "Dusche 90x90", "DUCHA", "Douche", "SHOWER_TRAY", "Doccia"],
}
#: What people mean by a name, for those above that are not in any dictionary of ours.
SET_NAMES = ["TABLE_6CHAIRS", "Dining table with chairs", "MESA CON SILLAS", "Tisch + Stühle"]
#: Lines that end at the walls of the room, which closes them.
BUILT_IN = ("counter", "cabinet")
#: block, cryptic (a block that is named F12), polylines, lines, nested (a block in a block)
WAYS = ("block", "block", "cryptic", "polylines", "lines", "nested")


@dataclass
class TruePiece:
    kind: str
    outline: Polygon
    #: None: the symbol does not show it.
    front: float | None


@dataclass
class Symbol:
    """Seen from the front, which is at the bottom: straight lines, arcs, ellipses, circles."""

    form: str
    pieces: list[TruePiece] = field(default_factory=list)
    #: Points and bulges; closed or not.
    lines: list[tuple[list[tuple[float, float, float]], bool]] = field(default_factory=list)
    circles: list[tuple[Vec, float]] = field(default_factory=list)
    ellipses: list[tuple[Vec, Vec, float]] = field(default_factory=list)

    def add(self, points, closed: bool = True) -> None:
        self.lines.append(([(*point, 0.0)[:3] for point in points], closed))

    def rect(self, x0: float, y0: float, x1: float, y1: float, round_by: float = 0.0) -> None:
        if not round_by:
            self.add([(x0, y0), (x1, y0), (x1, y1), (x0, y1)])
            return
        r, bulge = round_by, math.tan(math.pi / 8)
        self.add(
            [
                (x0 + r, y0), (x1 - r, y0, bulge), (x1, y0 + r), (x1, y1 - r, bulge),
                (x1 - r, y1), (x0 + r, y1, bulge), (x0, y1 - r), (x0, y0 + r, bulge),
            ]
        )  # fmt: skip


def _rounded(x0: float, y0: float, x1: float, y1: float, r: float) -> Polygon:
    return box(x0 + r, y0 + r, x1 - r, y1 - r).buffer(r) if r else box(x0, y0, x1, y1)


def _bed(rng: random.Random) -> Symbol:
    w, d = rng.choice([900, 1000, 1400, 1600, 1800]), rng.choice([2000, 2050, 2100])
    form = rng.choice(["pillows", "round pillows", "fold", "frame", "headboard", "bare"])
    symbol = Symbol(f"bed: {form}")
    symbol.rect(0, 0, w, d)
    outline = box(0, 0, w, d)
    if form != "bare":
        count = 1 if w <= 1000 else 2
        wide = w / count - 160
        for index in range(count):
            left = w / count * index + 80
            r = 60 if form == "round pillows" else 0
            symbol.rect(left, d - 480, left + wide, d - 90, r)
    if form == "fold":
        symbol.add([(0, d - 620), (w, d - 620)], False)
        symbol.add([(0, d - 850), (w, d - 850)], False)
    if form == "frame":
        symbol.rect(40, 40, w - 40, d - 40)
    if form == "headboard":
        symbol.rect(-30, d, w + 30, d + 60)
        outline = shapely.union_all([outline, box(-30, d, w + 30, d + 60)])
    symbol.pieces.append(TruePiece("bed", outline, None if form == "bare" else 270.0))
    return symbol


def _sofa(rng: random.Random) -> Symbol:
    w, d = rng.choice([850, 1500, 1900, 2200, 2600]), rng.choice([800, 850, 900, 950])
    form = rng.choice(["back", "arms", "parts", "round", "cushions"])
    symbol = Symbol(f"sofa: {form}")
    outline = box(0, 0, w, d)
    if form == "parts":
        symbol.rect(0, d - 220, w, d)
        symbol.rect(0, 0, 180, d - 220)
        symbol.rect(w - 180, 0, w, d - 220)
        seats = 1 if w < 1000 else 2 if w < 2000 else 3
        size = (w - 360) / seats
        for index in range(seats):
            symbol.rect(180 + index * size, 0, 180 + (index + 1) * size, d - 220)
    elif form == "round":
        symbol.rect(0, 0, w, d, 90)
        symbol.add([(0, d - 230), (w, d - 230)], False)
        outline = _rounded(0, 0, w, d, 90)
    else:
        symbol.rect(0, 0, w, d)
        if form == "back":
            symbol.add([(0, d - 230), (w, d - 230)], False)
        else:
            symbol.add([(170, 0), (170, d - 230), (w - 170, d - 230), (w - 170, 0)], False)
        if form == "cushions" and w > 1000:
            symbol.add([(w / 2, 0), (w / 2, d - 230)], False)
            symbol.add([(170, 60), (w - 170, 60)], False)
    symbol.pieces.append(TruePiece("sofa", outline, 270.0))
    return symbol


def _chair(rng: random.Random) -> Symbol:
    w = d = rng.choice([420, 450, 500, 550])
    form = rng.choice(["line", "bar", "curved", "round", "gap"])
    symbol = Symbol(f"chair: {form}")
    front: float | None = 270.0
    if form == "round":
        symbol.circles.append(((w / 2, w / 2), w / 2))
        outline, front = Point(w / 2, w / 2).buffer(w / 2), None
    elif form in ("bar", "gap"):
        away = 15 if form == "gap" else 0
        symbol.rect(0, 0, w, d)
        symbol.rect(0, d + away, w, d + away + 50)
        outline = box(0, 0, w, d + away + 50)
    elif form == "curved":
        # The back bends outwards.
        symbol.add([(0, 0), (w, 0), (w, d, 0.35), (0, d)])
        symbol.add([(0, d - 60), (w, d - 60)], False)
        outline = _bulged([(0, 0), (w, 0), (w, d, 0.35), (0, d)])
    else:
        symbol.rect(0, 0, w, d)
        symbol.add([(0, d - 60), (w, d - 60)], False)
        outline = box(0, 0, w, d)
    symbol.pieces.append(TruePiece("chair", outline, front))
    return symbol


def _bulged(points) -> Polygon:
    path = ezdxf.path.from_vertices([(0, 0)])
    line = (
        ezdxf.new()
        .modelspace()
        .add_lwpolyline([(*point, 0.0)[:3] for point in points], format="xyb", close=True)
    )
    path = ezdxf.path.make_path(line)
    return Polygon([(point.x, point.y) for point in path.flattening(0.5)])


def _table(rng: random.Random) -> Symbol:
    w, d = rng.choice([700, 1200, 1400, 1800, 2000]), rng.choice([600, 700, 800, 900])
    form = rng.choice(["plain", "round", "oval", "edge", "set", "tucked"])
    symbol = Symbol(f"table: {form}")
    if form == "round":
        symbol.circles.append(((0, 0), d / 2))
        outline = Point(0, 0).buffer(d / 2)
    elif form == "oval":
        symbol.ellipses.append(((0, 0), (w / 2, 0), min(1.0, 0.8 * d / w)))
        ratio = min(1.0, 0.8 * d / w)
        outline = shapely.affinity.scale(Point(0, 0).buffer(w / 2, 32), 1.0, ratio)
    else:
        symbol.rect(0, 0, w, d)
        outline = box(0, 0, w, d)
        if form == "edge":
            symbol.rect(30, 30, w - 30, d - 30)
    symbol.pieces.append(TruePiece("table", outline, None))
    if form in ("set", "tucked"):
        size, count = 450, max(1, int(w // 650))
        for index in range(count):
            x = w * (index + 0.5) / count - size / 2
            if form == "set":
                spots = [(x, d + 80, x + size, d + 80 + size), (x, -80 - size, x + size, -80)]
            else:
                spots = [(x, d, x + size, d + 250), (x, -250, x + size, 0)]
            for index_y, (x0, y0, x1, y1) in enumerate(spots):
                far, near = (y1, y0) if index_y == 0 else (y0, y1)
                back = far - math.copysign(60, far - near)
                if form == "set":
                    symbol.rect(x0, y0, x1, y1)
                else:
                    symbol.add([(x0, near), (x0, far), (x1, far), (x1, near)], False)
                symbol.add([(x0, back), (x1, back)], False)
                front = 270.0 if index_y == 0 else 90.0
                symbol.pieces.append(TruePiece("chair", box(x0, y0, x1, y1), front))
    return symbol


def _cabinet(rng: random.Random) -> Symbol:
    w, d = rng.choice([600, 1000, 1500, 2000, 2400]), rng.choice([300, 400, 580, 600])
    form = rng.choice(["plain", "cross", "doors", "rail"])
    symbol = Symbol(f"cabinet: {form}")
    symbol.rect(0, 0, w, d)
    if form == "cross":
        symbol.add([(0, 0), (w, d)], False)
        symbol.add([(0, d), (w, 0)], False)
    if form == "rail":
        symbol.add([(0, d / 2), (w, d / 2)], False)
        for index in range(1, int(w // 120)):
            symbol.add([(index * 120, d * 0.2), (index * 120 + 20, d * 0.8)], False)
    if form == "doors":
        leaf = min(w / 2, 500)
        for x, side in ((0, 1), (w, -1)):
            symbol.add([(x, 0), (x, -leaf)], False)
            bulge = side * math.tan(math.pi / 8)
            symbol.add([(x, -leaf, bulge), (x + side * leaf, 0)], False)
    symbol.pieces.append(TruePiece("cabinet", box(0, 0, w, d), None))
    return symbol


def _counter(rng: random.Random) -> Symbol:
    w, d, side = rng.choice([1800, 2400, 3000]), 600, rng.choice([1200, 1800, 2200])
    form = rng.choice(["straight", "corner", "edge"])
    symbol = Symbol(f"counter: {form}")
    points = [(0, 0), (w, 0), (w, d), (0, d)]
    if form == "corner":
        points = [(0, d - side), (d, d - side), (d, 0), (w, 0), (w, d), (0, d)]
    symbol.add(points)
    if form == "edge":
        symbol.add([(0, 20), (w, 20)], False)
    symbol.pieces.append(TruePiece("counter", Polygon(points), None))
    return symbol


def _appliance(rng: random.Random) -> Symbol:
    form = rng.choice(["stove", "fridge", "washer"])
    symbol = Symbol(f"appliance: {form}")
    symbol.rect(0, 0, 600, 600)
    if form == "stove":
        symbol.circles += [((x, y), 80) for x in (160, 440) for y in (160, 440)]
    elif form == "washer":
        symbol.circles.append(((300, 300), 200))
    else:
        symbol.add([(0, 0), (0, -580)], False)
        symbol.add([(0, -580, math.tan(math.pi / 8)), (580, 0)], False)
    symbol.pieces.append(TruePiece("appliance", box(0, 0, 600, 600), None))
    return symbol


def _toilet(rng: random.Random) -> Symbol:
    form = rng.choice(["ellipse", "polyline", "gap", "hung", "seat"])
    symbol = Symbol(f"toilet: {form}")
    if form in ("ellipse", "gap", "seat"):
        away = 20 if form == "gap" else -20
        center = (200, 520 - 260 - away)
        symbol.rect(0, 520, 400, 700)
        symbol.ellipses.append((center, (0, 260), 0.7))
        bowl = shapely.affinity.scale(Point(center).buffer(260, 32), 0.7, 1.0, origin=center)
        if form == "seat":
            symbol.ellipses.append((center, (0, 200), 0.65))
        outline = shapely.union_all([box(0, 520, 400, 700), bowl])
        if form == "gap":
            outline = outline.buffer(20, join_style="mitre").buffer(-20)
    else:
        # Straight sides and a round front.
        points = [(20, 180, 1.0), (380, 180), (380, 540), (20, 540)]
        symbol.add(points)
        outline = _bulged(points)
        if form == "polyline":
            symbol.rect(0, 540, 400, 700)
            outline = shapely.union_all([outline, box(0, 540, 400, 700)])
    symbol.pieces.append(TruePiece("toilet", outline, 270.0))
    return symbol


def _basin(rng: random.Random) -> Symbol:
    w, d = rng.choice([400, 500, 600, 800]), rng.choice([350, 450, 500])
    form = rng.choice(["bowl", "oval", "double"])
    symbol = Symbol(f"basin: {form}")
    if form == "oval":
        symbol.ellipses.append(((0, 0), (w / 2, 0), 0.7))
        symbol.circles.append(((0, 0), 20))
        outline = shapely.affinity.scale(Point(0, 0).buffer(w / 2, 32), 1.0, 0.7)
    else:
        symbol.rect(0, 0, w, d)
        outline = box(0, 0, w, d)
        if form == "bowl":
            symbol.ellipses.append(((w / 2, d / 2), (w * 0.4, 0), min(0.7, 0.8 * d / w)))
        else:
            symbol.rect(40, 40, w / 2 - 20, d - 60, 30)
            symbol.rect(w / 2 + 20, 40, w - 40, d - 60, 30)
        symbol.circles.append(((w / 2, d - 30), 15))
    symbol.pieces.append(TruePiece("basin", outline, None))
    return symbol


def _bathtub(rng: random.Random) -> Symbol:
    w, d = rng.choice([1500, 1600, 1700, 1800]), rng.choice([700, 750, 800])
    form = rng.choice(["round", "plain"])
    symbol = Symbol(f"bathtub: {form}")
    symbol.rect(0, 0, w, d)
    symbol.rect(60, 60, w - 60, d - 60, 200 if form == "round" else 0)
    symbol.circles.append(((180, d / 2), 25))
    symbol.pieces.append(TruePiece("bathtub", box(0, 0, w, d), None))
    return symbol


def _shower(rng: random.Random) -> Symbol:
    w = rng.choice([800, 900, 1000])
    form = rng.choice(["cross", "quadrant", "door"])
    symbol = Symbol(f"shower: {form}")
    if form == "quadrant":
        points = [(0, 0), (w, 0, math.tan(math.pi / 8)), (0, w)]
        symbol.add(points)
        outline = _bulged(points)
    else:
        symbol.rect(0, 0, w, w)
        outline = box(0, 0, w, w)
        symbol.add([(0, 0), (w, w)], False)
        symbol.add([(0, w), (w, 0)], False)
    symbol.circles.append(((w * 0.3, w * 0.3), 45))
    symbol.pieces.append(TruePiece("shower", outline, None))
    return symbol


SYMBOLS = {
    "bed": _bed,
    "sofa": _sofa,
    "chair": _chair,
    "table": _table,
    "cabinet": _cabinet,
    "counter": _counter,
    "appliance": _appliance,
    "toilet": _toilet,
    "basin": _basin,
    "bathtub": _bathtub,
    "shower": _shower,
}


@dataclass
class Placed:
    symbol: Symbol
    kind: str
    way: str
    #: From millimetres in the symbol to millimetres in the plan.
    place: Matrix44
    pieces: list[TruePiece]
    #: The name of a block or layer that says what the piece is. Empty: nothing says so.
    name: str
    #: Lines miss their corners by a few millimetres.
    sloppy: bool = False
    #: The block is one unit wide and deep, and stretched where it is used.
    stretched: bool = False
    hatched: bool = False


@dataclass
class Scene:
    placed: list[Placed]
    unit: str
    offset: float
    #: The furniture stands on a layer that is named after it.
    layer: str
    seed: int = 0


def random_scene(seed: int) -> Scene:
    rng, rough = random.Random(seed), random.Random(seed + 1_000_000)
    turn = rng.choice([0.0, 0.0, rng.uniform(0, 360)])
    unit = rng.choice(["mm", "mm", "cm", "m", "in", "ft"])
    layer = rng.choice(["A-FURN", "Möbel", "MOBILIARIO", "furniture"])
    placed = []
    for index in range(9):
        kind = rng.choice(list(SYMBOLS))
        symbol = SYMBOLS[kind](rng)
        way = rng.choice(WAYS)
        if kind == "bed" and way != "lines" and rough.random() < 0.3:
            _add_nightstands(symbol, rough.choice([0.0, 0.0, 30.0, 100.0]))
        # Loose lines say no more than their layer.
        name = rng.choice(NAMES[kind]) if way in ("block", "nested") else ""
        if name and kind == "table" and len(symbol.pieces) > 1:
            name = rng.choice(SET_NAMES)
        angle = turn + rng.choice([0.0, 90.0, 180.0, 270.0, 0.0, 30.0])
        mirror = rng.random() < 0.3
        place = (
            Matrix44.scale(-1.0 if mirror else 1.0, 1.0, 1.0)
            @ Matrix44.z_rotate(math.radians(angle))
            @ Matrix44.translate(2500.0 + 5000.0 * (index % 3), 2500.0 + 5000.0 * (index // 3), 0)
        )
        pieces = []
        for piece in symbol.pieces:
            points = [place.transform((x, y, 0)) for x, y in piece.outline.exterior.coords]
            front = piece.front
            if front is not None:
                ahead = place.transform_direction(Vec2.from_deg_angle(front).vec3)
                front = math.degrees(math.atan2(ahead.y, ahead.x)) % 360.0
            pieces.append(TruePiece(piece.kind, Polygon([(p.x, p.y) for p in points]), front))
        placed.append(
            Placed(
                symbol,
                kind,
                way,
                place,
                pieces,
                name,
                sloppy=way == "lines" and rough.random() < 0.4,
                stretched=way in ("block", "cryptic") and rough.random() < 0.2,
                hatched=way != "nested" and rough.random() < 0.15,
            )
        )
    scene = Scene(placed, unit, rng.choice([0.0, 4.5e8]), layer, seed)
    placed += [_built_in(rough, corner) for corner in rough.sample(range(4), 2)]
    return scene


def _built_in(rng: random.Random, corner: int) -> Placed:
    """In a corner of the room, or along one of its walls."""
    symbol = Symbol(f"built in: {rng.choice(['corner', 'wall', 'parts'])}")
    long, deep = rng.choice([1800, 2400, 3000, 4200]), rng.choice([450, 580, 600])
    side, start = rng.choice([1500, 2200]), rng.choice([0, 700, 3000])
    if symbol.form.endswith("corner"):
        front = [(long, 0), (long, deep), (deep, deep), (deep, side), (0, side)]
        outline = Polygon([(0, 0), *front])
        symbol.add(front, False)
    else:
        front = [(start, 0), (start, deep), (start + long, deep), (start + long, 0)]
        outline = Polygon(front)
        symbol.add(front if start else front[1:], False)
        if symbol.form.endswith("parts"):
            for x in range(start + 600, start + long - 300, 600):
                symbol.add([(x, 0), (x, deep)], False)
    place = Matrix44.z_rotate(math.radians(90.0 * corner)) @ Matrix44.translate(
        *((-1000, -1000), (16000, -1000), (16000, 16000), (-1000, 16000))[corner], 0
    )
    points = [place.transform((x, y, 0)) for x, y in outline.exterior.coords]
    true = TruePiece(rng.choice(BUILT_IN), Polygon([(p.x, p.y) for p in points]), None)
    return Placed(symbol, true.kind, "polylines", place, [true], "")


def _add_nightstands(symbol: Symbol, gap: float) -> None:
    left, _, right, top = symbol.pieces[0].outline.bounds
    if symbol.form == "bed: headboard":
        gap = max(gap, 30.0)
    for x0, x1 in ((left - gap - 450, left - gap), (right + gap, right + gap + 450)):
        symbol.rect(x0, top - 400, x1, top)
        symbol.circles.append((((x0 + x1) / 2, top - 200), 100))
        symbol.pieces.append(TruePiece("other", box(x0, top - 400, x1, top), None))
    symbol.form += " with nightstands"


# --- Drawing ---


def _draw_symbol(
    space, item: Placed, place: Matrix44, single: bool, layer: str, rng: random.Random
) -> None:
    symbol = item.symbol
    attribs = {"layer": layer}
    created = []
    for points, closed in symbol.lines:
        shape = space.add_lwpolyline(points, format="xyb", close=closed, dxfattribs=attribs)
        if single:
            created += [part for part in shape.explode(space)]
        else:
            created.append(shape)
    for center, radius in symbol.circles:
        created.append(space.add_circle(center, radius, attribs))
    for center, major, ratio in symbol.ellipses:
        if ratio >= 1.0:
            created.append(space.add_circle(center, math.hypot(*major), attribs))
        else:
            created.append(space.add_ellipse(center, major, ratio, dxfattribs=attribs))
    if item.sloppy:
        for shape in created:
            if shape.dxftype() == "LINE" and shape.dxf.start.distance(shape.dxf.end) > 60:
                ahead = (shape.dxf.end - shape.dxf.start).normalize()
                shape.dxf.start += ahead * rng.uniform(-4, 4)
                shape.dxf.end += ahead * rng.uniform(-4, 4)
    if item.hatched:
        hatch = space.add_hatch(dxfattribs=attribs)
        points = list(symbol.pieces[0].outline.exterior.coords[:-1])
        hatch.paths.add_polyline_path(points, is_closed=True)
        created.append(hatch)
    for shape in created:
        shape.transform(place)


def draw_scene(scene: Scene) -> ezdxf.document.Drawing:
    doc = ezdxf.new("R2010")
    doc.header["$INSUNITS"] = INSUNITS[scene.unit]
    msp = doc.modelspace()
    small = 1.0 / MM_PER_UNIT[scene.unit]
    into = Matrix44.translate(scene.offset, 0, 0) @ Matrix44.scale(small, small, small)
    for ring in (box(-1000, -1000, 16000, 16000), box(-1200, -1200, 16200, 16200)):
        points = [into.transform((x, y, 0)) for x, y in ring.exterior.coords[:-1]]
        msp.add_lwpolyline([(p.x, p.y) for p in points], close=True, dxfattribs={"layer": "WALLS"})
    rng = random.Random(scene.seed)
    for index, item in enumerate(scene.placed):
        if item.way in ("polylines", "lines"):
            _draw_symbol(msp, item, item.place @ into, item.way == "lines", scene.layer, rng)
            continue
        name = item.name or f"F{index + 10}"
        if item.name and name in doc.blocks:
            name = f"{name} {index}"
        block = doc.blocks.new(name)
        stretch = (1.0, 1.0)
        if item.stretched:
            left, bottom, right, top = shapely.union_all(
                [piece.outline for piece in item.symbol.pieces]
            ).bounds
            stretch = ((right - left) * small, (top - bottom) * small)
            if item.symbol.circles or any(bulge for x, _ in item.symbol.lines for *_, bulge in x):
                stretch = (stretch[0], stretch[0])
        shrink = Matrix44.scale(small / stretch[0], small / stretch[1], small)
        _draw_symbol(block, item, shrink, index % 3 == 0, "0", rng)
        target: ezdxf.layouts.BlockLayout | ezdxf.layouts.Modelspace = msp
        if item.way == "nested":
            target = doc.blocks.new(f"GROUP{index}")
        insert = target.add_blockref(name, (0, 0), {"layer": scene.layer})
        if item.way == "nested":
            insert = msp.add_blockref(f"GROUP{index}", (0, 0), {"layer": scene.layer})
        x, y, _ = item.place.transform((0, 0, 0))
        ahead = item.place.transform_direction((1, 0, 0))
        up = item.place.transform_direction((0, 1, 0))
        flipped = ahead.x * up.y - ahead.y * up.x < 0
        insert.dxf.insert = into.transform((x, y, 0))
        insert.dxf.rotation = math.degrees(math.atan2(-up.x, up.y))
        insert.dxf.xscale = -stretch[0] if flipped else stretch[0]
        insert.dxf.yscale = stretch[1]
    return doc


# --- Score ---


def judge(scene: Scene, model: m.BuildingModel) -> list[tuple[Placed, TruePiece, dict[str, str]]]:
    mm = MM_PER_UNIT[model.unit]
    found = []
    for piece in model.furniture:
        # The size counts, not the last digit: relative to the middle of the scene.
        origin = (scene.offset / mm, 0.0)
        polygon = shape_polygon(piece.shape, origin)
        found.append((piece, shapely.transform(polygon, lambda xy: xy * mm)))
    result = []
    for item in scene.placed:
        for true in item.pieces:
            overlap = [
                polygon.intersection(true.outline).area / polygon.union(true.outline).area
                for _, polygon in found
            ]
            best = int(np.argmax(overlap)) if overlap else -1
            if best < 0 or overlap[best] < 0.5:
                result.append((item, true, {"outline": "missing"}))
                continue
            piece, _ = found.pop(best)
            answers = {"outline": "right" if overlap[best] > 0.95 else "wrong"}
            if item.name:
                known = "missing" if piece.kind == "other" else "wrong"
                answers["kind"] = "right" if piece.kind == true.kind else known
            elif piece.kind not in ("other", true.kind):
                answers["kind"] = "invented"
            if piece.kind == true.kind and true.kind in ("bed", "sofa", "chair", "toilet"):
                if piece.front is None:
                    answers["front"] = "right" if true.front is None else "missing"
                elif true.front is None:
                    answers["front"] = "invented"
                else:
                    apart = abs((piece.front - true.front + 180.0) % 360.0 - 180.0)
                    answers["front"] = "right" if apart < 2.0 else "wrong"
            result.append((item, true, answers))
    for piece, _ in found:
        extra = Placed(Symbol("extra"), piece.kind, "", Matrix44(), [], "")
        result.append((extra, TruePiece(piece.kind, Polygon(), None), {"outline": "extra"}))
    return result


def detect_scene(scene: Scene, folder: Path) -> m.DetectionResult:
    path = folder / "furniture.dxf"
    draw_scene(scene).saveas(path)
    return detect(parse_drawing(path), m.DetectionOptions(unit=scene.unit))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--first", type=int, default=0)
    parser.add_argument("--count", type=int, default=100)
    parser.add_argument("--show", action="store_true", help="list everything that is not right")
    options = parser.parse_args()
    totals: dict[str, Counter] = defaultdict(Counter)
    by_way: dict[str, Counter] = defaultdict(Counter)
    by_form: dict[str, Counter] = defaultdict(Counter)
    with tempfile.TemporaryDirectory() as folder:
        for seed in range(options.first, options.first + options.count):
            scene = random_scene(seed)
            for item, true, answers in judge(scene, detect_scene(scene, Path(folder)).model):
                for question, answer in answers.items():
                    totals[question][answer] += 1
                by_way[item.way or "extra"][answers["outline"]] += 1
                for question, answer in answers.items():
                    if answer != "right":
                        by_form[item.symbol.form][f"{true.kind} {question} {answer}"] += 1
                        if options.show:
                            print(seed, item.way, item.name, item.symbol.form, true.kind, answers)
    for title, table in (("", totals), ("outline", by_way), ("not right", by_form)):
        for name, counts in sorted(table.items()):
            print(f"{title:10}{name:20}", dict(counts.most_common()))


if __name__ == "__main__":
    main()
