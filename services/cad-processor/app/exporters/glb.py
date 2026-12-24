"""Writes a building as binary glTF: metres, Y up, one named node for each element."""

from pathlib import Path

import numpy as np
import trimesh
from trimesh.visual import TextureVisuals
from trimesh.visual.material import PBRMaterial

from app.exporters.scene import position, surface_of, surfaces
from app.geometry.building import KIND_NAMES, Building, Element
from app.schemas.solid import CutOpening, SolidExtras


def _linear(color: tuple[int, int, int]) -> list[float]:
    """The amount of light that a screen colour stands for, which is what glTF stores."""
    values = [value / 255.0 for value in color]
    return [
        round(value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4, 6)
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
    return SolidExtras(
        kind=element.kind, id=element.id, part_of=element.part_of, openings=openings or None
    )


def write_glb(building: Building, target: Path) -> None:
    scene = trimesh.Scene()
    scale = building.metres
    # The file has 32-bit coordinates, which are exact enough near the middle of the building. Its
    # place belongs to the node, which has 64 bits.
    place = np.eye(4)
    place[:3, 3] = _y_up(np.array([[*position(building), 0.0]]))[0]
    scene.graph.update(frame_from="world", frame_to="Building", matrix=place)

    used = surfaces(building)
    materials = {
        source: PBRMaterial(name=surface.name, metallicFactor=0.0, roughnessFactor=0.9)
        for source, surface in used.items()
    }
    groups = set()
    for element in building.elements:
        group = KIND_NAMES[element.kind][1]
        if group not in groups:
            groups.add(group)
            scene.graph.update(frame_from="Building", frame_to=group, matrix=np.eye(4))
        mesh = trimesh.Trimesh(
            _y_up(element.solid.vertices * scale),
            element.solid.triangles,
            process=False,
            visual=TextureVisuals(material=materials[surface_of(element)]),
        )
        scene.add_geometry(
            mesh,
            node_name=element.name,
            geom_name=element.name,
            parent_node_name=group,
            metadata=_extras(element, scale).model_dump(exclude_defaults=True),
        )
    colors = {surface.name: [*_linear(surface.color), 1.0] for surface in used.values()}

    def set_colors(tree: dict) -> None:
        """trimesh rounds colours to 8 bits, which changes dark ones visibly."""
        for material in tree["materials"]:
            material["pbrMetallicRoughness"]["baseColorFactor"] = colors[material["name"]]

    target.write_bytes(scene.export(file_type="glb", tree_postprocessor=set_colors))
