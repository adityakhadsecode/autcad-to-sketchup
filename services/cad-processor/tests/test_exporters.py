"""The files for other programs, read again by readers that others wrote."""

import json
import math
import zipfile
from datetime import UTC, datetime

import collada
import numpy as np
import pytest
from collada.schema import ColladaValidator
from lxml import etree
from shapely import box

from app.exporters.dae import NAMESPACE, write_dae
from app.exporters.files import WRITERS, write_files
from app.exporters.obj import write_obj
from app.exporters.scene import COLORS, offset, plain, surfaces
from app.geometry.building import Building, build
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT
from evaluation.readers import READERS
from tests.test_building import DIFFICULT, column, disturbed, scaled_heights, with_heights
from tests.test_furniture import piece
from tests.test_plan import house, model, opening
from tests.test_stairs import flight, stair

#: Both come from inside pycollada.
pytestmark = [
    pytest.mark.filterwarnings("ignore:Setting the shape on a NumPy array:DeprecationWarning"),
    pytest.mark.filterwarnings("ignore:the matrix subclass:PendingDeprecationWarning"),
]

FAR = (447_123_456.0, 5_412_987_654.0)
CREATED = datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)
#: SketchUp takes points that are closer than this for one: 0.001 inch, in metres.
SKETCHUP_M = 0.0000254
NAMES = [
    *(f"External_wall_{number}" for number in range(1, 5)),
    "Internal_wall_1",
    "Column_1",
    "Floor_1",
    "Stair_1_flight_1",
    "Stair_1_landing_1",
    "Stair_1_flight_2",
    "Chair_1",
    "Basin_1",
    "Roof_1",
]


def everything(origin=(0.0, 0.0), angle=0.0) -> Building:
    """A building with each kind of element and opening."""
    openings = [
        opening("door", "inner", 1000, 900),
        opening("window", "o0", 1500, 1200, "window"),
    ]
    plan = with_heights(model(house(origin, angle), openings), slab=200, stair=3200, stair_slab=150)
    if not angle:
        x, y = origin
        plan.columns.append(column("post", x + 1500, y + 2000))
        flights = [
            flight((x + 600, y + 300), (x + 600, y + 1700), risers=6),
            flight((x + 1100, y + 2700), (x + 2500, y + 2700), width=800, risers=6),
        ]
        landing = [(100, 1700), (1100, 1700), (1100, 3100), (100, 3100)]
        plan.furniture += [
            piece("chair", "chair", box(x + 3500, y + 500, x + 3950, y + 950), 90.0, 900.0),
            piece("sink", "basin", box(x + 4000, y + 2000, x + 4500, y + 2400), None, 850.0),
        ]
        plan.stairs.append(stair(flights, [[(x + a, y + b) for a, b in landing]]))
    plan.roof = m.Roof(form="gable", pitch=30, overhang=400, thickness=200)
    return build(plan)


def in_unit(building_model: m.BuildingModel, unit: str) -> m.BuildingModel:
    scale = 1 / MM_PER_UNIT[unit]
    walls = [
        item.model_copy(
            update={
                "start": (item.start[0] * scale, item.start[1] * scale),
                "end": (item.end[0] * scale, item.end[1] * scale),
                "thickness": item.thickness * scale,
            }
        )
        for item in building_model.walls
    ]
    heights = scaled_heights(building_model.heights, scale)
    return building_model.model_copy(update={"unit": unit, "walls": walls, "heights": heights})


# --- All formats ---


