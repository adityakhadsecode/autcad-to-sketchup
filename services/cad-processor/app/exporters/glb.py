"""Writes a building as binary glTF: metres, Y up, one named node for each element."""

from pathlib import Path

import numpy as np
import trimesh
from trimesh.visual import TextureVisuals
from trimesh.visual.material import PBRMaterial

from app.geometry.building import KIND_NAMES, Building
from app.schemas.solid import SolidKind

#: Only to tell the kinds apart. Choosing materials is up to the user.
COLORS: dict[SolidKind, tuple[int, int, int]] = {
    "external_wall": (214, 209, 200),
    "internal_wall": (236, 233, 227),
    "wall": (225, 221, 214),
    "column": (168, 172, 178),
    "slab": (150, 146, 140),
}
#: Drawings at survey coordinates are moved by whole kilometres. Floors of one building drawn in
#: different files usually move by the same amount, so they still fit on each other.
OFFSET_M = 1000.0


def offset(building: Building) -> tuple[float, float]:
    """What was taken off the coordinates of the drawing, in metres."""
    x, y = (round(value * building.metres / OFFSET_M) * OFFSET_M for value in building.origin)
    return x, y


def _y_up(points: np.ndarray) -> np.ndarray:
    """A quarter turn around the X axis. North of the drawing points to -Z."""
    return np.column_stack([points[:, 0], points[:, 2], -points[:, 1]])


def write_glb(building: Building, target: Path) -> None:
    scene = trimesh.Scene()
    scale = building.metres
    away = offset(building)
    # The file has 32-bit coordinates, which are exact enough near the middle of the building. Its
    # place belongs to the node, which has 64 bits.
    place = np.eye(4)
    origin = np.array([[*(np.array(building.origin) * scale - away), 0.0]])
    place[:3, 3] = _y_up(origin)[0]
    scene.graph.update(frame_from="world", frame_to="Building", matrix=place)

    materials = {}
    for element in building.elements:
        single, group = KIND_NAMES[element.kind]
        if element.kind not in materials:
            materials[element.kind] = PBRMaterial(
                name=single,
                baseColorFactor=[*COLORS[element.kind], 255],
                metallicFactor=0.0,
                roughnessFactor=0.9,
            )
            scene.graph.update(frame_from="Building", frame_to=group, matrix=np.eye(4))
        mesh = trimesh.Trimesh(
            _y_up(element.solid.vertices * scale),
            element.solid.triangles,
            process=False,
            visual=TextureVisuals(material=materials[element.kind]),
        )
        scene.add_geometry(
            mesh,
            node_name=element.name,
            geom_name=element.name,
            parent_node_name=group,
            metadata={"kind": element.kind} | ({"id": element.id} if element.id else {}),
        )
    target.write_bytes(scene.export(file_type="glb"))
