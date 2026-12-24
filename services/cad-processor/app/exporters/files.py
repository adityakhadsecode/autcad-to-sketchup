"""All formats of one building in one file, one after another.

They are made together, so whatever is downloaded later shows the same building as the screen.
"""

from collections.abc import Callable
from pathlib import Path

from app.exporters.dae import write_dae
from app.exporters.glb import write_glb
from app.exporters.obj import write_obj
from app.geometry.building import Building
from app.schemas.solid import ExportFile, ExportFormat

WRITERS: dict[ExportFormat, Callable[[Building, Path], None]] = {
    "glb": write_glb,
    "dae": write_dae,
    "obj": write_obj,
}


def write_files(building: Building, target: Path) -> list[ExportFile]:
    files = []
    with target.open("wb") as whole:
        for name, write in WRITERS.items():
            part = target.with_name(f"{target.name}.{name}")
            write(building, part)
            files.append(ExportFile(format=name, size=whole.write(part.read_bytes())))
            part.unlink()
    return files