@pytest.mark.parametrize("origin", [(0.0, 0.0), FAR])
@pytest.mark.parametrize("name", WRITERS)
def test_every_file_holds_the_same_building(tmp_path, name, origin):
    building = everything(origin)
    path = tmp_path / f"building.{name}"
    WRITERS[name](building, path)
    found = READERS[name](path)
    assert sorted(found) == sorted(NAMES)

    volumes = {item.name.replace(" ", "_"): item.solid.volume for item in building.elements}
    for key, mesh in found.items():
        assert mesh.is_watertight and mesh.is_winding_consistent
        # pycollada reads single precision, which is a hundredth of a millimetre 100 m away.
        assert mesh.volume == pytest.approx(volumes[key] * building.metres**3, rel=1e-4)
    low = np.min([mesh.bounds[0] for mesh in found.values()], axis=0)
    high = np.max([mesh.bounds[1] for mesh in found.values()], axis=0)
    away = offset(building)
    assert away == ((0, 0) if origin == (0.0, 0.0) else (447_000, 5_413_000))
    start = [origin[0] / 1000 - 0.55 - away[0], origin[1] / 1000 - 0.55 - away[1], -0.2]
    assert low == pytest.approx(start, abs=1e-5)
    slope = math.radians(30)
    height = 3.2 + 2.15 * math.tan(slope) + 0.2 / math.cos(slope)
    assert high - low == pytest.approx([6.1, 5.1, height], abs=1e-5)


@pytest.mark.parametrize("unit", ["mm", "cm", "m", "in", "ft"])
@pytest.mark.parametrize("name", WRITERS)
def test_every_file_is_in_metres(tmp_path, name, unit):
    building_model = in_unit(with_heights(model(house(angle=0.6)), slab=200), unit)
    building = build(building_model)
    path = tmp_path / f"building.{name}"
    WRITERS[name](building, path)
    found = READERS[name](path)
    volume = (5.3 * 4.3 - 4.7 * 3.7 + 0.1 * 3.7) * 3 + 5.3 * 4.3 * 0.2
    assert sum(mesh.volume for mesh in found.values()) == pytest.approx(volume, rel=1e-5)


def test_all_formats_are_one_file(tmp_path):
    building = everything()
    files = write_files(building, tmp_path / "files")
    data = (tmp_path / "files").read_bytes()
    assert [item.format for item in files] == ["glb", "dae", "obj"]
    assert sum(item.size for item in files) == len(data)
    # Nothing else stays behind.
    assert [item.name for item in tmp_path.iterdir()] == ["files"]
    for item in files:
        part, data = data[: item.size], data[item.size :]
        path = tmp_path / f"part.{item.format}"
        path.write_bytes(part)
        assert sorted(READERS[item.format](path)) == sorted(NAMES)


# --- What SketchUp needs ---


def rules(path) -> float:
    """What SketchUp checks, and mistakes that made it refuse files or leave out faces.

    Answers with the shortest edge or the lowest triangle in the file, in metres.
    """
    document = etree.parse(path)
    assert ColladaValidator().validate(document)
    space = {"c": NAMESPACE}
    known = set(document.xpath("//@id"))
    assert len(known) == len(document.xpath("//@id"))
    for link in document.xpath("//@url | //@source | //@target"):
        assert link.startswith("#") and link[1:] in known
    finest = np.inf
    for mesh in document.iterfind(".//c:mesh", space):
        (triangles,) = mesh.findall("c:triangles", space)
        corners = np.array(triangles.find("c:p", space).text.split(), dtype=int).reshape(-1, 3, 2)
        assert len(corners) == int(triangles.get("count"))
        a, b, c = corners[:, :, 0].T
        assert not ((a == b) | (b == c) | (c == a)).any()
        for source in mesh.findall("c:source", space):
            values, accessor = (
                source.find("c:float_array", space),
                source.find(".//c:accessor", space),
            )
            assert len(values.text.split()) == int(values.get("count"))
            assert 3 * int(accessor.get("count")) == int(values.get("count"))
        points, normals = (
            np.array(source.find("c:float_array", space).text.split(), dtype=float).reshape(-1, 3)
            for source in mesh.findall("c:source", space)
        )
        assert (corners[:, :, 1] == corners[:, :1, 1]).all()
        # Each triangle faces where its normal says, to a millimetre between its corners.
        normal = normals[corners[:, 0, 1]]
        across, along = points[b] - points[a], points[c] - points[a]
        assert np.abs(np.einsum("ij,ij->i", across, normal)).max() < 0.001
        assert np.abs(np.einsum("ij,ij->i", along, normal)).max() < 0.001
        faces = np.cross(across, along)
        sides = [np.linalg.norm(side, axis=1) for side in (across, along, points[c] - points[b])]
        low = np.linalg.norm(faces, axis=1) / np.max(sides, axis=0)
        # Rounding can turn strips that are narrower than that.
        assert np.einsum("ij,ij->i", faces, normal)[low > 0.001].min() > 0
        finest = min(finest, np.min(sides), low.min())
    return finest


