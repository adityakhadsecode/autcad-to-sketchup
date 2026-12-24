"""Draws a plan as DXF the way different people would."""

import io
import itertools
import math
import random
from dataclasses import dataclass

import ezdxf
import shapely
from ezdxf.document import Drawing
from shapely import LineString, Polygon

from evaluation.plans import Furniture, Plan, TrueColumn, TrueOpening, TrueStair, Vec

MM = {"mm": 1.0, "cm": 10.0, "m": 1000.0, "in": 25.4, "ft": 304.8}
INSUNITS = {"mm": 4, "cm": 5, "m": 6, "in": 1, "ft": 2}

#: Layer names by drafting habit. `None`: everything is on layer 0.
LAYERS: dict[str, dict[str, str]] = {
    "aia": {
        "wall": "A-WALL-FULL", "fill": "A-WALL-PATT", "door": "A-DOOR", "window": "A-GLAZ",
        "column": "S-COLS", "stair": "A-FLOR-STRS", "furniture": "A-FURN", "text": "A-ANNO-TEXT",
        "dim": "A-ANNO-DIMS", "grid": "S-GRID", "floor": "A-FLOR-PATT",
    },
    "plain": {
        "wall": "Walls", "fill": "Wall hatch", "door": "Doors", "window": "Windows",
        "column": "Columns", "stair": "Stairs", "furniture": "Furniture", "text": "Text",
        "dim": "Dimensions", "grid": "Grid", "floor": "Floor finish",
    },
    "german": {
        "wall": "Wände", "fill": "Schraffur", "door": "Türen", "window": "Fenster",
        "column": "Stützen", "stair": "Treppe", "furniture": "Möbel", "text": "Beschriftung",
        "dim": "Bemassung", "grid": "Achsen", "floor": "Bodenbelag",
    },
    "spanish": {
        "wall": "MUROS", "fill": "SOMBREADO", "door": "PUERTAS", "window": "VENTANAS",
        "column": "PILARES", "stair": "ESCALERA", "furniture": "MOBILIARIO", "text": "TEXTOS",
        "dim": "COTAS", "grid": "EJES", "floor": "PISO",
    },
    "cryptic": {
        "wall": "C-040", "fill": "C-041", "door": "C-020", "window": "C-021", "column": "C-050",
        "stair": "C-060", "furniture": "C-090", "text": "T-10", "dim": "T-20", "grid": "X1",
        "floor": "C-091",
    },
    "zero": {},
}  # fmt: skip


DOOR_BLOCKS = {
    "aia": "M_Single-Flush",
    "german": "TUER",
    "spanish": "PUERTA",
    "cryptic": "B12",
    "zero": "B12",
}


@dataclass(frozen=True)
class Style:
    #: lines, untrimmed, outline, rectangles, hatch, wide, plaster, cavity, single
    walls: str = "lines"
    layers: str = "aia"
    #: block, loose, gap
    doors: str = "block"
    #: block, lines, through
    windows: str = "block"
    #: block, loose, lines, none
    furniture: str = "block"
    unit: str = "mm"
    rotation: float = 0.0
    offset: Vec = (0.0, 0.0)
    #: Lines miss their corners by a few millimetres.
    sloppy: bool = False
    #: Lines are split into overlapping pieces, and some are drawn twice.
    fragments: bool = False
    #: Dimensions and grid lines.
    annotated: bool = True
    #: The whole plan is one block.
    nested: bool = False


