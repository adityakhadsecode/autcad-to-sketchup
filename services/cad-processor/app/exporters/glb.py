"""Writes a building as binary glTF: metres, Y up, one named node for each element."""

from pathlib import Path

import numpy as np
import trimesh
from trimesh.visual import TextureVisuals
from trimesh.visual.material import PBRMaterial

from app.geometry.building import KIND_NAMES, Building, Element
from app.schemas.solid import CutOpening, SolidExtras, SolidKind

#: As on the screen (sRGB). Only to tell the kinds apart: choosing materials is up to the user.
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


def _linear(color: tuple[int, int, int]) -> list[int]:
    """The amount of light that a screen colour stands for, which is what glTF stores."""
    values = [value / 255.0 for value in color]
    return [
        round(255 * (value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4))
        for value in values
    ]


def _y_up(points: np.ndarray) -> np.ndarray:
    """A quarter turn around the X axis. North of the drawing points to -Z."""
    return np.column_stack([points[:, 0], points[:, 2], -points[:, 1]])


def _extras(element: Element, scale: float) -> SolidExtras:
    """What the file says about an element. Programs that do not know it ignore it."""
    openings = [
        CutOpening(
            id=cut.opening.id,
            kind=cut.opening.kind,
            corners=[(x * scale, -y * scale) for x, y in outline.exterior.coords[:-1]],
            bottom=cut.bottom * scale,
            top=cut.top * scale,
        )
        for cut, outline in element.openings
    ]
    return SolidExtras(kind=element.kind, id=element.id, openings=openings or None)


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
                baseColorFactor=[*_linear(COLORS[element.kind]), 255],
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
            metadata=_extras(element, scale).model_dump(exclude_defaults=True),
        )
    target.write_bytes(scene.export(file_type="glb"))
