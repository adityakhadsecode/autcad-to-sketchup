"""Writes the sample drawings in /samples. Run: uv run python scripts/make_samples.py

apartment.dxf  A clean plan in millimetres, layered the AIA way.
messy.dxf      The same walls as loose lines, with no unit and one of each common drafting problem.
house.dxf      The ground floor of a small house in metres, with a stair that turns around.
pavilion.dxf   A small building with a round end, a round corner and a curved wall inside.
"""

from math import asin, cos, degrees, dist, radians, sin, tan
from pathlib import Path

import ezdxf
from ezdxf.document import Drawing
from ezdxf.enums import TextEntityAlignment
from ezdxf.layouts import Modelspace
from shapely import box, unary_union
from shapely.geometry import MultiPolygon, Polygon

SAMPLES = Path(__file__).resolve().parents[3] / "samples"

WIDTH, DEPTH = 12000, 9000
OUTER, INNER = 230, 115

# (x, y, width, depth) of each solid wall before openings are cut.
WALLS = [
    (0, 0, WIDTH, OUTER),
    (0, DEPTH - OUTER, WIDTH, OUTER),
    (0, 0, OUTER, DEPTH),
    (WIDTH - OUTER, 0, OUTER, DEPTH),
    (6500, 0, INNER, DEPTH),
    (6500, 4500, WIDTH - 6500, INNER),
    (0, 5800, 6500, INNER),
    (3800, 5800, INNER, DEPTH - 5800),
]
# (block, hinge x, hinge y, rotation, mirrored, opening rectangle)
DOORS = [
    ("D1000", 900, OUTER, 0, False, (900, 0, 1000, OUTER)),
    ("D900", 6500, 1200, 90, False, (6500, 1200, INNER, 900)),
    ("D900", 6500, 4700, 90, False, (6500, 4700, INNER, 900)),
    ("D900", 1200, 5800 + INNER, 0, False, (1200, 5800, 900, INNER)),
    ("D750", 5350, 5800 + INNER, 180, True, (4600, 5800, 750, INNER)),
]
# (x, y, rotation, length, opening rectangle)
WINDOWS = [
    (3200, 0, 0, 1800, (3200, 0, 1800, OUTER)),
    (WIDTH, 1500, 90, 1800, (WIDTH - OUTER, 1500, OUTER, 1800)),
    (WIDTH, 5800, 90, 1800, (WIDTH - OUTER, 5800, OUTER, 1800)),
    (1300, DEPTH - OUTER, 0, 1500, (1300, DEPTH - OUTER, 1500, OUTER)),
    (4700, DEPTH - OUTER, 0, 600, (4700, DEPTH - OUTER, 600, OUTER)),
]
COLUMNS = [(0, 0), (WIDTH - 300, 0), (0, DEPTH - 300), (WIDTH - 300, DEPTH - 300), (6400, 0)]
ROOMS = [
    ("LIVING / DINING", 3300, 3300),
    ("BEDROOM 1", 9200, 2400),
    ("BEDROOM 2", 9200, 6900),
    ("KITCHEN", 2100, 7300),
    ("BATH", 5200, 7300),
]


def rectangle(x: float, y: float, width: float, depth: float) -> Polygon:
    return box(x, y, x + width, y + depth)


def wall_outlines(walls=WALLS, cuts=(*DOORS, *WINDOWS)) -> list[Polygon]:
    solid = unary_union([rectangle(*wall) for wall in walls])
    openings = unary_union([rectangle(*item[-1]) for item in cuts])
    remaining = solid - openings
    parts = remaining.geoms if isinstance(remaining, MultiPolygon) else [remaining]
    return sorted(parts, key=lambda part: part.bounds)


def rings(polygon: Polygon) -> list[list[tuple[float, float]]]:
    return [
        [(round(x, 6), round(y, 6)) for x, y in ring.simplify(0).coords[:-1]]
        for ring in (polygon.exterior, *polygon.interiors)
    ]


