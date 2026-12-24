"""Closed solids from layers. Checked with Trimesh, which shares no code with them."""

import itertools
import math
import random
from collections import Counter, defaultdict

import numpy as np
import pytest
import shapely
import trimesh
from shapely import Point, Polygon, affinity, box

from app.geometry.solid import Layer, Solid, stack

GRID = 1e-4


def mesh(solid: Solid) -> trimesh.Trimesh:
    return trimesh.Trimesh(solid.vertices, solid.triangles, process=False)


def assert_sound(solid: Solid) -> None:
    assert solid.problems(GRID) == []
    built = mesh(solid)
    assert built.is_watertight
    assert built.is_winding_consistent
    assert built.volume == pytest.approx(solid.expected_volume, rel=1e-6)
    # Each triangle looks the way that its face says.
    assert (built.area_faces > 0).all()


def normals(solid: Solid) -> list[tuple[float, float, float]]:
    return sorted(tuple(round(value, 6) + 0.0 for value in face.normal) for face in solid.faces)


def test_box_has_six_faces_and_eight_corners():
    solid = stack([Layer(0, 3000, box(0, 0, 5000, 200))], GRID)
    assert_sound(solid)
    assert (len(solid.faces), len(solid.vertices), len(solid.triangles)) == (6, 8, 12)
    assert normals(solid) == [
        (-1, 0, 0),
        (0, -1, 0),
        (0, 0, -1),
        (0, 0, 1),
        (0, 1, 0),
        (1, 0, 0),
    ]


def test_layers_with_the_same_area_leave_no_trace():
    area = box(0, 0, 5000, 200)
    solid = stack([Layer(0, 900, area), Layer(900, 2100, area), Layer(2100, 3000, area)], GRID)
    assert_sound(solid)
    assert (len(solid.faces), len(solid.vertices)) == (6, 8)


def test_window_is_a_hole_in_both_sides_of_the_wall():
    area = box(0, 0, 5000, 200)
    gap = area - box(1000, -1, 2200, 201)
    solid = stack([Layer(0, 900, area), Layer(900, 2100, gap), Layer(2100, 3000, area)], GRID)
    assert_sound(solid)
    # Six outside, and sill, head and two jambs inside the opening.
    assert len(solid.faces) == 10
    assert len(solid.vertices) == 16
    assert sorted(len(face.loops) for face in solid.faces) == [1] * 8 + [2] * 2


def test_door_is_a_notch():
    area = box(0, 0, 5000, 200)
    solid = stack([Layer(0, 2100, area - box(1000, -1, 1900, 201)), Layer(2100, 3000, area)], GRID)
    assert_sound(solid)
    front = [face for face in solid.faces if face.normal == pytest.approx((0, -1, 0))]
    assert [len(face.loops[0]) for face in front] == [8]
    # The underside of the wall is in two pieces, and the lintel has its own.
    assert sum(face.normal == (0, 0, -1) for face in solid.faces) == 3


def test_opening_through_the_whole_height_gives_two_pieces():
    area = box(0, 0, 5000, 200) - box(1000, -1, 1900, 201)
    solid = stack([Layer(0, 3000, area)], GRID)
    assert_sound(solid)
    assert len(solid.faces) == 12


def test_triangles_look_out_of_the_solid():
    solid = stack(
        [Layer(-150, 0, Point(0, 0).buffer(300)), Layer(0, 10, box(-50, -50, 50, 50))], GRID
    )
    assert_sound(solid)
    built = mesh(solid)
    by_direction = {(0, 0, 1): 0.0, (0, 0, -1): 0.0}
    for normal, area in zip(built.face_normals, built.area_faces, strict=True):
        key = tuple(int(value) for value in np.round(normal))
        if key in by_direction and abs(normal[2]) > 0.99:
            by_direction[key] += area
    # Seen from above and from below, the solid has the same size.
    assert by_direction[0, 0, 1] == pytest.approx(by_direction[0, 0, -1])