@pytest.mark.parametrize("origin", [(0.0, 0.0), FAR])
@pytest.mark.parametrize("angle", [0.0, 0.6])
def test_the_dae_file_keeps_the_rules(tmp_path, origin, angle):
    write_dae(everything(origin, angle), tmp_path / "building.dae")
    assert rules(tmp_path / "building.dae") > SKETCHUP_M


@pytest.mark.parametrize("seed", [*range(4000, 4040), *DIFFICULT])
def test_the_dae_file_of_an_inaccurate_drawing(tmp_path, seed):
    building = build(disturbed(seed))
    write_dae(building, tmp_path / "building.dae")
    noted = any("too fine for SketchUp" in note for note in building.notes)
    assert rules(tmp_path / "building.dae") > SKETCHUP_M or noted


def test_every_element_is_a_component_in_its_group(tmp_path):
    write_dae(everything(), tmp_path / "building.dae", CREATED)
    document = collada.Collada(str(tmp_path / "building.dae"))
    (building_node,) = document.scene.nodes
    assert building_node.xmlnode.get("name") == "Building"
    groups = {}
    for group in building_node.children:
        definition = group.children[0].node
        groups[group.xmlnode.get("name")] = [
            child.xmlnode.get("name") for child in definition.children
        ]
    assert groups == {
        "External_walls": NAMES[:4],
        "Internal_walls": ["Internal_wall_1"],
        "Columns": ["Column_1"],
        "Floors": ["Floor_1"],
        "Stairs": ["Stair_1_flight_1", "Stair_1_landing_1", "Stair_1_flight_2"],
        "Furniture": ["Chair_1", "Basin_1"],
        "Roofs": ["Roof_1"],
    }
    # Definitions come before what refers to them. Blender ignores the reference otherwise.
    space = {"c": NAMESPACE}
    seen = set()
    for node in document.xmlnode.getroot().find("c:library_nodes", space):
        for link in node.iterfind(".//c:instance_node", space):
            assert link.get("url")[1:] in seen
        seen.add(node.get("id"))


def test_each_kind_has_a_material_in_every_format(tmp_path):
    building = everything()
    write_dae(building, tmp_path / "building.dae", CREATED)
    document = collada.Collada(str(tmp_path / "building.dae"))
    assert document.assetInfo.created == CREATED
    shown = {
        item.name: [round(255 * value) for value in item.effect.diffuse[:3]]
        for item in document.materials
    }
    expected = {
        "External_wall": [*COLORS["external_wall"]],
        "Internal_wall": [*COLORS["internal_wall"]],
        "Column": [*COLORS["column"]],
        "Floor": [*COLORS["slab"]],
        "Stair": [*COLORS["stair"]],
        "Furniture": [*COLORS["furniture"]],
        "Roof": [*COLORS["roof"]],
    }
    assert shown == expected
    used = {
        bound.original.name: part.material.name
        for bound in document.scene.objects("geometry")
        for part in bound.primitives()
    }
    # The flights and landings of a stair share one material, and so does all furniture.
    shared = {"Stair": "Stair", "Chair": "Furniture", "Basin": "Furniture"}
    kinds = {name: name.rsplit("_", 1)[0] for name in NAMES}
    assert used == {name: shared.get(name.split("_")[0], kind) for name, kind in kinds.items()}

    write_obj(building, tmp_path / "building.zip")
    with zipfile.ZipFile(tmp_path / "building.zip") as archive:
        colors = archive.read("building.mtl").decode().splitlines()
        shapes = archive.read("building.obj").decode().splitlines()
    names = [line.split()[1] for line in colors if line.startswith("newmtl")]
    values = [
        [round(255 * float(value)) for value in line.split()[1:]]
        for line in colors
        if line.startswith("Kd")
    ]
    assert dict(zip(names, values, strict=True)) == expected
    assert "mtllib building.mtl" in shapes
    assert [line[7:] for line in shapes if line.startswith("usemtl")] == list(used.values())


