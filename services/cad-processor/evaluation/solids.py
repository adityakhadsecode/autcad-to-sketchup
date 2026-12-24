"""Measures the 3D model on random plans: from the true plan, and from a drawing of it.

Usage: python -m evaluation.solids [--plans N] [--first SEED] [--format glb|dae|obj]

The truth is worked out here with plain Shapely areas for each height, not with the geometry engine.
"""

import argparse
import itertools
import os
import random
import tempfile
import time
from collections import defaultdict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import shapely
import trimesh
from shapely import Polygon

from app.detection.detect import detect
from app.exporters.files import WRITERS
from app.exporters.scene import offset
from app.geometry.building import build
from app.pipeline import ParseOptions, parse_drawing
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT
from evaluation.__main__ import LANGUAGE, STYLES
from evaluation.draw import draw, dxf_bytes
from evaluation.plans import Plan, _column_shape, random_plan
from evaluation.readers import READERS

SOURCE = m.Source(method="user", confidence=1, entity_ids=[], evidence=[])


def random_heights(seed: int) -> dict[str, float]:
    rng = random.Random(seed)
    wall = rng.randrange(2300, 4200, 50)
    return {
        "wall": wall,
        "door": rng.randrange(1950, 2250, 10),
        "window_sill": rng.randrange(0, 1300, 50),
        "window_head": rng.randrange(1900, 2300, 25),
        "opening": rng.choice([wall, rng.randrange(2000, 2300, 10)]),
        "slab": rng.randrange(100, 350, 10),
    }


def true_model(plan: Plan, heights: dict[str, float]) -> m.BuildingModel:
    return m.BuildingModel(
        unit="mm",
        heights=m.Heights(**heights),
        walls=[
            m.Wall(id=f"w{i}", start=w.start, end=w.end, thickness=w.thickness, source=SOURCE)
            for i, w in enumerate(plan.walls)
        ],
        openings=[
            m.Opening(
                id=f"o{i}",
                kind=o.kind,
                wall_id=f"w{o.wall}",
                position=o.position,
                width=o.width,
                source=SOURCE,
            )
            for i, o in enumerate(plan.openings)
        ],
        columns=[
            m.Column(
                id=f"c{i}",
                shape=m.CircleShape(center=c.center, radius=c.size / 2)
                if c.round
                else m.PolygonShape(points=list(_column_shape(c).exterior.coords)[:-1]),
                source=SOURCE,
            )
            for i, c in enumerate(plan.columns)
        ],
        stairs=[],
        rooms=[],
    )