def test_broken_solids_are_noticed():
    def broken(**changes) -> list[str]:
        solid = stack([Layer(0, 3000, box(0, 0, 4000, 200))], GRID)
        for name, value in changes.items():
            setattr(solid, name, value(solid))
        return solid.problems(GRID)

    assert broken() == []
    assert broken(
        triangles=lambda solid: solid.triangles[1:], face_of=lambda solid: solid.face_of[1:]
    ) == ["the surface is not closed"]
    assert broken(expected_volume=lambda solid: solid.expected_volume * 1.001)[0].startswith(
        "the volume is 2.4e+09 instead of"
    )

    def without_area(solid):
        # A corner in the middle of an edge, as if the diagonal of a face ended there.
        vertices = solid.vertices.copy()
        a, b, c = solid.triangles[0]
        vertices[b] = (vertices[a] + vertices[c]) / 2
        return vertices

    assert "a triangle has no area" in broken(vertices=without_area)


def test_nothing_gives_no_solid():
    assert stack([], GRID) is None
    assert stack([Layer(0, 0, box(0, 0, 1, 1)), Layer(0, 5, Polygon())], GRID) is None


def test_island_that_touches_the_edge_of_its_hole():
    """The hole belongs to the area around it, not to the island in it."""
    rows = ["#####", "#..##", "#.#.#", "##..#", "#####"]
    area = shapely.union_all(
        [
            box(x, y, x + 1, y + 1)
            for y, row in enumerate(rows)
            for x, c in enumerate(row)
            if c == "#"
        ]
    )
    solid = stack([Layer(0, 1, area)], GRID)
    assert solid.problems(GRID) == []
    assert mesh(solid).volume == pytest.approx(area.area)


def test_corners_in_line_give_no_flat_triangles():
    steps = [(0, 0), (1, 0), (1, 1), (3, 1), (3, 3), (4, 3), (4, 4), (1, 4), (1, 3), (2, 3), (2, 2)]
    for angle in (0, 13, 45, 77.7):
        points = [(100 * x, 100 * y) for x, y in [*steps, (0, 2)]]
        area = affinity.rotate(Polygon(points), angle, origin=(0, 0))
        solid = stack([Layer(0, 100, area)], GRID)
        assert_sound(solid)


def squares(rng: random.Random, angle: float) -> shapely.Geometry:
    """Squares of a grid. Many touch in one point, lie in a line, or stand in holes of others."""
    chosen = [
        box(100 * x, 100 * y, 100 * x + 100, 100 * y + 100)
        for x in range(5)
        for y in range(5)
        if rng.random() < 0.5
    ]
    return affinity.rotate(shapely.union_all(chosen), angle, origin=(0, 0))


@pytest.mark.parametrize("seed", range(60))
def test_areas_that_touch_in_points_are_closed_too(seed):
    rng = random.Random(seed)
    angle = rng.choice([0, 0, 17.3, 45, rng.uniform(0, 360)])
    layers = [Layer(100 * i, 100 * i + 100, squares(rng, angle)) for i in range(rng.randint(1, 4))]
    solid = stack(layers, GRID)
    assert solid.problems(GRID) == []
    inside_matches(rng, mesh(solid), layers)
    # The edges of the faces fit together as well, not only those of the triangles.
    edges = Counter(
        edge
        for face in solid.faces
        for loop in face.loops
        for edge in zip(loop, [*loop[1:], loop[0]], strict=True)
    )
    assert all(edges[b, a] == count for (a, b), count in edges.items())


def random_area(rng: random.Random) -> shapely.Geometry:
    """Boxes at any angle, joined and cut, with holes and pieces."""

    def piece():
        width, depth = rng.uniform(50, 3000), rng.uniform(50, 3000)
        shape = box(0, 0, width, depth)
        if rng.random() < 0.2:
            shape = Point(0, 0).buffer(rng.uniform(50, 800), quad_segs=rng.choice([2, 8, 16]))
        angle = rng.choice([0, 0, 90, 45, rng.uniform(0, 360)])
        shape = affinity.rotate(shape, angle, origin=(0, 0))
        return affinity.translate(shape, rng.uniform(-2000, 2000), rng.uniform(-2000, 2000))

    area = shapely.union_all([piece() for _ in range(rng.randint(1, 5))])
    return area - shapely.union_all([piece() for _ in range(rng.randint(0, 3))])


