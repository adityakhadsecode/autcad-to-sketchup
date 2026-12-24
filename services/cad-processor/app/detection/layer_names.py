"""Guesses what a layer or block holds from its name.

Covers the AIA/NCS short codes (A-WALL-FULL) and plain names in the languages that the drawings
are most likely to use. The result is a hint: a name that points to several things gives none.
"""

import re
import unicodedata
from typing import Literal

from app.schemas.ir import LayerCategory
from app.schemas.model import FurnitureKind

# Words are matched as whole tokens. Long ones also match inside run-together names (EXTWALL).
_VOCABULARY: dict[LayerCategory, str] = {
    "wall": "wall walls wal partition partitions ptn prtn brickwork masonry "
    "muro muros pared paredes tabique tabiques mur murs cloison cloisons wand wande waende "
    "mauer mauerwerk parete pareti parede",
    "door": "door doors dor puerta puertas porte portes porta porte portas tur turen tuer tueren",
    "window": "window windows win wndw glaz glazing ventana ventanas fenetre fenetres fenster "
    "finestra finestre janela janelas",
    "column": "column columns col cols colm pillar pillars columna columnas pilar pilares "
    "poteau poteaux colonne stutze stutzen stuetze stuetzen pilastro pilastri coluna colunas",
    "stair": "stair stairs strs staircase steps escalera escaleras escalier escaliers "
    "treppe treppen scala scale escada escadas",
    "room": "room rooms space spaces area areas zone zones habitacion raum raeume locale ambiente",
    "furniture": "furniture furn furnishing furnishings mobiliario muebles mobilier meubles "
    "mobel moebel arredo arredi mobiliario movel moveis",
    "fixture": "fixture fixtures fixt sanitary toilet toilets casework casw case kitchen appliance "
    "appliances eqpm sanitarios sanitaire sanitar sanitaer sanitari",
    "slab": "slab slabs floor floors flor losa losas forjado dalle decke solaio laje",
    "roof": "roof roofs ceiling ceilings clng cubierta techo toit toiture dach tetto telhado",
    "structure": "structure structural beam beams foundation foundations footing footings footer "
    "footers fndn stem framing header headers lintel lintels viga vigas "
    "poutre poutres trager traeger trave travi",
    "services": "electrical elec elect light lights lighting lite luminaire luminaires "
    "power plumbing plumb pipe pipes hvac duct ducts mechanical mech fire sprinkler",
    "grid": "grid grids gridline gridlines axis axes centerline centreline cntr ejes achse achsen "
    "assi eixo eixos",
    "dimension": "dimension dimensions dim dims dimn dimensioning cota cotas cotation cote cotes "
    "quote quota bemassung masse defpoints",
    "text": "text texts txt anno annotation annotations note notes label labels iden tag tags "
    "texto textos texte beschriftung testo testi legend leader symbol symbols",
    "hatch": "hatch hatches hatching patt pattern poche fill texture textures sombreado "
    "hachure hachures schraffur tratteggio campitura",
    "site": "site landscape garden road roads parking tree trees topo contour contours property "
    "boundary vegetation",
    "sheet": "sheet border titleblock title frame ttlb viewport viewports vport vports xref nplt",
}

# These describe how something is drawn, so they win: A-WALL-PATT holds hatches, not walls.
_REPRESENTATION: tuple[LayerCategory, ...] = ("sheet", "dimension", "hatch", "text")

