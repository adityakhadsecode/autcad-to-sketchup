"""Reads exported files again, with readers that others wrote where there are any.

All of them answer with the elements by their names, in the axes of the drawing and in metres.
"""

import collections
import zipfile

import collada
import numpy as np
import trimesh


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
