"""What all files have in common: their colours, and where the building is."""

from app.geometry.building import KIND_NAMES, Building
from app.schemas.solid import SolidKind

#: As on the screen (sRGB). Only to tell the kinds apart: choosing materials is up to the user.
COLORS: dict[SolidKind, tuple[int, int, int]] = {
    "external_wall": (214, 209, 200),
    "internal_wall": (236, 233, 227),
    "wall": (225, 221, 214),
    "column": (168, 172, 178),
    "slab": (150, 146, 140),
    "stair": (196, 178, 150),
}
#: Drawings at survey coordinates are moved by whole kilometres. Floors of one building drawn in
#: different files usually move by the same amount, so they still fit on each other.
OFFSET_M = 1000.0


def offset(building: Building) -> tuple[float, float]:
    """What was taken off the coordinates of the drawing, in metres."""
    x, y = (round(value * building.metres / OFFSET_M) * OFFSET_M for value in building.origin)
    return x, y


def position(building: Building) -> tuple[float, float]:
    """Where the middle of the building is in the file, in metres."""
    away = offset(building)
    x, y = (
        value * building.metres - moved for value, moved in zip(building.origin, away, strict=True)
    )
    return x, y


def plain(name: str) -> str:
    """A name without spaces, which neither COLLADA nor OBJ allows."""
    return name.replace(" ", "_")


def kinds(building: Building) -> list[SolidKind]:
    """Those that occur, in the usual order."""
    present = {element.kind for element in building.elements}
    return [kind for kind in KIND_NAMES if kind in present]


def numbers(values) -> str:
    """Ten digits: a ten-thousandth of a millimetre for a building of a kilometre."""
    # Adding zero turns -0 into 0.
    return " ".join(f"{value + 0.0:.10g}" for value in values)