_FURNITURE: dict[FurnitureKind, str] = {
    "bed": "bed beds bunk mattress cama camas colchon lit lits matelas bett betten letto letti",
    "sofa": "sofa sofas couch couches settee loveseat armchair armchairs sillon sillones divan "
    "canape fauteuil fauteuils sessel divano divani poltrona poltronas",
    "chair": "chair chairs stool stools silla sillas taburete chaise chaises tabouret stuhl stuhle "
    "stuehle hocker sedia sedie sgabello cadeira cadeiras",
    "table": "table tables desk desks mesa mesas escritorio tisch tische schreibtisch tavolo "
    "tavoli tavolino scrivania",
    "cabinet": "wardrobe wardrobes closet closets cabinet cabinets cupboard cupboards shelf "
    "shelves shelving bookcase bookcases bookshelf dresser sideboard nightstand locker lockers "
    "armario armarios estante armoire armoires placard placards etagere etageres schrank "
    "schranke schraenke kleiderschrank regal regale kommode armadio armadi scaffale libreria "
    "guardaroba roupeiro",
}
_FIXTURES: dict[FurnitureKind, str] = {
    "counter": "counter counters countertop worktop encimera comptoir arbeitsplatte bancada",
    "appliance": "fridge refrigerator freezer stove oven cooktop hob washer dryer dishwasher "
    "microwave nevera heladera refrigerador horno lavadora lavavajillas frigo refrigerateur "
    "cuisiniere herd backofen kuhlschrank kuehlschrank waschmaschine spulmaschine spuelmaschine "
    "geschirrspuler frigorifero lavatrice forno fogao geladeira",
    "toilet": "wc toilet toilets bidet urinal urinals inodoro retrete toilette",
    "basin": "sink sinks basin basins washbasin lavatory lavabo lavabos lavamanos fregadero evier "
    "spule spuele waschbecken waschtisch lavello lavandino",
    "bathtub": "bath bathtub tub jacuzzi banera baignoire badewanne vasca banheira",
    "shower": "shower showers ducha douche dusche doccia chuveiro",
}
#: Say where a piece belongs. Only without a better word, they say what it is.
_WEAK: dict[FurnitureKind, str] = {"counter": "kitchen cocina cuisine kuche kueche cucina cozinha"}
#: Lie on the floor or on other furniture, or hang on a wall.
_NOTHING_TO_BUILD = (
    "rug rugs carpet carpets alfombra tapis teppich tappeto tapete lamp lamps lampara lampe "
    "lampada pillow pillows cushion cushions curtain curtains mirror mirrors faucet"
)

# Blocks are named after single objects, which hardly ever happens with layers.
_OBJECTS: dict[LayerCategory, str] = {
    "door": "flush bifold hinged",
    "window": "casement mullion",
    "furniture": " ".join(_FURNITURE.values()),
    "fixture": " ".join([*_FIXTURES.values(), "faucet"]),
    "site": "car cars plant plants shrub bush",
    "text": "north arrow bubble section elevation callout revision",
}


def _index[Meaning: str](
    *vocabularies: dict[Meaning, str], without: frozenset[str] = frozenset()
) -> tuple[dict[str, Meaning], list[str]]:
    by_word = {
        word: category
        for vocabulary in vocabularies
        for category, words in vocabulary.items()
        for word in words.split()
        if word not in without
    }
    return by_word, sorted((word for word in by_word if len(word) >= 4), key=len, reverse=True)


def _join(words: dict[FurnitureKind, str]) -> str:
    return " ".join(words.values())


_LAYER_INDEX = _index(_VOCABULARY)
_BLOCK_INDEX = _index(_VOCABULARY, _OBJECTS)
_FURNITURE_INDEX = _index({**_FURNITURE, **_FIXTURES, "nothing": _NOTHING_TO_BUILD})
_WEAK_INDEX = _index(_WEAK)
#: On a layer, these are as likely a schedule, the lights or a bathroom. So the user is asked.
_UNCLEAR_LAYERS = frozenset({"table", "tables", "lit", "lits", "bath"})
_LAYER_OBJECTS_INDEX = _index(
    {"furniture": _join(_FURNITURE), "fixture": _join(_FIXTURES)}, without=_UNCLEAR_LAYERS
)
#: Pipes are services, but plumbing fixtures are what stands in a bathroom.
_PLUMBING = frozenset({"plumbing", "plumb"})
_BATHROOM = frozenset({"fixture", "services"})
_GENERIC = frozenset({"area", "areas", "zone", "zones", "scale", "masse", "frame", "cote", "light"})
_GENERIC |= {"case", "stem", "header", "headers"}
#: The walls below the ground are drawn in the plan too, but the rooms do not end at them.
_BELOW = frozenset({"foundation", "foundations", "footing", "footings", "footer", "footers"})
_BELOW |= {"fndn", "stem"}
#: A layer called just this holds toilets and basins, or lamps.
_FIXTURE = frozenset({"fixture", "fixtures", "fixt"})


