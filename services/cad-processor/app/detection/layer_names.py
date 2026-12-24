"""Guesses what a layer or block holds from its name.

Covers the AIA/NCS short codes (A-WALL-FULL) and plain names in the languages that the drawings
are most likely to use. The result is a hint: a name that points to several things gives none.
"""

import re
import unicodedata

from app.schemas.ir import LayerCategory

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
    "fixture": "fixture fixtures fixt sanitary toilet toilets casework casw kitchen appliance "
    "appliances eqpm sanitarios sanitaire sanitar sanitaer sanitari",
    "slab": "slab slabs floor floors flor losa losas forjado dalle decke solaio laje",
    "roof": "roof roofs ceiling ceilings clng cubierta techo toit toiture dach tetto telhado",
    "structure": "structure structural beam beams foundation footing fndn framing viga vigas "
    "poutre poutres trager traeger trave travi",
    "services": "electrical elec elect lighting lite power plumbing plumb pipe pipes hvac duct "
    "ducts mechanical mech fire sprinkler",
    "grid": "grid grids gridline gridlines axis axes centerline centreline cntr ejes achse achsen "
    "assi eixo eixos",
    "dimension": "dimension dimensions dim dims dimn dimensioning cota cotas cotation cote cotes "
    "quote quota bemassung masse defpoints",
    "text": "text texts txt anno annotation annotations note notes label labels iden tag tags "
    "texto textos texte beschriftung testo testi legend leader symbol symbols",
    "hatch": "hatch hatches hatching patt pattern poche fill sombreado hachure hachures "
    "schraffur tratteggio campitura",
    "site": "site landscape garden road roads parking tree trees topo contour contours property "
    "boundary vegetation",
    "sheet": "sheet border titleblock title frame ttlb viewport viewports vport vports xref nplt",
}

# These describe how something is drawn, so they win: A-WALL-PATT holds hatches, not walls.
_REPRESENTATION: tuple[LayerCategory, ...] = ("sheet", "dimension", "hatch", "text")

# Blocks are named after single objects, which hardly ever happens with layers.
_OBJECTS: dict[LayerCategory, str] = {
    "door": "flush bifold hinged",
    "window": "casement mullion",
    "furniture": "bed beds sofa sofas chair chairs table tables desk desks wardrobe closet cabinet "
    "shelf shelves armchair couch cama silla mesa armario lit chaise bett stuhl tisch schrank "
    "sedia tavolo letto cadeira",
    "fixture": "wc sink sinks basin basins lavatory bath bathtub tub shower bidet urinal faucet "
    "fridge refrigerator stove oven cooktop washer dishwasher counter lavabo inodoro ducha banera "
    "evier douche baignoire waschbecken dusche badewanne spule herd vasca doccia",
    "site": "car cars plant plants shrub bush",
    "text": "north arrow bubble section elevation callout revision",
}


def _index(*vocabularies: dict[LayerCategory, str]) -> tuple[dict[str, LayerCategory], list[str]]:
    by_word = {
        word: category
        for vocabulary in vocabularies
        for category, words in vocabulary.items()
        for word in words.split()
    }
    return by_word, sorted((word for word in by_word if len(word) >= 4), key=len, reverse=True)


_LAYER_INDEX = _index(_VOCABULARY)
_BLOCK_INDEX = _index(_VOCABULARY, _OBJECTS)
_GENERIC = frozenset({"area", "areas", "zone", "zones", "scale", "masse", "frame", "cote"})


def without_accents(text: str) -> str:
    plain = unicodedata.normalize("NFKD", text)
    return "".join(char for char in plain if not unicodedata.combining(char)).replace("ß", "ss")


def _tokens(name: str) -> list[str]:
    plain = without_accents(name)
    # An xref layer is named "file|layer"; the file name says nothing about the layer.
    plain = plain.rsplit("|", 1)[-1]
    plain = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", plain)
    return re.findall(r"[a-z]+", plain.lower())


def _match(token: str, index: tuple[dict[str, LayerCategory], list[str]]):
    by_word, long_words = index
    if token in by_word:
        return by_word[token], token
    for word in long_words:
        if word not in _GENERIC and (token.startswith(word) or token.endswith(word)):
            return by_word[word], word
    return None


def _classify(name: str, index) -> tuple[LayerCategory | None, list[str]]:
    matches = [match for token in _tokens(name) if (match := _match(token, index))]
    evidence = list(dict.fromkeys(word for _, word in matches))
    categories = list(dict.fromkeys(category for category, _ in matches))
    for category in _REPRESENTATION:
        if category in categories:
            return category, evidence
    if len(categories) == 2 and "slab" in categories:
        # "Floor" is also just where something is, as in A-FLOR-STRS or "First floor walls".
        categories.remove("slab")
    if len(categories) == 1:
        return categories[0], evidence
    return None, evidence


def classify_layer_name(name: str) -> tuple[LayerCategory | None, list[str]]:
    """Returns the hint and the words behind it. No hint with words means the name is ambiguous."""
    return _classify(name, _LAYER_INDEX)


def classify_block_name(name: str) -> LayerCategory | None:
    return _classify(name, _BLOCK_INDEX)[0]
