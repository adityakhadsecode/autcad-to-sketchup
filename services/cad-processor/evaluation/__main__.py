"""Measures detection on random plans drawn in many styles.

Usage: python -m evaluation [--plans N] [--first SEED] [--only STYLE] [--failures]
"""

import argparse
import os
import tempfile
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

from app.detection.detect import detect
from app.pipeline import ParseOptions, parse_drawing
from app.schemas import model as m
from evaluation.draw import Style, draw, dxf_bytes
from evaluation.plans import random_plan
from evaluation.score import Score, report, score

STYLES: dict[str, Style] = {
    "lines": Style(),
    "untrimmed, loose doors": Style(walls="untrimmed", layers="plain", doors="loose"),
    "outlines, German": Style(walls="outline", layers="german", windows="lines", unit="m"),
    "rectangles, Spanish": Style(walls="rectangles", layers="spanish", windows="through"),
    "hatched, turned": Style(walls="hatch", layers="plain", rotation=23.0, furniture="loose"),
    "wide polylines, inches": Style(walls="wide", unit="in", layers="plain"),
    "sloppy": Style(sloppy=True, fragments=True, doors="loose", windows="through"),
    "far from zero, feet": Style(unit="ft", offset=(3.1e8, 4.7e9), rotation=-8.0),
    "codes for names": Style(walls="lines", layers="cryptic", windows="lines"),
    "codes, outlines": Style(walls="outline", layers="cryptic", unit="cm", rotation=45.0),
    "one layer": Style(layers="zero"),
    "one layer, all loose": Style(
        walls="untrimmed", layers="zero", doors="loose", windows="through", furniture="loose"
    ),
    "one layer, plain lines": Style(
        layers="zero", doors="loose", windows="lines", furniture="lines", unit="m"
    ),
    "plaster lines": Style(walls="plaster", windows="lines", doors="loose"),
    "cavity walls": Style(walls="cavity", layers="plain", windows="through"),
    "doors left out": Style(layers="plain", doors="gap", windows="lines"),
    "single lines": Style(walls="single", layers="plain", windows="lines", doors="loose"),
    "plan in a block": Style(layers="aia", nested=True, unit="in", doors="loose"),
}
LANGUAGE = {"german": "de", "spanish": "es"}


def run(name: str, seed: int) -> tuple[str, int, Score, float]:
    style = STYLES[name]
    plan = random_plan(seed, LANGUAGE.get(style.layers, "en"))
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "plan.dxf"
        path.write_bytes(dxf_bytes(draw(plan, style, seed)))
        drawing = parse_drawing(path, ParseOptions())
    started = time.perf_counter()
    result = detect(drawing, m.DetectionOptions(unit=style.unit))
    elapsed = time.perf_counter() - started
    return name, seed, score(plan, style, result.model, result.resolution), elapsed


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--plans", type=int, default=50)
    parser.add_argument("--first", type=int, default=1)
    parser.add_argument("--only", choices=STYLES, metavar="STYLE")
    parser.add_argument("--failures", action="store_true", help="list the plans with mistakes")
    options = parser.parse_args()
    names = [name for name in STYLES if options.only in (None, name)]
    seeds = range(options.first, options.first + options.plans)
    totals = {name: Score() for name in names}
    seconds = 0.0
    with ProcessPoolExecutor(os.cpu_count()) as pool:
        jobs = [(name, seed) for name in names for seed in seeds]
        for name, seed, result, elapsed in pool.map(run, *zip(*jobs, strict=True), chunksize=4):
            totals[name] += result
            seconds += elapsed
            if options.failures:
                wrong = [
                    f"{key} {tally.found:g}/{tally.expected:g} {tally.right:g}/{tally.detected:g}"
                    for key, tally in vars(result).items()
                    if tally.recall < 0.995 or tally.precision < 0.995
                ]
                if wrong:
                    print(f"{name} #{seed}: " + ", ".join(wrong))
    everything = Score()
    for result in totals.values():
        everything += result
    print(report(totals | {"all": everything}))
    print(f"{len(jobs)} drawings, {1000 * seconds / len(jobs):.0f} ms detection on average")


if __name__ == "__main__":
    main()