class Pen:
    """Draws in millimetres on the plan; scales, rotates and moves into the drawing."""

    def __init__(self, doc: Drawing, style: Style, rng: random.Random) -> None:
        self.doc, self.style, self.rng = doc, style, rng
        self.space = doc.blocks.new("GROUND FLOOR") if style.nested else doc.modelspace()
        self.scale = 1.0 / MM[style.unit]
        self.angle = math.radians(style.rotation)
        self.names = LAYERS[style.layers]

    def at(self, point: Vec) -> Vec:
        x, y = point[0] * self.scale, point[1] * self.scale
        cos, sin = math.cos(self.angle), math.sin(self.angle)
        return (
            x * cos - y * sin + self.style.offset[0] * self.scale,
            x * sin + y * cos + self.style.offset[1] * self.scale,
        )

    def attribs(self, role: str) -> dict:
        return {"layer": self.names.get(role, "0")}

    def line(self, start: Vec, end: Vec, role: str) -> None:
        self.space.add_line(self.at(start), self.at(end), self.attribs(role))

    def wall_line(self, start: Vec, end: Vec, role: str = "wall") -> None:
        length = math.dist(start, end)
        if length < 1:
            return
        dx, dy = (end[0] - start[0]) / length, (end[1] - start[1]) / length

        def along(distance: float) -> Vec:
            return (start[0] + dx * distance, start[1] + dy * distance)

        low, high = 0.0, length
        if self.style.sloppy and length > 60:
            low, high = self.rng.uniform(-6, 6), length + self.rng.uniform(-6, 6)
        if self.style.fragments and length > 900 and self.rng.random() < 0.6:
            middle = self.rng.uniform(0.3, 0.7) * length
            self.line(along(low), along(middle + self.rng.choice([0.0, 80.0])), role)
            self.line(along(middle), along(high), role)
            return
        self.line(along(low), along(high), role)
        if self.style.fragments and self.rng.random() < 0.15:
            self.line(along(high), along(low), role)

    def polyline(self, points, role: str, closed=False, width: float = 0.0) -> None:
        self.space.add_lwpolyline(
            [self.at(point) for point in points],
            close=closed,
            dxfattribs=self.attribs(role) | {"const_width": width * self.scale},
        )

    def arc(self, center: Vec, radius: float, start: float, end: float, role: str) -> None:
        turn = self.style.rotation
        self.space.add_arc(
            self.at(center),
            radius * self.scale,
            start + turn,
            end + turn,
            dxfattribs=self.attribs(role),
        )

    def circle(self, center: Vec, radius: float, role: str) -> None:
        self.space.add_circle(self.at(center), radius * self.scale, self.attribs(role))

    def hatch(self, polygon: Polygon, role: str, pattern: str = "SOLID") -> None:
        hatch = self.space.add_hatch(color=8, dxfattribs=self.attribs(role))
        if pattern != "SOLID":
            hatch.set_pattern_fill(pattern, scale=20 * self.scale)
        for ring in (polygon.exterior, *polygon.interiors):
            flags = 1 if ring is polygon.exterior else 16
            points = [self.at(point) for point in ring.coords[:-1]]
            hatch.paths.add_polyline_path(points, is_closed=True, flags=flags)

    def text(self, value: str, point: Vec, height: float, role: str) -> None:
        text = self.space.add_text(
            value,
            height=height * self.scale,
            rotation=self.style.rotation,
            dxfattribs=self.attribs(role),
        )
        text.set_placement(self.at(point), align=ezdxf.enums.TextEntityAlignment.MIDDLE_CENTER)

    def insert(self, name: str, point: Vec, rotation: float, role: str, **values) -> None:
        self.space.add_blockref(
            name,
            self.at(point),
            self.attribs(role) | {"rotation": rotation + self.style.rotation} | values,
        )

    def block(self, name: str):
        """A new block in drawing units, or None when it exists already."""
        return None if name in self.doc.blocks else self.doc.blocks.new(name)


def draw(plan: Plan, style: Style, seed: int = 0) -> Drawing:
    doc = ezdxf.new("R2010")
    doc.header["$INSUNITS"] = INSUNITS[style.unit]
    pen = Pen(doc, style, random.Random(seed))
    for name in pen.names.values():
        if name not in doc.layers:
            doc.layers.add(name)
    _draw_walls(plan, pen)
    for column in plan.columns:
        _draw_column(column, pen)
    for opening in plan.openings:
        if opening.kind == "door" and style.doors != "gap":
            _draw_door(plan, opening, pen)
        elif opening.kind == "window":
            _draw_window(plan, opening, pen)
    for stair in plan.stairs:
        _draw_stair(stair, pen)
    if style.furniture != "none":
        for item in plan.furniture:
            _draw_furniture(item, pen)
    for room in plan.rooms:
        pen.text(room.name, room.anchor, 200, "text")
        pen.text(f"{room.area / 1e6:.1f} m²", (room.anchor[0], room.anchor[1] - 320), 130, "text")
    if style.annotated:
        _annotate(plan, pen)
    if style.nested:
        doc.modelspace().add_blockref("GROUND FLOOR", (0, 0))
    return doc


