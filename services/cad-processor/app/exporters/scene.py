"""What all files have in common: their materials, and where the building is."""

import re
import unicodedata
from dataclasses import dataclass

from app.geometry.building import KIND_NAMES, Building, Element
from app.schemas.solid import SolidKind

#: As on the screen (sRGB). Only to tell the kinds apart, for elements without a material.
COLORS: dict[SolidKind, tuple[int, int, int]] = {
    "external_wall": (214, 209, 200),
    "internal_wall": (236, 233, 227),
    "wall": (225, 221, 214),
    "column": (168, 172, 178),
    "slab": (150, 146, 140),
    "stair": (196, 178, 150),
    "furniture": (190, 162, 126),
    "roof": (158, 104, 88),
}
#: Drawings at survey coordinates are moved by whole kilometres. Floors of one building drawn in
#: different files usually move by the same amount, so they still fit on each other.
OFFSET_M = 1000.0


@dataclass(frozen=True)
class Surface:
    """A material as it is written into a file."""

    #: Unique, and with nothing but letters, digits, "-" and "_".
    key: str
    #: Unique in the file.
    name: str
    #: sRGB, from 0 to 255.
    color: tuple[int, int, int]


def surfaces(building: Building) -> dict[str, Surface]:
    """The materials that are used, by what `surface_of` gives for an element."""
    result: dict[str, Surface] = {}
    taken: set[str] = set()
    for element in sorted(building.elements, key=lambda item: list(KIND_NAMES).index(item.kind)):
        source = surface_of(element)
        if source in result:
            continue
        if element.material:
            name, color = element.material.name.strip(), _rgb(element.material.color)
        else:
            name, color = KIND_NAMES[element.kind][0], COLORS[element.kind]
        # Two names that only differ in their spaces would be the same in some files.
        unique, number = name, 1
        while plain(unique).lower() in taken:
            number += 1
            unique = f"{name} {number}"
        taken.add(plain(unique).lower())
        result[source] = Surface(f"material-{len(result) + 1}", unique, color)
    return result


def surface_of(element: Element) -> str:
    return f"material {element.material.id}" if element.material else element.kind


def _rgb(color: str) -> tuple[int, int, int]:
    red, green, blue = bytes.fromhex(color.removeprefix("#"))
    return red, green, blue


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


#: Letters that every version of XML allows in a name: Latin, Greek, Cyrillic, Hebrew, Arabic,
#: Devanagari, Japanese, Chinese and Korean. SketchUp refuses a whole file for one wrong character.
_LETTERS = (
    "A-Za-z_\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u0131\u0134-\u013e\u0141-\u0148\u014a-\u017e"
    "\u0388-\u038a\u038e-\u03a1\u03a3-\u03ce\u0401-\u040c\u040e-\u044f\u0451-\u045c"
    "\u05d0-\u05ea\u0621-\u063a\u0641-\u064a\u0905-\u0939"
    "\u3041-\u3094\u30a1-\u30fa\u4e00-\u9fa5\uac00-\ud7a3"
)
_OTHERS = re.compile(f"[^{_LETTERS}0-9.\u0901-\u0903\u093c\u093e-\u094d-]+")
_FIRST = re.compile(f"[{_LETTERS}]")


def plain(name: str) -> str:
    """A name without spaces and special characters, which neither COLLADA nor OBJ allows."""
    result = _OTHERS.sub("_", unicodedata.normalize("NFC", name))
    return result if _FIRST.match(result) else f"_{result}"


def kinds(building: Building) -> list[SolidKind]:
    """Those that occur, in the usual order."""
    present = {element.kind for element in building.elements}
    return [kind for kind in KIND_NAMES if kind in present]


def numbers(values) -> str:
    """Ten digits: a ten-thousandth of a millimetre for a building of a kilometre."""
    # Adding zero turns -0 into 0.
    return " ".join(f"{value + 0.0:.10g}" for value in values)
