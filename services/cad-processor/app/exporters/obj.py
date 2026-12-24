"""Writes a building as Wavefront OBJ with its colours, both in one ZIP file.

For programs other than SketchUp, which cannot import OBJ. The format knows neither units nor which
way is up. Like most programs, this uses metres and Y up.
"""

import math
import zipfile
from pathlib import Path

from app.exporters.scene import numbers, plain, position, surface_of, surfaces
from app.geometry.building import Building
from app.geometry.solid import Face, Solid

#: The oldest date that a ZIP file can hold. The same building always gives the same file.
NO_DATE = (1980, 1, 1, 0, 0, 0)


def write_obj(building: Building, target: Path) -> None:
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, lines in (
            ("building.obj", _shapes(building)),
            ("building.mtl", _colors(building)),
        ):
            entry = zipfile.ZipInfo(name, NO_DATE)
            entry.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(entry, "\n".join(lines) + "\n")


def _colors(building: Building) -> list[str]:
    lines = []
    for surface in surfaces(building).values():
        color = numbers(round(value / 255.0, 4) for value in surface.color)
        lines += [f"newmtl {plain(surface.name)}", f"Kd {color}", "Ks 0 0 0", "illum 1", ""]
    return lines


def _shapes(building: Building) -> list[str]:
    lines = ["# Planform. Units: metres. Up: Y. North: -Z.", "mtllib building.mtl"]
    x, y = position(building)
    vertices = normals = 1
    used = surfaces(building)
    for element in building.elements:
        solid, name = element.solid, plain(element.name)
        # Some programs look for objects, others for groups.
        lines += [f"o {name}", f"g {name}"]
        for a, b, up in (solid.vertices * building.metres).tolist():
            lines.append(f"v {numbers((a + x, up, -(b + y)))}")
        lines += [
            f"vn {numbers((a, up, -b))}" for a, b, up in (face.normal for face in solid.faces)
        ]
        lines.append(f"usemtl {plain(used[surface_of(element)].name)}")
        for index, polygon in _polygons(solid):
            corners = " ".join(f"{corner + vertices}//{index + normals}" for corner in polygon)
            lines.append(f"f {corners}")
        vertices += len(solid.vertices)
        normals += len(solid.faces)
    return lines


def _polygons(solid: Solid):
    """Whole faces where every program divides them in the same way, triangles elsewhere."""
    whole = {index for index, face in enumerate(solid.faces) if _is_convex(solid, face)}
    for index in sorted(whole):
        yield index, solid.faces[index].loops[0]
    for index, triangle in zip(solid.face_of.tolist(), solid.triangles.tolist(), strict=True):
        if index not in whole:
            yield index, triangle


def _is_convex(solid: Solid, face: Face) -> bool:
    if len(face.loops) > 1:
        return False
    points = [solid.vertices[corner] for corner in face.loops[0]]
    for a, b, c in zip(points, points[1:] + points[:1], points[2:] + points[:2], strict=True):
        before, after = b - a, c - b
        turn = (
            face.normal[0] * (before[1] * after[2] - before[2] * after[1])
            + face.normal[1] * (before[2] * after[0] - before[0] * after[2])
            + face.normal[2] * (before[0] * after[1] - before[1] * after[0])
        )
        if turn <= 1e-6 * math.hypot(*before) * math.hypot(*after):
            return False
    return True