def add_blocks(doc: Drawing) -> None:
    for width in (1000, 900, 750):
        block = doc.blocks.new(f"D{width}")
        leaf = [(0, 0), (40, 0), (40, width), (0, width)]
        block.add_lwpolyline(leaf, close=True, dxfattribs={"layer": "0"})
        block.add_arc((0, 0), width, 0, 90, dxfattribs={"layer": "0", "color": 8})
        block.add_attdef("MARK", (width / 2, -250), dxfattribs={"height": 120, "layer": "0"})

    window = doc.blocks.new("WINDOW")  # one unit long, stretched to the opening
    window.add_lwpolyline([(0, 0), (1, 0), (1, OUTER), (0, OUTER)], close=True)
    window.add_line((0, OUTER / 2 - 20), (1, OUTER / 2 - 20))
    window.add_line((0, OUTER / 2 + 20), (1, OUTER / 2 + 20))

    bed = doc.blocks.new("BED_DOUBLE")
    bed.add_lwpolyline([(0, 0), (1800, 0), (1800, 2000), (0, 2000)], close=True)
    for x in (150, 950):
        bed.add_lwpolyline(
            [(x, 1500), (x + 700, 1500), (x + 700, 1900), (x, 1900)], format="xy", close=True
        )
    bed.add_line((0, 1350), (1800, 1350))

    sofa = doc.blocks.new("SOFA")
    corner = 0.41421356  # quarter circle
    sofa.add_lwpolyline(
        [
            (100, 0, 0),
            (2100, 0, corner),
            (2200, 100, 0),
            (2200, 900, 0),
            (0, 900, 0),
            (0, 100, corner),
        ],
        format="xyb",
        close=True,
    )
    sofa.add_line((0, 650), (2200, 650))

    toilet = doc.blocks.new("WC")
    toilet.add_lwpolyline([(-200, 0), (200, 0), (200, 180), (-200, 180)], close=True)
    toilet.add_ellipse((0, 420), major_axis=(0, 260), ratio=0.7)


def add_layers(doc: Drawing) -> None:
    for name, color in {
        "A-WALL": 7,
        "A-DOOR": 30,
        "A-GLAZ": 4,
        "S-COLS": 1,
        "S-COLS-PATT": 12,
        "A-FURN": 8,
        "P-FIXT": 5,
        "A-ANNO-TEXT": 2,
        "A-ANNO-DIMS": 3,
        "S-GRID": 252,
    }.items():
        doc.layers.add(name, color=color)
    doc.layers.get("S-GRID").dxf.linetype = "CENTER"
    doc.layers.add("A-ANNO-NOTE", color=6).freeze()


def apartment() -> Drawing:
    doc = ezdxf.new("R2018", setup=True, units=4)
    doc.header["$MEASUREMENT"] = 1
    add_layers(doc)
    add_blocks(doc)
    msp = doc.modelspace()

    for polygon in wall_outlines():
        for ring in rings(polygon):
            msp.add_lwpolyline(ring, close=True, dxfattribs={"layer": "A-WALL"})

    for number, (block, x, y, rotation, mirrored, _) in enumerate(DOORS, start=1):
        door = msp.add_blockref(
            block,
            (x, y),
            dxfattribs={
                "layer": "A-DOOR",
                "rotation": rotation,
                "yscale": -1 if mirrored else 1,
            },
        )
        door.add_auto_attribs({"MARK": f"D{number}"})
    for x, y, rotation, length, _ in WINDOWS:
        msp.add_blockref(
            "WINDOW",
            (x, y),
            dxfattribs={"layer": "A-GLAZ", "rotation": rotation, "xscale": length},
        )
    for x, y in COLUMNS:
        corners = [(x, y), (x + 300, y), (x + 300, y + 300), (x, y + 300)]
        msp.add_lwpolyline(corners, close=True, dxfattribs={"layer": "S-COLS"})
        hatch = msp.add_hatch(color=256, dxfattribs={"layer": "S-COLS-PATT"})
        hatch.paths.add_polyline_path(corners, is_closed=True)

    furniture = {"layer": "A-FURN"}
    msp.add_blockref("BED_DOUBLE", (9900, 400), dxfattribs=furniture)
    msp.add_blockref("BED_DOUBLE", (9700, 6500), dxfattribs=furniture)
    msp.add_blockref("SOFA", (3000, 700), dxfattribs=furniture)
    msp.add_circle((4100, 4600), 550, dxfattribs=furniture)
    msp.add_blockref("WC", (5900, 8700), dxfattribs={"layer": "P-FIXT", "rotation": 180})

    for name, x, y in ROOMS:
        msp.add_text(
            name, height=220, dxfattribs={"layer": "A-ANNO-TEXT", "style": "OpenSans"}
        ).set_placement((x, y), align=TextEntityAlignment.MIDDLE_CENTER)
    msp.add_mtext(
        "ALL DIMENSIONS IN MM\\PDO NOT SCALE",
        dxfattribs={"layer": "A-ANNO-NOTE", "char_height": 150, "insert": (0, -2200)},
    )
    add_grid(msp)
    add_dimensions(msp)
    return doc


