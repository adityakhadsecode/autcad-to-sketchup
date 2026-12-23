"""Writes the sample drawings in /samples. Run: uv run python scripts/make_samples.py

apartment.dxf  A clean plan in millimetres, layered the AIA way.
messy.dxf      The same walls as loose lines, with no unit and one of each common drafting problem.
"""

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


def wall_outlines() -> list[Polygon]:
    solid = unary_union([rectangle(*wall) for wall in WALLS])
    openings = unary_union([rectangle(*item[-1]) for item in (*DOORS, *WINDOWS)])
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


def main() -> None:
    SAMPLES.mkdir(exist_ok=True)
    for name, build in (("apartment", apartment), ("messy", messy)):
        path = SAMPLES / f"{name}.dxf"
        build().saveas(path)
        print(path.relative_to(SAMPLES.parent), f"{path.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
