"""The files for other programs, read again by readers that others wrote."""

import collections
import zipfile
from datetime import UTC, datetime

import collada
import numpy as np
import pytest
import trimesh
from collada.schema import ColladaValidator
from lxml import etree

from app.exporters.dae import NAMESPACE, write_dae
from app.exporters.files import WRITERS, write_files
from app.exporters.obj import write_obj
from app.exporters.scene import COLORS, offset
from app.geometry.building import Building, build
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT
from tests.test_building import DIFFICULT, column, disturbed, with_heights
from tests.test_plan import house, model, opening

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
]


def everything(origin=(0.0, 0.0), angle=0.0) -> Building:
    """A building with each kind of element and opening."""
    openings = [
        opening("door", "inner", 1000, 900),
        opening("window", "o0", 1500, 1200, "window"),
    ]
    columns = [column("post", origin[0] + 1500, origin[1] + 2000)] if not angle else []
    return build(with_heights(model(house(origin, angle), openings, columns), slab=200))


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
    heights = {
        name: None if value is None else value * scale
        for name, value in building_model.heights.model_dump().items()
    }
    return building_model.model_copy(
        update={"unit": unit, "walls": walls, "heights": m.Heights(**heights)}
    )


# --- Readers. All of them answer in the axes of the drawing and in metres. ---


def read_dae(path) -> dict[str, trimesh.Trimesh]:
    """What is in the scene, by the name of the component."""
    document = collada.Collada(str(path))
    assert document.assetInfo.unitmeter == 1.0
    assert document.assetInfo.upaxis == "Z_UP"
    found = {}
    for bound in document.scene.objects("geometry"):
        for part in bound.primitives():
            assert bound.original.name not in found
            found[bound.original.name] = part.vertex[part.vertex_index]
    return {name: solid_of(triangles) for name, triangles in found.items()}


def read_obj(path) -> dict[str, trimesh.Trimesh]:
    """A reader of its own, because Trimesh joins or renames the objects."""
    with zipfile.ZipFile(path) as archive:
        assert archive.testzip() is None
        assert archive.namelist() == ["building.obj", "building.mtl"]
        lines = archive.read("building.obj").decode().splitlines()
    points, found, name = [], collections.defaultdict(list), None
    for line in lines:
        kind, _, rest = line.partition(" ")
        if kind == "o":
            assert rest not in found
            name = rest
        elif kind == "v":
            x, up, z = map(float, rest.split())
            points.append((x, -z, up))
        elif kind == "f":
            corners = [points[int(corner.split("//")[0]) - 1] for corner in rest.split()]
            # What every program does with polygons that are convex.
            for i in range(1, len(corners) - 1):
                found[name].append((corners[0], corners[i], corners[i + 1]))
    return {name: solid_of(np.array(triangles)) for name, triangles in found.items()}


def read_glb(path) -> dict[str, trimesh.Trimesh]:
    scene = trimesh.load(path, file_type="glb")
    turn = np.array([[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]], dtype=float)
    return {
        mesh.metadata["name"].replace(" ", "_"): mesh.apply_transform(turn) for mesh in scene.dump()
    }


READERS = {"glb": read_glb, "dae": read_dae, "obj": read_obj}


def solid_of(triangles: np.ndarray) -> trimesh.Trimesh:
    mesh = trimesh.Trimesh(triangles.reshape(-1, 3), np.arange(len(triangles) * 3).reshape(-1, 3))
    mesh.merge_vertices(digits_vertex=6)
    return mesh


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
    start = [origin[0] / 1000 - 0.15 - away[0], origin[1] / 1000 - 0.15 - away[1], -0.2]
    assert low == pytest.approx(start, abs=1e-5)
    assert high - low == pytest.approx([5.3, 4.3, 3.2], abs=1e-5)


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
    }
    assert shown == expected
    used = {
        bound.original.name: part.material.name
        for bound in document.scene.objects("geometry")
        for part in bound.primitives()
    }
    assert used == {name: name.rsplit("_", 1)[0] for name in NAMES}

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
