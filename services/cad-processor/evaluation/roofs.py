"""Measures roofs on random plans: from the true plan, and from a drawing of it.

Usage: python -m evaluation.roofs [--plans N] [--first SEED] [--format glb|dae|obj]

Nearly all walls of these plans are at right angles. There, the height of a roof has a second
definition, which is used here as the truth: how large a square around a place can be until it
reaches an eave. Where there is a gable, the building is taken to go on behind it.
"""

import argparse
import itertools
import math
import os
import random
import tempfile
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import shapely
from shapely import Polygon

from app.exporters.files import WRITERS
from app.geometry.building import Building, build
from app.geometry.plan import build_plan
from app.schemas import model as m
from app.schemas.ir import MM_PER_UNIT
from evaluation.__main__ import STYLES
from evaluation.plans import _column_shape, random_plan
from evaluation.solids import (
    Truth,
    how_many,
    random_heights,
    read_back,
    read_drawing,
    true_model,
)


def _same(a, b, c, d) -> bool:
    return bool(np.abs(a - c).max() < 1.0 and np.abs(b - d).max() < 1.0)


def random_roof(rng: random.Random) -> dict:
    form = rng.choice(["flat", "shed", "gable", "gable", "hip"])
    return {
        "form": form,
        "pitch": rng.randrange(5, 60),
        "overhang": rng.choice([0, 0, rng.randrange(50, 1200, 10)]),
        "thickness": rng.randrange(80, 450, 10) if form == "flat" or rng.random() < 0.7 else None,
        "direction": rng.choice([0, 90, 180, 270, rng.randrange(360)]),
    }


