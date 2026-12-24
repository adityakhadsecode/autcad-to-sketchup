"""Finds columns and room names."""

import math
import re
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass

import shapely
from shapely import Polygon

from app.detection.layer_names import without_accents
from app.detection.linework import Item, Label, Linework, Vec
from app.detection.settings import DetectionSettings
from app.geometry.plan import containing

# --- Columns ---


@dataclass
class FoundColumn:
    polygon: Polygon
    circle: tuple[Vec, float] | None
    entity_ids: list[str]
    named: bool
    evidence: str
    by_ai: bool = False


def find_columns(linework: Linework, settings: DetectionSettings) -> list[FoundColumn]:
    found: list[FoundColumn] = []
    places: dict[tuple[int, int], list[FoundColumn]] = defaultdict(list)
    for ring in linework.rings:
        named = ring.item.role == "column"
        if not named and not (ring.filled and ring.item.role is None):
            continue
        polygon = Polygon(ring.points)
        if not polygon.is_valid or polygon.area == 0.0:
            continue
        width, depth = _sides(polygon)
        if width < settings.min_column or depth > settings.max_column:
            continue
        # A filled shape on an unnamed layer must look like a column: compact, not a piece of wall.
        if not named and depth > 1.5 * width:
            continue
        evidence = (
            f"Closed shape on layer “{ring.item.layer}”"
            if named
            else f"Filled {width:.0f} × {depth:.0f} mm shape"
        )
        column = FoundColumn(polygon, ring.circle, [source_of(ring.item)], named, evidence)
        # Columns are often drawn twice: an outline and a hatch.
        cells = _cells(polygon)
        near = (item for cell in cells for item in places[cell])
        twin = next((item for item in near if _same_place(item.polygon, polygon)), None)
        if twin is None:
            found.append(column)
            for cell in cells:
                places[cell].append(column)
        else:
            twin.entity_ids = list(dict.fromkeys([*twin.entity_ids, *column.entity_ids]))
            if column.circle and not twin.circle:
                twin.polygon, twin.circle = column.polygon, column.circle
    return found


def _cells(polygon: Polygon, size: float = 2000.0) -> list[tuple[int, int]]:
    """Squares of a grid that a shape lies in. Shapes on the same spot share at least one."""
    left, bottom, right, top = polygon.bounds
    return [
        (x, y)
        for x in range(math.floor(left / size), math.floor(right / size) + 1)
        for y in range(math.floor(bottom / size), math.floor(top / size) + 1)
    ]


def source_of(item: Item) -> str:
    return item.owner or item.id


def _same_place(first: Polygon, second: Polygon) -> bool:
    if not first.intersects(second):
        return False
    return first.intersection(second).area > 0.7 * min(first.area, second.area)


def _sides(polygon: Polygon) -> tuple[float, float]:
    corners = list(shapely.minimum_rotated_rectangle(polygon).exterior.coords)
    a, b = math.dist(corners[0], corners[1]), math.dist(corners[1], corners[2])
    return min(a, b), max(a, b)


# --- Room names ---

_ROOM_WORD_TEXT = """
room bed bedroom living lounge family dining kitchen kitchenette bath bathroom toilet wc
powder shower ensuite hall hallway corridor passage lobby entry entrance foyer vestibule
study office library den store storage closet wardrobe pantry laundry utility garage
basement attic balcony terrace deck patio porch veranda verandah stair staircase lift
elevator shaft landing reception meeting conference classroom studio workshop mechanical
plant server prayer pooja puja drawing master guest kids nursery gym dressing courtyard sala
salon comedor cocina dormitorio habitacion bano aseo pasillo vestibulo recibidor estudio
oficina despensa lavadero terraza balcon garaje cochera trastero escalera salle sejour
cuisine chambre bain bains couloir entree degagement bureau cellier buanderie terrasse
loggia escalier wohnzimmer wohnen schlafzimmer schlafen kinderzimmer kind kuche bad gaste
flur diele buro arbeitszimmer abstellraum abstell esszimmer essen keller speisekammer speis
balkon treppenhaus hauswirtschaft hwr technik soggiorno pranzo cucina camera letto bagno
corridoio ingresso ripostiglio lavanderia terrazza cantina scala quarto cozinha banheiro
corredor escritorio varanda
"""
_ROOM_WORDS = frozenset(_ROOM_WORD_TEXT.split())
_ROOM_STEMS = tuple(word for word in _ROOM_WORDS if len(word) >= 6)
_NOT_A_NAME = re.compile(
    r"\b(plan|scale|section|elevation|detail|drawing no|sheet|dwg|date|north|note|schedule|"
    r"grundriss|planta|escala|massstab|echelle|scala 1)\b|\d\s*[:x×]\s*\d",
    re.IGNORECASE,
)


@dataclass
class FoundRoom:
    name: str
    position: Vec
    entity_id: str
    confidence: float
    evidence: str


def _room_name(text: str) -> str:
    """The lines of a label that are a name; areas and dimensions are left out."""
    lines = []
    for line in text.splitlines():
        line = " ".join(line.split())
        words = [word for word in re.findall(r"[^\W\d_]+", line) if len(word) >= 2]
        if words and not re.search(r"\d\s*(m2|m²|sqm|sq|qm|mm|cm|m)\b", line, re.IGNORECASE):
            lines.append(line)
    return " ".join(lines)[:120]


def _knows(name: str) -> bool:
    words = re.findall(r"[a-z]+", without_accents(name).lower())
    return any(word in _ROOM_WORDS or word.startswith(_ROOM_STEMS) for word in words)


def find_room_names(labels: Sequence[Label], spaces: Sequence[Polygon]) -> list[FoundRoom]:
    """Names of enclosed spaces, plus room names that lie in no enclosed space."""
    candidates: list[tuple[Label, str, bool, int | None]] = []
    places = containing(spaces, [label.position for label in labels])
    for label, inside in zip(labels, places, strict=True):
        name = _room_name(label.text)
        if not name or _NOT_A_NAME.search(without_accents(label.text)) or len(name) > 40:
            continue
        if label.item.role in ("dimension", "grid", "furniture", "door", "window", "sheet"):
            continue
        sure = label.item.role == "room" or _knows(name)
        if inside is not None or sure:
            candidates.append((label, name, sure, inside))
    rooms = []
    for index in [*range(len(spaces)), None]:
        here = [item for item in candidates if item[3] == index]
        known = [item for item in here if item[2]]
        if known:
            rooms += [
                FoundRoom(name, label.position, source_of(label.item), 0.9, "Text in the drawing")
                for label, name, _, _ in _without_repeats(known)
            ]
        elif here:
            # No word that is known to name a room: the largest text is the best guess.
            label, name, _, _ = max(here, key=lambda item: item[0].height)
            if len(name) >= 3 and len(name.split()) <= 4:
                rooms.append(
                    FoundRoom(name, label.position, source_of(label.item), 0.5, "Largest text here")
                )
    return rooms


def _without_repeats(items: list[tuple]) -> list[tuple]:
    seen: set[str] = set()
    result = []
    for item in items:
        if item[1] not in seen:
            seen.add(item[1])
            result.append(item)
    return result