def add_grid(msp: Modelspace) -> None:
    grid = {"layer": "S-GRID"}
    for label, x in (("A", 115), ("B", 6557.5), ("C", WIDTH - 115)):
        msp.add_line((x, -1700), (x, DEPTH + 600), dxfattribs=grid)
        msp.add_circle((x, DEPTH + 850), 250, dxfattribs=grid)
        msp.add_text(label, height=200, dxfattribs=grid).set_placement(
            (x, DEPTH + 850), align=TextEntityAlignment.MIDDLE_CENTER
        )


def add_dimensions(msp: Modelspace) -> None:
    override = {
        "dimtxt": 180,
        "dimasz": 120,
        "dimexe": 80,
        "dimexo": 150,
        "dimgap": 60,
        "dimdec": 0,
        # The default style of ezdxf writes centimetres into drawings made in metres.
        "dimlfac": 1,
    }
    layer = {"layer": "A-ANNO-DIMS"}
    for start, end, y in ((0, WIDTH, -1300), (0, 6500, -700), (6500 + INNER, WIDTH, -700)):
        msp.add_linear_dim(
            base=(0, y), p1=(start, 0), p2=(end, 0), override=override, dxfattribs=layer
        ).render()
    msp.add_linear_dim(
        base=(-700, 0), p1=(0, 0), p2=(0, DEPTH), angle=90, override=override, dxfattribs=layer
    ).render()


def messy() -> Drawing:
    doc = ezdxf.new("R2010", units=0)
    doc.layers.add("Muros", color=7)
    doc.layers.add("puertas", color=1)
    msp = doc.modelspace()
    muros = {"layer": "Muros"}

    for polygon in wall_outlines():
        for ring in rings(polygon):
            for start, end in zip(ring, ring[1:] + ring[:1], strict=True):
                msp.add_line(start, end, dxfattribs=muros)
    lines = list(msp.query("LINE"))

    # Two lines drawn again, one of them backwards.
    msp.add_line(lines[0].dxf.start, lines[0].dxf.end, dxfattribs=muros)
    msp.add_line(lines[5].dxf.end, lines[5].dxf.start, dxfattribs=muros)
    # A line that partly covers another one.
    start, end = lines[8].dxf.start, lines[8].dxf.end
    msp.add_line(start.lerp(end, 0.5), start.lerp(end, 1.5), dxfattribs=muros)
    # A corner that stops 3 units short.
    direction = (lines[2].dxf.end - lines[2].dxf.start).normalize()
    lines[2].dxf.end = lines[2].dxf.end - direction * 3
    # An outline that does not quite close, and one that crosses itself.
    msp.add_lwpolyline([(14000, 0), (15000, 0), (15000, 800), (14000, 800), (14000, 2)])
    msp.add_lwpolyline([(14000, 2000), (15000, 2800), (15000, 2000), (14000, 2800)], close=True)
    # A line of zero length, and one drawn at a height.
    msp.add_line((500, 500), (500, 500))
    msp.add_line((14000, 4000, 2700), (15000, 4000, 2700))
    # Door swings without blocks.
    for _, x, y, rotation, _, (_, _, width, depth) in DOORS[:4]:
        radius = max(width, depth)
        msp.add_arc((x, y), radius, rotation, rotation + 90, dxfattribs={"layer": "puertas"})
    return doc