class RoofTruth:
    """What is solid at a place, with the plan in millimetres and at right angles."""

    def __init__(self, plan, heights, roof: dict, gables: list[tuple]) -> None:
        self.below, self.roof, self.top = Truth(plan, heights), roof, float(heights["wall"])
        walls = plan.external_shape()
        self.outline = shapely.union_all([Polygon(p.exterior) for p in shapely.get_parts(walls)])
        self.edge = self.outline.buffer(roof["overhang"], join_style="mitre")
        columns = [_column_shape(column) for column in plan.columns]
        self.columns = shapely.union_all(columns)
        inside = [shape for shape in columns if shape.intersection(walls).area > 1.0]
        self.rising = shapely.union_all([walls, *inside]).intersection(self.outline)
        self.steep = math.tan(math.radians(roof["pitch"]))
        self.gables = gables
        sides = np.diff(shapely.get_coordinates(self.edge), axis=0)
        self.is_square = (np.abs(sides).min(axis=1) < 1.0).all()

    @property
    def is_known(self) -> bool:
        convex = self.edge.convex_hull.area - self.edge.area < 1.0
        return self.roof["form"] in ("flat", "shed") or self.is_square or convex

    def depth(self, xy: np.ndarray) -> np.ndarray:
        roof = self.roof
        if roof["form"] == "shed":
            angle = math.radians(roof["direction"])
            fall = xy @ np.array([math.cos(angle), math.sin(angle)])
            corners = shapely.get_coordinates(self.edge) @ [math.cos(angle), math.sin(angle)]
            return corners.max() - fall
        gables = [np.array(gable) for gable in self.gables]
        eaves = [
            (a, b)
            for ring in (self.edge.exterior, *self.edge.interiors)
            for a, b in itertools.pairwise(shapely.get_coordinates(ring))
            if not any(_same(a, b, *gable) or _same(b, a, *gable) for gable in gables)
        ]
        result = np.full(len(xy), np.inf)
        if not self.is_square:
            # Without a corner that points inwards, the closest line of an eave decides.
            for a, b in eaves:
                (dx, dy), away = (b - a) / math.dist(a, b), xy - a
                result = np.minimum(result, np.abs(away @ [-dy, dx]))
            return result
        for a, b in eaves:
            low, high = np.minimum(a, b), np.maximum(a, b)
            for end in (point for gable in gables for point in gable):
                for corner, other in ((a, b), (b, a)):
                    if np.abs(end - corner).max() < 1.0:
                        ahead = end + np.sign(np.round(corner - other)) * 1e5
                        low, high = np.minimum(low, ahead), np.maximum(high, ahead)
            away = np.maximum(np.maximum(low - xy, xy - high), 0.0).max(axis=1)
            result = np.minimum(result, away)
        return result

    def limits(self, xy: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """Underside and top of the roof."""
        roof = self.roof
        if roof["form"] == "flat":
            level = np.full(len(xy), self.top)
            return level, level + roof["thickness"]
        rise = self.depth(xy) * self.steep
        if roof["thickness"] is None:
            return np.full(len(xy), self.top), self.top + rise
        low = self.top - roof["overhang"] * self.steep + rise
        return low, low + roof["thickness"] / math.cos(math.radians(roof["pitch"]))

    def covers(self, points: np.ndarray) -> np.ndarray:
        xy, z = points[:, :2] * 1000.0, points[:, 2] * 1000.0
        low, high = self.limits(xy)
        roofed = shapely.contains_xy(self.edge, xy)
        solid = self.below.covers(points) & (~roofed | (z < low))
        solid |= roofed & (z > low) & (z < high)
        return solid | (shapely.contains_xy(self.rising, xy) & (z > self.top) & (z < low))

    def sample(self, rng: np.random.Generator, count: int) -> np.ndarray:
        """Places close to walls and edges, at heights close to faces, and some in between."""
        lines = [
            shape.buffer(by, join_style="mitre").boundary
            for shape in (self.edge, self.rising, self.columns)
            for by in (-5.0, 5.0)
            if not shape.is_empty
        ]
        spots = [
            shapely.get_coordinates(
                shapely.line_interpolate_point(line, rng.uniform(0, line.length, count // 12))
            )
            for line in lines
        ]
        x0, y0, x1, y1 = self.edge.bounds
        spots.append(np.column_stack([rng.uniform(x0, x1, count), rng.uniform(y0, y1, count)]))
        xy = np.concatenate(spots)
        low, high = self.limits(xy)
        near = rng.choice([-8.0, 8.0], len(xy)) / math.cos(math.radians(self.roof["pitch"]))
        between = self.top + rng.uniform(-0.3, 1.0, len(xy)) * np.clip(high - self.top, 0, 1e5)
        height = np.choose(
            rng.integers(0, 4, len(xy)), [low + near, high + near, between, self.top + near]
        )
        return np.column_stack([xy, height]) / 1000.0


def prepared(model: m.BuildingModel, roof: dict, turn: float, rng: random.Random):
    """The model with this roof, in its own unit and direction, and a few walls with a wish."""
    scale = MM_PER_UNIT[model.unit]
    chosen = m.Roof(
        form=roof["form"],
        pitch=roof["pitch"],
        overhang=roof["overhang"] / scale,
        thickness=roof["thickness"] and roof["thickness"] / scale,
        direction=(roof["direction"] + turn) % 360,
    )
    walls = [
        wall.model_copy(update={"roof_side": rng.choice(["slope", "gable"])})
        if rng.random() < 0.12
        else wall
        for wall in model.walls
    ]
    return model.model_copy(update={"roof": chosen, "walls": walls})


def check(
    model: m.BuildingModel, plan, heights, roof: dict, seed: int, name: str, place, back
) -> dict:
    resolved = build_plan(model)
    issues = Counter(issue.code for issue in resolved.roof_issues)
    building: Building = build(model)
    origin = np.array(building.origin)
    sides = [side for part in resolved.roof.parts for side in part.sides] if resolved.roof else []
    gables = [
        tuple(map(tuple, back(np.array([side.start, side.end]) + origin)))
        for side in sides
        if side.gable
    ]
    truth = RoofTruth(plan, heights, roof, gables)
    with tempfile.TemporaryDirectory() as folder:
        meshes, away = read_back(building, folder, name)
    points = truth.sample(np.random.default_rng(seed), 500)
    expected = truth.covers(points)
    drawn = np.column_stack([place(points[:, :2]), points[:, 2]])
    found = how_many(drawn - away, meshes)
    built = any(element.kind == "roof" for element in building.elements)
    return {
        "roof": built,
        "solids": len(meshes),
        "closed": sum(mesh.is_watertight and mesh.is_winding_consistent for mesh in meshes),
        "right": float(np.mean((found > 0) == expected)) if built and truth.is_known else 1.0,
        "skipped": not truth.is_known,
        "overlap": int((found > 1).sum()),
        "gables": len(gables),
        "issues": issues,
        "form": roof["form"],
    }


def run(job: tuple[str, int, str]) -> tuple[str, int, dict]:
    style, seed, file = job
    rng = random.Random(seed * 7 + 1)
    roof = random_roof(rng)
    try:
        if style == "true plan":
            plan, heights = random_plan(seed), random_heights(seed)
            model = prepared(true_model(plan, heights), roof, 0.0, rng)
            result = check(model, plan, heights, roof, seed, file, lambda xy: xy, lambda xy: xy)
        else:
            model, plan, heights, place, back = read_drawing(style, seed)
            model = prepared(model, roof, STYLES[style].rotation, rng)
            result = check(model, plan, heights, roof, seed, file, place, back)
    except Exception as error:
        result = {"failed": f"{type(error).__name__}: {error}", "form": roof["form"]}
    return style, seed, result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--plans", type=int, default=20)
    parser.add_argument("--first", type=int, default=1)
    parser.add_argument("--only", choices=("true plan", *STYLES), metavar="STYLE")
    parser.add_argument("--format", choices=list(WRITERS), default="glb")
    parser.add_argument("--failures", action="store_true", help="list the plans with mistakes")
    options = parser.parse_args()
    names = [name for name in ("true plan", *STYLES) if options.only in (None, name)]
    seeds = range(options.first, options.first + options.plans)
    results: dict[str, list[dict]] = defaultdict(list)
    jobs = [(name, seed, options.format) for name in names for seed in seeds]
    with ProcessPoolExecutor(os.cpu_count()) as pool:
        for name, seed, result in pool.map(run, jobs, chunksize=4):
            results[name].append(result)
            bad = "failed" in result or result["right"] < 0.995 or result["overlap"]
            if bad and options.failures:
                print(f"  {name} #{seed}: {result}")
    print(f"{'':28}built  with roof  closed solids  points right  worst  overlaps")
    for name, items in results.items():
        done = [item for item in items if "failed" not in item]
        if not done:
            continue
        right = [item["right"] for item in done]
        print(
            f"{name:28}{len(done)}/{len(items)}{sum(i['roof'] for i in done):8}"
            f"{sum(i['closed'] for i in done):12}/{sum(i['solids'] for i in done):<6}"
            f"{100 * np.mean(right):11.2f}%{100 * min(right):7.1f}%"
            f"{sum(i['overlap'] for i in done):8}"
        )
    issues = sum(
        (item["issues"] for items in results.values() for item in items if "issues" in item),
        Counter(),
    )
    print("notes:", dict(issues))


if __name__ == "__main__":
    main()