@pytest.mark.parametrize("seed", range(150))
def test_random_layers_are_always_closed(seed):
    rng = random.Random(seed)
    heights = sorted({round(rng.uniform(0, 4000), 1) for _ in range(rng.randint(2, 6))})
    areas = [random_area(rng) for _ in range(rng.randint(1, 3))]
    layers = [Layer(low, high, rng.choice(areas)) for low, high in itertools.pairwise(heights)]
    solid = stack(layers, GRID)
    if solid is None:
        assert sum(layer.volume for layer in layers) == 0
        return
    assert solid.problems(GRID) == []
    built = mesh(solid)
    assert built.is_winding_consistent
    assert built.volume == pytest.approx(sum(layer.volume for layer in layers), rel=1e-6)
    inside_matches(rng, built, layers)


ALMOST = list(itertools.product(range(20), [1e-5, 1e-4, 1e-3, 0.01, 0.3]))
#: Slits and faces as narrow as the grid, where an edge can run exactly over another corner.
ALMOST += [(4338, 1e-4), (5234, 1e-4), (5618, 1e-4), (6723, 2e-4), (8969, 3e-5)]


@pytest.mark.parametrize(("seed", "noise"), ALMOST)
def test_layers_that_almost_fit_are_closed_too(seed, noise):
    """The same area in every layer, with each corner somewhere else by a hair."""
    rng = random.Random(seed)
    area = random_area(rng)
    layers = []
    for level in range(4):
        shift = defaultdict(lambda: (rng.gauss(0, noise), rng.gauss(0, noise)))
        shaken = shapely.transform(
            area, lambda points, shift=shift: points + [shift[tuple(point)] for point in points]
        )
        shaken = shapely.make_valid(shaken, method="structure", keep_collapsed=False)
        layers.append(Layer(level * 100.0, level * 100.0 + 100.0, shaken))
    if area.is_empty:
        return
    solid = stack(layers, GRID)
    assert solid.problems(GRID) == []
    assert solid.volume == pytest.approx(sum(layer.volume for layer in layers), rel=1e-5)
    assert mesh(solid).is_winding_consistent


def inside_matches(rng: random.Random, built: trimesh.Trimesh, layers: list[Layer]) -> None:
    """Points are inside the surface exactly where a layer covers them."""
    low, high = built.bounds
    points = np.array(
        [[rng.uniform(low[i] - 50, high[i] + 50) for i in range(3)] for _ in range(60)]
    )
    expected = [
        any(
            layer.bottom < z < layer.top and shapely.contains_xy(layer.area, x, y)
            for layer in layers
        )
        for x, y, z in points
    ]
    assert (np.round(winding(points, built)) == expected).all()


def winding(points: np.ndarray, built: trimesh.Trimesh) -> np.ndarray:
    """How often the surface goes around each point: 1 inside, 0 outside, whatever its shape."""
    corners = built.triangles[None] - points[:, None, None]
    a, b, c = corners[:, :, 0], corners[:, :, 1], corners[:, :, 2]
    la, lb, lc = (np.linalg.norm(item, axis=2) for item in (a, b, c))
    top = np.einsum("ijk,ijk->ij", a, np.cross(b, c))
    bottom = (
        la * lb * lc
        + np.einsum("ijk,ijk->ij", a, b) * lc
        + np.einsum("ijk,ijk->ij", b, c) * la
        + np.einsum("ijk,ijk->ij", c, a) * lb
    )
    return 2 * np.arctan2(top, bottom).sum(axis=1) / (4 * math.pi)