def without_accents(text: str) -> str:
    plain = unicodedata.normalize("NFKD", text)
    return "".join(char for char in plain if not unicodedata.combining(char)).replace("ß", "ss")


def _tokens(name: str) -> list[str]:
    plain = without_accents(name)
    # A layer of another file is named "file|layer", or "file$0$layer" once that file is bound.
    # The file name says nothing about the layer.
    plain = re.split(r"\||\$\d+\$", plain)[-1]
    plain = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", plain)
    return re.findall(r"[a-z]+", plain.lower())


def _match[Meaning: str](
    token: str, index: tuple[dict[str, Meaning], list[str]]
) -> list[tuple[Meaning, str]]:
    """What a token means. Words written together can mean two things, as in DOORSWINDOWS."""
    by_word, long_words = index
    if token in by_word:
        return [(by_word[token], token)]
    words = [word for word in long_words if word not in _GENERIC]
    first = next((word for word in words if token.startswith(word)), None)
    last = next((word for word in words if token.endswith(word)), None)
    if first and last and len(first) + len(last) > len(token):
        first, last = max(first, last, key=len), None
    return [(by_word[word], word) for word in (first, last) if word]


#: Two things together that mean one of them: a grid of columns is a grid, a light fixture a light.
_TOGETHER: dict[frozenset[LayerCategory], LayerCategory] = {
    frozenset({"grid", "column"}): "grid",
    frozenset({"grid", "roof"}): "grid",
    frozenset({"grid", "structure"}): "grid",
    frozenset({"fixture", "services"}): "services",
}


def _classify(name: str, index) -> tuple[LayerCategory | None, list[str]]:
    matches = [match for token in _tokens(name) for match in _match(token, index)]
    evidence = list(dict.fromkeys(word for _, word in matches))
    categories = list(dict.fromkeys(category for category, _ in matches))
    if set(categories) == {"room", "text"}:
        # A room tag holds the name or the number of a room.
        return "room", evidence
    for category in _REPRESENTATION:
        if category in categories:
            return category, evidence
    if len(categories) == 2 and "slab" in categories:
        # "Floor" is also just where something is, as in A-FLOR-STRS or "First floor walls".
        categories.remove("slab")
    if len(categories) == 1:
        return categories[0], evidence
    if categories and _PLUMBING.intersection(evidence) and set(categories) <= _BATHROOM:
        return "fixture", evidence
    if set(categories) == {"wall", "structure"} and _BELOW.intersection(evidence):
        return "structure", evidence
    return _TOGETHER.get(frozenset(categories)), evidence


def classify_layer_name(name: str) -> tuple[LayerCategory | None, list[str]]:
    """Returns the hint and the words behind it. No hint with words means the name is ambiguous."""
    category, evidence = _classify(name, _LAYER_INDEX)
    # Some drawings have a layer for each kind of thing, such as "Beds".
    return (category, evidence) if evidence else _classify(name, _LAYER_OBJECTS_INDEX)


def is_any_fixture(layer: str) -> bool:
    """Whether the name of a layer says "fixtures" and nothing more: of a bathroom, or lamps."""
    category, evidence = classify_layer_name(layer)
    return category == "fixture" and _FIXTURE.issuperset(evidence)


def classify_block_name(name: str) -> LayerCategory | None:
    return _classify(name, _BLOCK_INDEX)[0]


def furniture_words(name: str) -> list[FurnitureKind | Literal["nothing"]]:
    """What the words of a layer or block name say about a piece of furniture, in their order.

    `nothing`: something that is not worth a solid, such as a carpet.
    """
    for index in (_FURNITURE_INDEX, _WEAK_INDEX):
        if found := [kind for token in _tokens(name) for kind, _ in _match(token, index)]:
            return found
    return []
