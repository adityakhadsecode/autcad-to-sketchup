"""Writes a building as COLLADA 1.4.1: metres, Z up, one component for each element.

This is the file for SketchUp, so it is built like the files that SketchUp writes itself: every
component is a node in `library_nodes`, and the scene refers to it. SketchUp checks the file against
the COLLADA schema and joins the triangles in one plane to one face. Faces with holes could also be
written as they are, but several programs leave those out.

Blender is less tolerant than the schema. It only finds nodes that were defined before, and forgets
where the nodes around a component are. So elements come before their groups, and each has its own
position. See docs/geometry.md.
"""

from datetime import UTC, datetime
from pathlib import Path
from xml.etree import ElementTree as ET

import numpy as np

from app.exporters.scene import kinds, numbers, plain, position, surface_of, surfaces
from app.geometry.building import KIND_NAMES, Building, Element

NAMESPACE = "http://www.collada.org/2005/11/COLLADASchema"


def write_dae(building: Building, target: Path, created: datetime | None = None) -> None:
    root = ET.Element("COLLADA", xmlns=NAMESPACE, version="1.4.1")
    _asset(root, created or datetime.now(UTC))
    effects = _sub(root, "library_effects")
    materials = _sub(root, "library_materials")
    geometries = _sub(root, "library_geometries")
    nodes = _sub(root, "library_nodes")
    scenes = _sub(root, "library_visual_scenes")

    present = kinds(building)
    used = surfaces(building)
    for surface in used.values():
        effect = _sub(effects, "effect", id=f"{surface.key}-effect")
        technique = _sub(_sub(effect, "profile_COMMON"), "technique", sid="COMMON")
        color = [*(value / 255.0 for value in surface.color), 1.0]
        _sub(_sub(_sub(technique, "lambert"), "diffuse"), "color").text = numbers(
            round(value, 4) for value in color
        )
        material = _sub(materials, "material", id=surface.key, name=plain(surface.name))
        _sub(material, "instance_effect", url=f"#{surface.key}-effect")

    scene = _sub(scenes, "visual_scene", id="scene", name="Building")
    building_node = _sub(scene, "node", id="building", name="Building")
    place = position(building)
    groups = {kind: ET.Element("node", id=f"{kind}-group") for kind in present}
    for number, element in enumerate(building.elements, start=1):
        key, name = f"element-{number}", plain(element.name)
        _geometry(geometries, key, name, element, building.metres)
        node = _sub(nodes, "node", id=key, name=name)
        instance = _sub(node, "instance_geometry", url=f"#{key}-mesh")
        binding = _sub(_sub(instance, "bind_material"), "technique_common")
        surface = used[surface_of(element)]
        _sub(binding, "instance_material", symbol="surface", target=f"#{surface.key}")
        _refer(groups[element.kind], name, key, place)
    for kind, group in groups.items():
        name = plain(KIND_NAMES[kind][1])
        group.set("name", name)
        nodes.append(group)
        _refer(building_node, name, f"{kind}-group", (0.0, 0.0))

    _sub(_sub(root, "scene"), "instance_visual_scene", url="#scene")
    ET.ElementTree(root).write(target, encoding="utf-8", xml_declaration=True)


def _asset(root: ET.Element, created: datetime) -> None:
    asset = _sub(root, "asset")
    _sub(_sub(asset, "contributor"), "authoring_tool").text = "Planform"
    for name in ("created", "modified"):
        _sub(asset, name).text = created.strftime("%Y-%m-%dT%H:%M:%SZ")
    _sub(asset, "unit", name="meter", meter="1")
    _sub(asset, "up_axis").text = "Z_UP"


def _geometry(parent: ET.Element, key: str, name: str, element: Element, scale: float) -> None:
    solid = element.solid
    mesh = _sub(_sub(parent, "geometry", id=f"{key}-mesh", name=name), "mesh")
    normals, normal_of = np.unique(
        np.array([face.normal for face in solid.faces]).round(9) + 0.0, axis=0, return_inverse=True
    )
    _source(mesh, f"{key}-positions", solid.vertices * scale)
    _source(mesh, f"{key}-normals", normals)
    vertices = _sub(mesh, "vertices", id=f"{key}-vertices")
    _sub(vertices, "input", semantic="POSITION", source=f"#{key}-positions")
    triangles = _sub(mesh, "triangles", material="surface", count=str(len(solid.triangles)))
    _sub(triangles, "input", semantic="VERTEX", source=f"#{key}-vertices", offset="0")
    _sub(triangles, "input", semantic="NORMAL", source=f"#{key}-normals", offset="1")
    corners = np.empty((len(solid.triangles), 3, 2), dtype=np.int64)
    corners[:, :, 0] = solid.triangles
    corners[:, :, 1] = normal_of.reshape(-1)[solid.face_of][:, None]
    _sub(triangles, "p").text = " ".join(map(str, corners.ravel().tolist()))


def _source(mesh: ET.Element, key: str, points: np.ndarray) -> None:
    source = _sub(mesh, "source", id=key)
    values = _sub(source, "float_array", id=f"{key}-array", count=str(points.size))
    values.text = numbers(points.ravel().tolist())
    accessor = _sub(
        _sub(source, "technique_common"),
        "accessor",
        source=f"#{key}-array",
        count=str(len(points)),
        stride="3",
    )
    for axis in "XYZ":
        _sub(accessor, "param", name=axis, type="float")


def _refer(parent: ET.Element, name: str, key: str, place: tuple[float, float]) -> None:
    x, y = place
    node = _sub(parent, "node", name=name)
    _sub(node, "matrix").text = numbers([1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, 0, 0, 0, 0, 1])
    _sub(node, "instance_node", url=f"#{key}")


def _sub(parent: ET.Element, tag: str, **attributes: str) -> ET.Element:
    return ET.SubElement(parent, tag, attributes)
