"""Finds columns and room names."""

import math
import re
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, replace

import numpy as np
import shapely
from shapely import Polygon

from app.detection.layer_names import without_accents
from app.detection.linework import Item, Label, Linework, Ring, Vec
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
    for ring, polygon, count in _in_rows(linework, settings):
        cells = _cells(polygon)
        near = [item for cell in cells for item in places[cell]]
        if any(_same_place(item.polygon, polygon) for item in near):
            continue
        evidence = f"One of {count} equal shapes that stand in rows"
        column = FoundColumn(polygon, ring.circle, [source_of(ring.item)], False, evidence)
        found.append(column)
        for cell in cells:
            places[cell].append(column)
    return found


#: Outlines without filling are columns when there are this many of one size, this far apart.
_MIN_EQUAL = 4
_MIN_BAY = 3000.0
_MAX_PLAIN_COLUMN = 1200.0


def _in_rows(
    linework: Linework, settings: DetectionSettings
) -> Iterable[tuple[Ring, Polygon, int]]:
    """Columns drawn as empty outlines: all of one size, far apart, and in line with each other."""
    sizes: dict[tuple[str, int, int], list[tuple[Ring, Polygon]]] = defaultdict(list)
    for ring in linework.rings:
        if ring.filled or ring.item.role is not None or ring.item.owner is not None:
            continue
        polygon = Polygon(ring.points)
        if not polygon.is_valid or polygon.area == 0.0:
            continue
        width, depth = _sides(polygon)
        compact = depth <= 1.5 * width and polygon.area >= 0.75 * width * depth
        if compact and 2.0 * settings.min_column <= width and depth <= _MAX_PLAIN_COLUMN:
            key = ring.item.layer, round(width / 10.0), round(depth / 10.0)
            sizes[key].append((ring, polygon))
    for group in sizes.values():
        if len(group) < _MIN_EQUAL:
            continue
        centres = np.array([polygon.centroid.coords[0] for _, polygon in group])
        apart = np.linalg.norm(centres[:, None] - centres[None], axis=2)
        np.fill_diagonal(apart, np.inf)
        if np.median(apart.min(axis=1)) < _MIN_BAY:
            continue
        aligned = np.abs(centres[:, None] - centres[None]) <= 50.0
        # Every shape is in line with itself, too.
        rows = aligned.sum(axis=1).max(axis=1) >= 3
        if rows.sum() >= max(_MIN_EQUAL, 0.7 * len(group)):
            for (ring, polygon), in_row in zip(group, rows.tolist(), strict=True):
                if in_row:
                    yield ring, polygon, len(group)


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
corredor escritorio varanda washroom restroom women womens mens janitor electrical elec coffee
coats cafeteria laboratory lab waiting vault nook alcove cupboard
"""
_ROOM_WORDS = frozenset(_ROOM_WORD_TEXT.split())
_ROOM_STEMS = tuple(word for word in _ROOM_WORDS if len(word) >= 6)
_NOT_A_NAME = re.compile(
    r"\b(plan|scale|section|elevation|detail|drawing no|sheet|dwg|date|north|note|schedule|"
    r"grundriss|planta|escala|massstab|echelle|scala 1|between|above|below|typ|title|copies|"
    r"see|provide|install|legend)\b|\d\s*[:x×]\s*\d|(?<!walk)(?<!walk.)\bin\b|^and\b|\band$",
    re.IGNORECASE,
)
#: Names of lamps, switches and other devices: letters and digits in one word, as in KP2 or F1-D.
_CODE = re.compile(r"\b(?=\w*[^\W\d_])(?=\w*\d)\w{2,}\b")
#: A word that nobody knows and that stands in the drawing this often is no name of a room.
_MANY_TIMES = 5
#: "Rm. 101": the number is the name.
_JUST_ROOM = re.compile(r"(rm|room|no|nr|raum|zimmer|local|sala|wr)\W*", re.IGNORECASE)
_NUMBER = re.compile(r"[A-Z]{0,2}[-.]?\d{1,4}([-.]\d{1,3})?[A-Z]?", re.IGNORECASE)
#: Heights, areas and the like under the name of a room.
_MEASURE = re.compile(r"[+=:]|\d[.,]\d|\d['\"]")
#: Lines of a name that goes on in the next line.
_GOES_ON = re.compile(
    r"\b(master|mstr|great|guest|kids|childrens|mens|womens|living|dining|family|laundry|powder|"
    r"server|meeting|conference|mechanical|electrical|covered|walk.?in|utility|storage|storm|prayer|"
    r"waiting|for|of|the)\W*$|[&/+-]\s*$|\band$",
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
        area = re.search(r"\d\s*(m2|m²|sqm|sq|qm|mm|cm|m)\b", line, re.IGNORECASE)
        number = _JUST_ROOM.fullmatch(" ".join(lines)) and _NUMBER.fullmatch(line)
        if (words and not area) or number:
            lines.append(line)
    return " ".join(lines)[:120]


def _whole_names(labels: Sequence[Label]) -> list[Label]:
    """Puts names together that are written as one text for each line."""
    rows = sorted(labels, key=lambda label: -label.position[1])
    gone: set[int] = set()
    result = []
    for index, label in enumerate(rows):
        if index in gone:
            continue
        above = label
        for other, below in enumerate(rows[index + 1 :], index + 1):
            step = above.position[1] - below.position[1]
            if step > 2.5 * above.height or not _GOES_ON.search(above.text):
                break
            size = max(above.height, below.height)
            wide = 0.8 * size * max(len(above.text), len(below.text))
            if (
                other not in gone
                and step >= 0.9 * size
                and abs(above.position[0] - below.position[0]) <= wide
                and min(above.height, below.height) >= 0.9 * size
                and above.item.layer == below.item.layer
                and _room_name(below.text)
                and not _MEASURE.search(below.text)
            ):
                gone.add(other)
                split = re.search(r"[^\W\d_]-$", label.text) and below.text[:1].islower()
                start = label.text[:-1] if split else f"{label.text}\n"
                label = replace(label, text=start + below.text)
                above = below
        result.append(label)
    return result


def _knows(name: str) -> bool:
    words = re.findall(r"[a-z]+", without_accents(name).lower())
    return any(word in _ROOM_WORDS or word.startswith(_ROOM_STEMS) for word in words)


def find_room_names(labels: Sequence[Label], spaces: Sequence[Polygon]) -> list[FoundRoom]:
    """Names of enclosed spaces, plus room names that lie in no enclosed space."""
    labels = _whole_names(labels)
    often = Counter(label.text for label in labels)
    candidates: list[tuple[Label, str, bool, int | None]] = []
    places = containing(spaces, [label.position for label in labels])
    for label, inside in zip(labels, places, strict=True):
        name = _room_name(label.text)
        first, _, number = name.rpartition(" ")
        numbered = bool(_JUST_ROOM.fullmatch(first) and _NUMBER.fullmatch(number))
        if label.item.role == "room" and _NUMBER.fullmatch(label.text.strip()):
            name, numbered = label.text.strip(), True
        if not name or _NOT_A_NAME.search(without_accents(label.text)) or len(name) > 40:
            continue
        if label.item.role in ("dimension", "grid", "furniture", "door", "window", "sheet"):
            continue
        sure = numbered or label.item.role == "room" or _knows(name)
        if not sure and (_CODE.search(name) or often[label.text] >= _MANY_TIMES):
            continue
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