# Ground floor of the house, in millimetres. It is drawn in metres.
HOUSE_WALLS = [
    (0, 0, 9000, 240),
    (0, 7260, 9000, 240),
    (0, 0, 240, 7500),
    (8760, 0, 240, 7500),
    (240, 3000, 8520, 120),
    (3380, 3120, 120, 4140),
    (5600, 3120, 120, 4140),
]
# (hinge x, hinge y, start angle of the swing, end of the open leaf, opening rectangle)
HOUSE_DOORS = [
    (1400, 240, 0, (1400, 1240), (1400, 0, 1000, 240)),
    (4100, 3000, 270, (4100, 2100), (4100, 3000, 900, 120)),
    (3380, 3250, 90, (2580, 3250), (3380, 3250, 120, 800)),
    (5720, 3250, 0, (6520, 3250), (5600, 3250, 120, 800)),
]
HOUSE_WINDOWS = [
    (3600, 0, 1600, 240),
    (6600, 0, 1400, 240),
    (0, 4700, 240, 1400),
    (8760, 4700, 240, 1400),
    (4100, 7260, 900, 240),
]
HOUSE_ROOMS = [("LIVING", 4600, 1600), ("KITCHEN", 1800, 5000), ("STUDY", 7300, 5000)]
#: Two flights of 8 steps with 28 cm treads: (middle, bottom, top). The landing is 1.10 m deep.
HOUSE_FLIGHTS = [(5100, 4200, 6160), (4000, 4200, 6160)]


def house() -> Drawing:
    doc = ezdxf.new("R2018", setup=True, units=6)
    doc.header["$MEASUREMENT"] = 1
    for name, color in {
        "A-WALL": 7,
        "A-DOOR": 30,
        "A-GLAZ": 4,
        "A-FLOR-STRS": 3,
        "A-ANNO-TEXT": 2,
    }.items():
        doc.layers.add(name, color=color)
    msp = doc.modelspace()

    def m(*point: float) -> tuple[float, float]:
        return round(point[0] / 1000, 6), round(point[1] / 1000, 6)

    def line(start, end, layer: str) -> None:
        msp.add_line(m(*start), m(*end), dxfattribs={"layer": layer})

    cuts = [*HOUSE_DOORS, *((window,) for window in HOUSE_WINDOWS)]
    for polygon in wall_outlines(HOUSE_WALLS, cuts):
        for ring in rings(polygon):
            points = [m(*point) for point in ring]
            msp.add_lwpolyline(points, close=True, dxfattribs={"layer": "A-WALL"})
    for x, y, angle, leaf, _ in HOUSE_DOORS:
        radius = (abs(leaf[0] - x) + abs(leaf[1] - y)) / 1000
        msp.add_arc(m(x, y), radius, angle, angle + 90, dxfattribs={"layer": "A-DOOR"})
        line((x, y), leaf, "A-DOOR")
    for x, y, width, depth in HOUSE_WINDOWS:
        corners = [m(x, y), m(x + width, y), m(x + width, y + depth), m(x, y + depth)]
        msp.add_lwpolyline(corners, close=True, dxfattribs={"layer": "A-GLAZ"})
        if width > depth:
            line((x, y + depth / 2), (x + width, y + depth / 2), "A-GLAZ")
        else:
            line((x + width / 2, y), (x + width / 2, y + depth), "A-GLAZ")

    stair = "A-FLOR-STRS"
    for x, bottom, top in HOUSE_FLIGHTS:
        for step in range(8):
            y = bottom + step * (top - bottom) / 7
            line((x - 500, y), (x + 500, y), stair)
    # The railing between the flights.
    for x in (4500, 4600):
        line((x, 4200), (x, 6160), stair)
    way = [(5100, 4300), (5100, 6710), (4000, 6710), (4000, 4300)]
    msp.add_lwpolyline([m(*point) for point in way], dxfattribs={"layer": stair})
    line((4000, 4300), (3930, 4480), stair)
    line((4000, 4300), (4070, 4480), stair)
    for text, x, y, height in [("UP", 5100, 4050, 0.15), *((*room, 0.22) for room in HOUSE_ROOMS)]:
        msp.add_text(
            text, height=height, dxfattribs={"layer": "A-ANNO-TEXT", "style": "OpenSans"}
        ).set_placement(m(x, y), align=TextEntityAlignment.MIDDLE_CENTER)
    return doc


# The centre line of its outer walls, of 200 mm: from (0, 0) to (7000, 0), half a circle around
# (7000, 3000) up to (7000, 6000), back to (1500, 6000), a quarter of a circle around (1500, 4500)
# to (0, 4500), and down.
ROUND_END, ROUND_CORNER, BATH = (7000, 3000), (1500, 4500), (0, 0)
BATH_DOOR = (35, 35 + degrees(800 / 2200))