def test_the_same_building_gives_the_same_file(tmp_path):
    for name in ("a", "b"):
        write_dae(everything(), tmp_path / f"{name}.dae", CREATED)
        write_obj(everything(), tmp_path / f"{name}.zip")
    for kind in ("dae", "zip"):
        assert (tmp_path / f"a.{kind}").read_bytes() == (tmp_path / f"b.{kind}").read_bytes()


# --- Drawings that would give details too fine for SketchUp ---


def test_exact_drawings_are_never_rounded(tmp_path):
    from app.geometry.building import GRID_MM

    for angle in (0.0, 0.3, 0.6):
        for element in everything(angle=angle).elements:
            assert element.solid.grid == GRID_MM


def test_walls_that_nearly_meet_get_no_tiny_edges():
    """The ends of two walls differ by a hundredth of a millimetre."""
    walls = house()
    walls[1] = walls[1].model_copy(update={"start": (5000.013, 0.007)})
    building = build(with_heights(model(walls)))
    for element in building.elements:
        assert element.solid.finest() >= 0.03
        assert element.solid.problems() == []
    assert not any("too fine" in note for note in building.notes)


# --- Materials ---


def painted(materials: list[tuple[str, str, str]], finishes: dict, own: dict) -> Building:
    """The building with everything, with materials for kinds and for single elements."""
    plan = with_heights(
        model(house(), columns=[column("post", 1500, 2000)]), slab=200, stair=3000, stair_slab=150
    )
    plan.stairs.append(stair([flight((3600, 500), (3600, 3000), risers=11)]))
    plan.materials = [m.Material(id=key, name=name, color=color) for key, name, color in materials]
    plan.finishes = m.Finishes(**finishes)
    for item in (*plan.walls, *plan.columns, *plan.stairs):
        item.material = own.get(item.id)
    return build(plan)


def read_materials(name: str, building: Building, folder) -> dict[str, tuple[str, list[int]]]:
    """The name and the colour of the material of each element, read from a file."""
    target = folder / f"building.{name}"
    WRITERS[name](building, target)
    if name == "dae":
        document = collada.Collada(str(target))
        return {
            bound.original.name: (
                part.material.name,
                [round(255 * value) for value in part.material.effect.diffuse[:3]],
            )
            for bound in document.scene.objects("geometry")
            for part in bound.primitives()
        }
    if name == "obj":
        with zipfile.ZipFile(target) as archive:
            shapes = archive.read("building.obj").decode().splitlines()
            colors = archive.read("building.mtl").decode().split("newmtl ")[1:]
        values = {
            entry.split()[0]: [round(255 * float(value)) for value in entry.split()[2:5]]
            for entry in colors
        }
        assert len(values) == len(colors)
        objects = [line[2:] for line in shapes if line.startswith("o ")]
        used = [line[7:] for line in shapes if line.startswith("usemtl ")]
        return {item: (key, values[key]) for item, key in zip(objects, used, strict=True)}
    data = target.read_bytes()
    tree = json.loads(data[20 : 20 + int.from_bytes(data[12:16], "little")])
    result = {}
    for node in tree["nodes"]:
        if "mesh" in node:
            (primitive,) = tree["meshes"][node["mesh"]]["primitives"]
            material = tree["materials"][primitive["material"]]
            light = material["pbrMetallicRoughness"].get("baseColorFactor", [1, 1, 1])[:3]
            screen = [
                12.92 * value if value <= 0.0031308 else 1.055 * value ** (1 / 2.4) - 0.055
                for value in light
            ]
            result[plain(node["name"])] = (
                plain(material["name"]),
                [round(255 * value) for value in screen],
            )
    return result