class Truth:
    """What is solid at each height, in metres."""

    def __init__(self, plan: Plan, heights: dict[str, float]) -> None:
        columns = shapely.union_all([_column_shape(column) for column in plan.columns])
        inner = [plan.wall_shape(i) for i, wall in enumerate(plan.walls) if not wall.external]
        walls = shapely.union_all([plan.external_shape(), *inner])
        outline = shapely.union_all([Polygon(p.exterior) for p in shapely.get_parts(walls)])
        cuts = []
        for item in plan.openings:
            low = heights["window_sill"] if item.kind == "window" else 0.0
            high = heights["window_head" if item.kind == "window" else item.kind]
            cuts.append((low, high, plan.opening_shape(item)))
        levels = sorted({0.0, heights["wall"], *(edge for cut in cuts for edge in cut[:2])})
        whole = shapely.union_all([outline, columns])
        self.layers = [(-heights["slab"], 0.0, shapely.union_all([_filled(whole)]))]
        for low, high in itertools.pairwise(levels):
            gaps = [shape for bottom, top, shape in cuts if bottom <= low and top >= high]
            solid = shapely.union_all([walls - shapely.union_all(gaps), columns])
            self.layers.append((low, high, solid))
        self.volume = sum(area.area * (high - low) for low, high, area in self.layers) / 1e9

    def covers(self, points: np.ndarray) -> np.ndarray:
        inside = np.zeros(len(points), dtype=bool)
        x, y, z = points.T * 1000.0
        for low, high, area in self.layers:
            inside |= (z > low) & (z < high) & shapely.contains_xy(area, x, y)
        return inside

    def sample(self, rng: np.random.Generator, count: int) -> np.ndarray:
        """Points close to faces, where mistakes show, half a centimetre away from them."""
        found = []
        for low, high, area in self.layers:
            for near in (area.buffer(5.0), area.buffer(-5.0)):
                if near.is_empty:
                    continue
                along = rng.uniform(0, near.boundary.length, count // len(self.layers) // 2)
                spots = shapely.get_coordinates(
                    shapely.line_interpolate_point(near.boundary, along)
                )
                heights = rng.uniform(low, high, len(spots))
                found.append(np.column_stack([spots, heights]))
        return np.concatenate(found) / 1000.0


def _filled(shape):
    return shapely.union_all([Polygon(part.exterior) for part in shapely.get_parts(shape)])


def read_back(building, folder: str, name: str) -> tuple[list[trimesh.Trimesh], np.ndarray]:
    """The meshes of the file, and what to add to get to the drawing."""
    path = Path(folder) / f"model.{name}"
    WRITERS[name](building, path)
    return list(READERS[name](path).values()), np.array([*offset(building), 0.0])


def how_many(points: np.ndarray, meshes: list[trimesh.Trimesh]) -> np.ndarray:
    """In how many solids each point is, by the solid angle of their triangles."""
    total = np.zeros(len(points))
    for mesh in meshes:
        near = ((points > mesh.bounds[0]) & (points < mesh.bounds[1])).all(axis=1)
        if not near.any():
            continue
        corners = mesh.triangles[None] - points[near][:, None, None]
        a, b, c = corners[:, :, 0], corners[:, :, 1], corners[:, :, 2]
        la, lb, lc = (np.linalg.norm(item, axis=2) for item in (a, b, c))
        top = np.einsum("ijk,ijk->ij", a, np.cross(b, c))
        bottom = la * lb * lc + np.einsum("ijk,ijk->ij", a, b) * lc
        bottom += np.einsum("ijk,ijk->ij", b, c) * la + np.einsum("ijk,ijk->ij", c, a) * lb
        total[near] += np.round(np.arctan2(top, bottom).sum(axis=1) / (2 * np.pi))
    return total


def check(building_model: m.BuildingModel, truth: Truth, seed: int, name: str, place=None) -> dict:
    started = time.perf_counter()
    building = build(building_model)
    elapsed = time.perf_counter() - started
    with tempfile.TemporaryDirectory() as folder:
        meshes, away = read_back(building, folder, name)
    points = truth.sample(np.random.default_rng(seed), 600)
    expected = truth.covers(points)
    drawn = points if place is None else np.column_stack([place(points[:, :2]), points[:, 2]])
    found = how_many(drawn - away, meshes)
    return {
        "solids": len(meshes),
        "closed": sum(mesh.is_watertight and mesh.is_winding_consistent for mesh in meshes),
        "volume": abs(sum(mesh.volume for mesh in meshes) - truth.volume) / truth.volume,
        "right": float(np.mean((found > 0) == expected)),
        "overlap": int((found > 1).sum()),
        "seconds": elapsed,
    }


def from_truth(job: tuple[int, str]) -> tuple[str, dict]:
    seed, file = job
    plan, heights = random_plan(seed), random_heights(seed)
    return "true plan", check(true_model(plan, heights), Truth(plan, heights), seed, file)


def read_drawing(name: str, seed: int):
    """The model that is found in a drawing of this plan, with all heights, and where things are.

    Two functions lead from the plan in metres to the drawing, and from the model to the plan.
    """
    style = STYLES[name]
    plan = random_plan(seed, LANGUAGE.get(style.layers, "en"))
    heights = random_heights(seed)
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "plan.dxf"
        path.write_bytes(dxf_bytes(draw(plan, style, seed)))
        drawing = parse_drawing(path, ParseOptions())
    found = detect(drawing, m.DetectionOptions(unit=style.unit)).model
    scale = MM_PER_UNIT[style.unit]
    given = {key: value / scale for key, value in heights.items()}
    turn = np.deg2rad(style.rotation)
    matrix = np.array([[np.cos(turn), -np.sin(turn)], [np.sin(turn), np.cos(turn)]])
    shift = np.array(style.offset) / 1000.0
    lines = [shapely.LineString([wall.start, wall.end]) for wall in plan.walls]

    def thickness(wall: m.Wall) -> float:
        """What a user would enter for a wall that is drawn as one line."""
        middle = (np.array(wall.start) + np.array(wall.end)) / 2.0 * scale
        point = shapely.Point((middle - shift * 1000.0) @ matrix)
        nearest = min(range(len(lines)), key=lambda i: lines[i].distance(point))
        return plan.walls[nearest].thickness / scale

    walls = [
        wall if wall.thickness else wall.model_copy(update={"thickness": thickness(wall)})
        for wall in found.walls
    ]
    ready = found.model_copy(update={"heights": m.Heights(**given), "walls": walls})

    def place(points: np.ndarray) -> np.ndarray:
        return points @ matrix.T + shift

    def back(points: np.ndarray) -> np.ndarray:
        return (points * scale - shift * 1000.0) @ matrix

    return ready, plan, heights, place, back


def from_drawing(job: tuple[str, int, str]) -> tuple[str, dict]:
    name, seed, file = job
    ready, plan, heights, place, _ = read_drawing(name, seed)
    try:
        return name, check(ready, Truth(plan, heights), seed, file, place)
    except Exception as error:
        return name, {"failed": f"#{seed}: {error}"}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--plans", type=int, default=20)
    parser.add_argument("--first", type=int, default=1)
    parser.add_argument("--format", choices=list(WRITERS), default="glb")
    options = parser.parse_args()
    seeds = range(options.first, options.first + options.plans)
    results: dict[str, list[dict]] = defaultdict(list)
    with ProcessPoolExecutor(os.cpu_count()) as pool:
        for name, result in pool.map(
            from_truth, [(seed, options.format) for seed in seeds], chunksize=4
        ):
            results[name].append(result)
        jobs = [(name, seed, options.format) for name in STYLES for seed in seeds]
        for name, result in pool.map(from_drawing, jobs, chunksize=4):
            results[name].append(result)
    print(f"{'':28}built  closed solids  points right  worst  volume off  worst  overlaps")
    for name, items in results.items():
        done = [item for item in items if "failed" not in item]
        for item in items:
            if "failed" in item:
                print(f"  {name} {item['failed']}")
        if not done:
            continue
        right, volume = [item["right"] for item in done], [item["volume"] for item in done]
        print(
            f"{name:28}{len(done)}/{len(items)}"
            f"{sum(i['closed'] for i in done):8}/{sum(i['solids'] for i in done):<6}"
            f"{100 * np.mean(right):11.2f}%{100 * min(right):7.1f}%"
            f"{100 * np.mean(volume):9.3f}%{100 * max(volume):7.2f}%"
            f"{sum(i['overlap'] for i in done):8}"
        )
    times = [item["seconds"] for items in results.values() for item in items if "seconds" in item]
    print(f"{1000 * np.mean(times):.0f} ms on average, {1000 * max(times):.0f} ms at most")


if __name__ == "__main__":
    main()