def on_circle(center: tuple[float, float], radius: float, angle: float) -> tuple[float, float]:
    return center[0] + radius * cos(radians(angle)), center[1] + radius * sin(radians(angle))


def pavilion() -> Drawing:
    doc = ezdxf.new("R2018", setup=True, units=4)
    doc.header["$MEASUREMENT"] = 1
    for name, color in {"A-WALL": 7, "A-DOOR": 30, "A-GLAZ": 4, "A-ANNO-TEXT": 2}.items():
        doc.layers.add(name, color=color)
    msp = doc.modelspace()

    def outline(*parts: tuple) -> None:
        """Corners, and arcs as (center, radius, first angle, last angle)."""
        points = []
        for part in parts:
            if len(part) == 2:
                points.append((*part, 0))
                continue
            center, radius, first, last = part
            bulge = tan(radians(last - first) / 4)
            points.append((*on_circle(center, radius, first), bulge))
            points.append((*on_circle(center, radius, last), 0))
        msp.add_lwpolyline(points, format="xyb", close=True, dxfattribs={"layer": "A-WALL"})

    # The faces of the bath wall, of 100 mm, end at the inner faces of the outer walls.
    outer, inner = degrees(asin(100 / 2250)), degrees(asin(100 / 2150))
    low, high = BATH_DOOR
    outline(
        *((3300, -100), (-100, -100), (-100, 2800), (100, 2800)),
        (BATH, 2250, 90 - outer, high),
        (BATH, 2150, high, 90 - inner),
        (100, 100),
        (BATH, 2150, inner, low),
        (BATH, 2250, low, outer),
        (3300, 100),
    )
    outline(
        (4200, -100),
        (ROUND_END, 3100, -90, -25),
        (ROUND_END, 2900, -25, -90),
        *((5050, 100), (5050, 2500), (4950, 2500), (4950, 100), (4200, 100)),
    )
    outline(
        (ROUND_END, 3100, 25, 90),
        *((4100, 6100), (4100, 5900), (4950, 5900), (4950, 3400), (5050, 3400), (5050, 5900)),
        (ROUND_END, 2900, 90, 25),
    )
    outline(
        (2600, 6100),
        (ROUND_CORNER, 1600, 90, 180),
        *((-100, 4000), (100, 4000)),
        (ROUND_CORNER, 1400, 180, 90),
        (2600, 5900),
    )

    door, glass = {"layer": "A-DOOR"}, {"layer": "A-GLAZ"}
    hinge, latch = (on_circle(BATH, 2250, angle) for angle in BATH_DOOR)
    for center, width, angle, leaf in [
        ((3300, 100), 900, 0, 90),
        ((4950, 2500), 900, 90, 180),
        (hinge, dist(hinge, latch), (low + high) / 2, (low + high) / 2),
    ]:
        msp.add_arc(center, width, angle, angle + 90, dxfattribs=door)
        msp.add_line(center, on_circle(center, width, leaf), dxfattribs=door)
    for left, bottom, right, top in [(2600, 5900, 4100, 6100), (-100, 2800, 100, 4000)]:
        corners = [(left, bottom), (right, bottom), (right, top), (left, top)]
        msp.add_lwpolyline(corners, close=True, dxfattribs=glass)
    msp.add_line((2600, 6000), (4100, 6000), dxfattribs=glass)
    msp.add_line((0, 2800), (0, 4000), dxfattribs=glass)
    for radius in (2900, 3000, 3100):
        msp.add_arc(ROUND_END, radius, -25, 25, dxfattribs=glass)

    for text, x, y in [("BATH", 900, 900), ("STUDIO", 2900, 3600), ("LOUNGE", 7400, 3000)]:
        msp.add_text(
            text, height=220, dxfattribs={"layer": "A-ANNO-TEXT", "style": "OpenSans"}
        ).set_placement((x, y), align=TextEntityAlignment.MIDDLE_CENTER)
    return doc


def main() -> None:
    SAMPLES.mkdir(exist_ok=True)
    samples = {"apartment": apartment, "messy": messy, "house": house, "pavilion": pavilion}
    for name, build in samples.items():
        path = SAMPLES / f"{name}.dxf"
        build().saveas(path)
        print(path.relative_to(SAMPLES.parent), f"{path.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