@pytest.mark.parametrize("name", WRITERS)
def test_materials_of_elements_and_kinds_are_in_every_format(tmp_path, name):
    building = painted(
        [("a", "Red brick", "#a5563f"), ("b", "Concrete", "#808080"), ("c", "Unused", "#123456")],
        {"external_wall": "a", "slab": "b", "stair": "a"},
        {"o1": "b", "s": "b"},
    )
    found = read_materials(name, building, tmp_path)
    brick, concrete = ("Red_brick", [165, 86, 63]), ("Concrete", [128, 128, 128])
    expected = {
        "External_wall_1": brick,
        # Its own material wins.
        "External_wall_2": concrete,
        "External_wall_3": brick,
        "External_wall_4": brick,
        "Internal_wall_1": ("Internal_wall", [*COLORS["internal_wall"]]),
        "Column_1": ("Column", [*COLORS["column"]]),
        "Floor_1": concrete,
        "Stair_1": concrete,
    }
    assert {key: value[0] for key, value in found.items()} == {
        key: value[0] for key, value in expected.items()
    }
    for key, (_, color) in found.items():
        assert color == expected[key][1]


@pytest.mark.parametrize("name", WRITERS)
def test_materials_stay_apart_when_their_names_do_not(tmp_path, name):
    """Names come from people: the same twice, one that a kind has as well, and other scripts."""
    names = ["Column", "column", "Red brick", "Red\nbrick", "½ stone & <b>", "ईंट", "木材 1", "\x00"]
    materials = [(f"m{index}", item, f"#0000{index:02x}") for index, item in enumerate(names)]
    walls = ["o0", "o1", "o2", "o3", "inner"]
    building = painted(
        materials,
        {"slab": "m5", "stair": "m6"},
        {key: f"m{index}" for index, key in enumerate(walls)},
    )
    found = read_materials(name, building, tmp_path)
    assert len({value[0] for value in found.values()}) == 8
    assert found["Column_1"][0].startswith("Column")
    assert found["Floor_1"][0] == "ईंट"
    assert found["Stair_1"][0] == "木材_1"
    if name == "dae":
        assert rules(tmp_path / "building.dae") >= SKETCHUP_M


def test_names_only_keep_characters_that_a_schema_accepts():
    """SketchUp checks a file against the schema. One wrong character is enough to refuse it."""
    schema = etree.XMLSchema(
        etree.XML(
            '<schema xmlns="http://www.w3.org/2001/XMLSchema">'
            '<element name="n" type="NCName"/></schema>'
        )
    )
    checked = 0
    for code in range(0x20, 0x10000):
        for text in (chr(code), f"a{chr(code)}"):
            result = plain(text)
            assert " " not in result
            if chr(code) in result and not chr(code).isascii():
                node = etree.Element("n")
                node.text = result
                assert schema.validate(node), hex(code)
                checked += 1
    assert checked > 60_000


def test_equal_materials_are_one(tmp_path):
    building = painted(
        [("a", "Brick", "#a5563f")], {"external_wall": "a", "internal_wall": "a"}, {}
    )
    assert [surface.name for surface in surfaces(building).values()] == [
        "Brick",
        "Column",
        "Floor",
        "Stair",
    ]


def test_a_material_that_does_not_exist_is_ignored():
    building = painted([], {"slab": "gone"}, {"o0": "gone"})
    assert all(element.material is None for element in building.elements)


@pytest.mark.parametrize("name", WRITERS)
def test_every_shade_is_kept_exactly(tmp_path, name):
    walls = ["o0", "o1", "o2", "o3", "inner", "post", "s"]
    for start in range(0, 256, len(walls)):
        shades = [min(start + index, 255) for index in range(len(walls))]
        building = painted(
            [
                (f"m{at}", f"Shade {at}", f"#{at:02x}{255 - at:02x}{at // 2:02x}")
                for at in {*shades}
            ],
            {},
            {key: f"m{at}" for key, at in zip(walls, shades, strict=True)},
        )
        found = dict(read_materials(name, building, tmp_path).values())
        for at in shades:
            assert found[f"Shade_{at}"] == [at, 255 - at, at // 2]