def dxf_bytes(doc: Drawing) -> bytes:
    stream = io.StringIO()
    doc.write(stream)
    return stream.getvalue().encode(doc.output_encoding, errors="dxfreplace")


# --- Walls ---


def _solids(plan: Plan, style: Style) -> tuple[Polygon, list[Polygon], Polygon]:
    """Outer ring, inner walls trimmed at the walls before them, and the openings to cut out."""
    ring = plan.external_shape()
    before = ring
    inner = []
    for index, wall in enumerate(plan.walls):
        if wall.external:
            continue
        shape = plan.wall_shape(index)
        inner.append(shape - before)
        before = before | shape
    cut = [
        plan.opening_shape(opening)
        for opening in plan.openings
        if not (opening.kind == "window" and style.windows == "through")
    ]
    return ring, inner, shapely.union_all(cut) if cut else Polygon()


def _parts(shape) -> list[Polygon]:
    return [part for part in shapely.get_parts(shape) if part.geom_type == "Polygon"]


def _edges(line) -> list[tuple[Vec, Vec]]:
    result = []
    for part in shapely.get_parts(shapely.line_merge(line) if "Multi" in line.geom_type else line):
        if part.geom_type in ("LineString", "LinearRing"):
            points = [(x, y) for x, y in part.simplify(0.01).coords]
            result += itertools.pairwise(points)
    return result


def _posts(plan: Plan) -> list[Polygon]:
    return [
        shapely.box(
            c.center[0] - c.size / 2, c.center[1] - c.size / 2,
            c.center[0] + c.size / 2, c.center[1] + c.size / 2,
        )
        for c in plan.columns
        if not c.round
    ]  # fmt: skip


def _draw_walls(plan: Plan, pen: Pen) -> None:
    style = pen.style
    ring, inner, cut = _solids(plan, style)
    solid = (shapely.union_all([ring, *inner]) - cut - shapely.union_all(_posts(plan))).buffer(0)
    if style.walls == "wide":
        for index, wall in enumerate(plan.walls):
            pieces = LineString([wall.start, wall.end]) - cut
            for part in shapely.get_parts(pieces):
                if part.length > 1:
                    pen.polyline(part.coords, "wall", width=plan.walls[index].thickness)
        return
    if style.walls == "outline":
        for part in _parts(solid):
            for edge in (part.exterior, *part.interiors):
                pen.polyline(edge.simplify(0.01).coords[:-1], "wall", closed=True)
        return
    if style.walls == "rectangles":
        for index in range(len(plan.walls)):
            for part in _parts(plan.wall_shape(index) - cut):
                pen.polyline(part.exterior.simplify(0.01).coords[:-1], "wall", closed=True)
        return
    if style.walls == "hatch":
        for part in _parts(solid):
            pen.hatch(part, "fill", pen.rng.choice(["SOLID", "ANSI31"]))
    if style.walls == "single":
        for wall in plan.walls:
            for start, end in _edges(LineString([wall.start, wall.end]) - cut):
                pen.wall_line(start, end)
        return
    if style.walls in ("plaster", "cavity"):
        # More lines inside the wall, along its faces.
        for depth in (15.0,) if style.walls == "plaster" else (0.35, 0.65):
            for index, wall in enumerate(plan.walls):
                if style.walls == "cavity" and not wall.external:
                    continue
                offset = wall.thickness / 2 - depth if depth > 1 else wall.thickness * (depth - 0.5)
                for across in (offset, -offset) if depth > 1 else (offset,):
                    line = LineString([wall.at(0, across), wall.at(wall.length, across)])
                    others = [plan.wall_shape(i) for i in range(len(plan.walls)) if i != index]
                    for start, end in _edges(line - shapely.union_all(others) - cut):
                        pen.wall_line(start, end)
    if style.walls == "untrimmed":
        before = ring
        for start, end in _edges((ring - cut).boundary):
            pen.wall_line(start, end)
        for shape in inner:
            faces = (shape - cut).boundary - before.buffer(0.5)
            for start, end in _edges(faces):
                pen.wall_line(start, end)
            before = before | shape
        return
    for part in _parts(solid):
        for start, end in _edges(part.boundary):
            pen.wall_line(start, end)


def _draw_column(column: TrueColumn, pen: Pen) -> None:
    x, y = column.center
    half = column.size / 2
    if column.round:
        pen.circle((x, y), half, "column")
        return
    corners = [
        (x - half, y - half),
        (x + half, y - half),
        (x + half, y + half),
        (x - half, y + half),
    ]
    pen.polyline(corners, "column", closed=True)
    pen.hatch(Polygon(corners), "column")


# --- Doors and windows ---


def _frame(plan: Plan, opening: TrueOpening) -> tuple[float, Vec, Vec]:
    """Direction of the wall in degrees, and both ends of the opening on the centre line."""
    wall = plan.walls[opening.wall]
    angle = math.degrees(math.atan2(wall.end[1] - wall.start[1], wall.end[0] - wall.start[0]))
    half = opening.width / 2
    return angle, wall.at(opening.position - half), wall.at(opening.position + half)


def _draw_door(plan: Plan, opening: TrueOpening, pen: Pen) -> None:
    angle, low, high = _frame(plan, opening)
    wall = plan.walls[opening.wall]
    if opening.leaf == "sliding":
        half = opening.width / 2
        for sign, start in ((1, -half), (-1, -50.0)):
            across = sign * 20.0
            corners = [
                (start, 0.0),
                (start + half + 50, 0.0),
                (start + half + 50, across),
                (start, across),
            ]
            points = [wall.at(opening.position + a, b) for a, b in corners]
            pen.polyline(points, "door", closed=True)
        return
    leaves = (
        [(low, 1), (high, -1)]
        if opening.leaf == "double"
        else [(low, 1) if opening.hinge == "start" else (high, -1)]
    )
    radius = opening.width / len(leaves)
    side = 1 if opening.side == "left" else -1
    if pen.style.doors == "block":
        name = DOOR_BLOCKS.get(pen.style.layers, "Door")
        block = pen.block(name)
        if block is not None:
            # One metre wide, scaled when inserted.
            size = 1000 * pen.scale
            block.add_line((0, 0), (0, size))
            block.add_arc((0, 0), size, 0, 90)
        for hinge, along in leaves:
            scale = radius / 1000
            pen.insert(name, hinge, angle, "door", xscale=along * scale, yscale=side * scale)
        return
    for hinge, along in leaves:
        # Hinged at the face on the side the door opens to.
        face = _shift(hinge, angle, side * wall.thickness / 2)
        tip = _shift(face, angle, side * radius)
        pen.line(face, tip, "door")
        closed_at = angle if along > 0 else angle + 180
        first, last = sorted((0.0, 90.0 * side * along))
        pen.arc(face, radius, closed_at + first, closed_at + last, "door")


def _shift(point: Vec, angle: float, across: float) -> Vec:
    radians = math.radians(angle)
    return (point[0] - math.sin(radians) * across, point[1] + math.cos(radians) * across)


def _draw_window(plan: Plan, opening: TrueOpening, pen: Pen) -> None:
    angle, low, high = _frame(plan, opening)
    half = plan.walls[opening.wall].thickness / 2
    if pen.style.windows == "block":
        prefix = "C" if pen.style.layers in ("cryptic", "zero") else "Window "
        name = f"{prefix}{opening.width:.0f}x{half * 2:.0f}"
        block = pen.block(name)
        if block is not None:
            width, depth = opening.width * pen.scale, half * pen.scale
            block.add_lwpolyline(
                [(0, -depth), (width, -depth), (width, depth), (0, depth)], close=True
            )
            block.add_line((0, 0), (width, 0))
        pen.insert(name, low, angle, "window")
        return
    offsets = [-half, half] if pen.style.windows == "lines" else []
    offsets += [-half / 6, half / 6] if pen.style.windows == "through" else [0.0]
    for offset in offsets:
        pen.line(_shift(low, angle, offset), _shift(high, angle, offset), "window")
    if pen.style.windows == "through":
        for point in (low, high):
            pen.line(_shift(point, angle, -half), _shift(point, angle, half), "window")


# --- Everything else ---


def _draw_stair(stair: TrueStair, pen: Pen) -> None:
    x, y = stair.corner
    for step in range(stair.steps + 1):
        level = y + step * stair.tread
        pen.line((x, level), (x + stair.width, level), "stair")
    top = y + stair.steps * stair.tread
    pen.line((x, y), (x, top), "stair")
    pen.line((x + stair.width, y), (x + stair.width, top), "stair")
    middle = x + stair.width / 2
    pen.polyline([(middle, y + 100), (middle, top - 100)], "stair")
    pen.text("UP", (middle, y - 150), 120, "text")


def _rectangle(left: float, bottom: float, right: float, top: float) -> list[Vec]:
    return [(left, bottom), (right, bottom), (right, top), (left, top)]


def _draw_furniture(item: Furniture, pen: Pen) -> None:
    width, depth = item.width, item.depth
    shapes = [_rectangle(0, 0, width, depth)]
    if item.kind == "bed":
        shapes.append(_rectangle(80, depth - 480, width - 80, depth - 80))
    if item.kind in ("wardrobe", "sofa"):
        shapes.append(_rectangle(80, 80, width - 80, depth - 80))
    if pen.style.furniture == "block":
        known = {"wardrobe": "WARDROBE", "counter": "KITCHEN-COUNTER"}
        name = f"{known.get(item.kind, item.kind.upper())}_{width:.0f}x{depth:.0f}"
        if pen.style.layers in ("cryptic", "zero"):
            name = f"F{len(item.kind)}_{width:.0f}x{depth:.0f}"
        block = pen.block(name)
        if block is not None:
            for shape in shapes:
                block.add_lwpolyline([(x * pen.scale, y * pen.scale) for x, y in shape], close=True)
        pen.insert(name, item.corner, 0, "furniture")
        return
    for shape in shapes:
        points = [(item.corner[0] + x, item.corner[1] + y) for x, y in shape]
        if pen.style.furniture == "lines":
            for start, end in itertools.pairwise([*points, points[0]]):
                pen.line(start, end, "furniture")
        else:
            pen.polyline(points, "furniture", closed=True)


def _annotate(plan: Plan, pen: Pen) -> None:
    xs = [x for wall in plan.walls for x in (wall.start[0], wall.end[0])]
    ys = [y for wall in plan.walls for y in (wall.start[1], wall.end[1])]
    left, right, bottom, top = min(xs), max(xs), min(ys), max(ys)
    dimension = pen.space.add_linear_dim(
        base=pen.at((left, bottom - 1500)),
        p1=pen.at((left, bottom)),
        p2=pen.at((right, bottom)),
        angle=pen.style.rotation,
        override={"dimtxt": 200 * pen.scale, "dimasz": 150 * pen.scale},
        dxfattribs=pen.attribs("dim"),
    )
    dimension.render()
    for index, x in enumerate((left, right)):
        pen.line((x, bottom - 2500), (x, top + 1500), "grid")
        pen.circle((x, bottom - 2900), 400, "grid")
        pen.text("AB"[index], (x, bottom - 2900), 300, "grid")
    pen.text("GROUND FLOOR PLAN 1:100", ((left + right) / 2, bottom - 4000), 400, "text")
