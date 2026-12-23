"""Random floor plans with known walls, openings, columns, stairs and rooms, in millimetres.

The dimensions here only serve to make varied test drawings. The product never assumes any of them.
"""

import math
import random
from dataclasses import dataclass, field

import shapely
from shapely import LineString, Point, Polygon, box
from shapely.ops import split

Vec = tuple[float, float]


@dataclass(frozen=True)
class TrueWall:
    start: Vec
    end: Vec
    thickness: float
    external: bool

    @property
    def length(self) -> float:
        return math.dist(self.start, self.end)

    def at(self, along: float, across: float = 0.0) -> Vec:
        dx = (self.end[0] - self.start[0]) / self.length
        dy = (self.end[1] - self.start[1]) / self.length
        return (
            self.start[0] + dx * along - dy * across,
            self.start[1] + dy * along + dx * across,
        )


@dataclass(frozen=True)
class TrueOpening:
    wall: int
    position: float
    width: float
    kind: str  # door, window, opening
    #: How a door is drawn: swing, double, sliding.
    leaf: str = ""
    hinge: str = "start"
    side: str = "left"


@dataclass(frozen=True)
class TrueColumn:
    center: Vec
    size: float
    round: bool = False


@dataclass(frozen=True)
class TrueStair:
    corner: Vec
    width: float
    tread: float
    steps: int

    @property
    def outline(self) -> Polygon:
        x, y = self.corner
        return box(x, y, x + self.width, y + self.tread * self.steps)


@dataclass(frozen=True)
class TrueRoom:
    name: str
    anchor: Vec
    area: float


@dataclass(frozen=True)
class Furniture:
    kind: str
    corner: Vec
    width: float
    depth: float


@dataclass
class Plan:
    walls: list[TrueWall]
    openings: list[TrueOpening] = field(default_factory=list)
    columns: list[TrueColumn] = field(default_factory=list)
    stairs: list[TrueStair] = field(default_factory=list)
    rooms: list[TrueRoom] = field(default_factory=list)
    furniture: list[Furniture] = field(default_factory=list)

    def wall_shape(self, index: int) -> Polygon:
        """Footprint, up to the centre line of the walls it ends at."""
        wall = self.walls[index]
        return LineString([wall.start, wall.end]).buffer(wall.thickness / 2, cap_style="flat")

    def external_shape(self):
        """The ring of outer walls with mitred corners."""
        outer = [wall for wall in self.walls if wall.external]
        if not outer:
            return Polygon()
        ring = Polygon([wall.start for wall in outer])
        half = outer[0].thickness / 2
        grown = ring.buffer(half, join_style="mitre", mitre_limit=10)
        return grown - ring.buffer(-half, join_style="mitre", mitre_limit=10)

    def opening_shape(self, opening: TrueOpening) -> Polygon:
        wall = self.walls[opening.wall]
        low, high = opening.position - opening.width / 2, opening.position + opening.width / 2
        across = wall.thickness / 2 + 1
        corners = [(low, -across), (high, -across), (high, across), (low, across)]
        return Polygon([wall.at(*corner) for corner in corners])


OUTER = (200.0, 230.0, 250.0, 300.0, 365.0, 400.0)
INNER = (75.0, 90.0, 100.0, 115.0, 120.0, 150.0)


def _outline(rng: random.Random) -> list[Vec]:
    width, depth = rng.randrange(8000, 17000, 100), rng.randrange(7000, 13000, 100)
    a, b = rng.randrange(2500, 4000, 100), rng.randrange(2500, 3500, 100)
    shape = rng.choice(["box", "box", "l", "t", "chamfer", "oblique"])
    lower = [(0, 0), (width, 0), (width, depth - b), (width - a, depth - b), (width - a, depth)]
    lower = [(0, 0), (width, 0), (width, depth - b), (width - a, depth - b), (width - a, depth)]
    if shape == "l":
        return [*lower, (0, depth)]
    if shape == "t":
        return [*lower, (a, depth), (a, depth - b), (0, depth - b)]
    if shape == "chamfer":
        return [(0, 0), (width, 0), (width, depth - b), (width - a, depth), (0, depth)]
    if shape == "oblique":
        return [(0, 0), (width, 0), (width + a / 2, depth), (0, depth)]
    return [(0, 0), (width, 0), (width, depth), (0, depth)]


def _cut(
    rng: random.Random, room: Polygon, junctions: list[Vec]
) -> tuple[list[Polygon], LineString] | None:
    left, bottom, right, top = room.bounds
    vertical = (right - left) > (top - bottom)
    low, high = (left, right) if vertical else (bottom, top)
    for _ in range(12):
        at = round((low + (high - low) * rng.uniform(0.3, 0.7)) / 50) * 50
        line = (
            LineString([(at, bottom - 10), (at, top + 10)])
            if vertical
            else LineString([(left - 10, at), (right + 10, at)])
        )
        parts = [part for part in split(room, line).geoms if part.area > 1]
        wall = line.intersection(room)
        if len(parts) != 2 or wall.geom_type != "LineString":
            continue
        if min(part.area for part in parts) < 3.5e6 or any(
            min(part.bounds[2] - part.bounds[0], part.bounds[3] - part.bounds[1]) < 1500
            for part in parts
        ):
            continue
        ends = wall.coords
        if any(1 < math.dist(end, other) < 700 for end in ends for other in junctions):
            continue
        return parts, wall
    return None


NAMES = {
    "en": "LIVING ROOM,KITCHEN,BEDROOM 1,BEDROOM 2,BATH,HALL,STUDY,DINING,STORE,UTILITY,WC,OFFICE,"
    "LOBBY,PANTRY,BALCONY",
    "de": "Wohnzimmer,Küche,Schlafzimmer,Kinderzimmer,Bad,Flur,Büro,Diele,Abstellraum,WC,Esszimmer,"
    "Gäste,Keller,Speisekammer,Loggia",
    "es": "SALA,COCINA,DORMITORIO 1,DORMITORIO 2,BAÑO,PASILLO,ESTUDIO,COMEDOR,DESPENSA,LAVADERO,"
    "ASEO,OFICINA,VESTIBULO,TERRAZA,SALON",
}


def random_plan(seed: int, language: str = "en") -> Plan:
    rng = random.Random(seed)
    ring = _outline(rng)
    outer = rng.choice(OUTER)
    inner = rng.choice(INNER)
    walls = [
        TrueWall(ring[i], ring[(i + 1) % len(ring)], outer, external=True) for i in range(len(ring))
    ]
    rooms = [Polygon(ring)]
    junctions: list[Vec] = list(ring)
    target = rng.uniform(10e6, 24e6)
    for _ in range(14):
        rooms.sort(key=lambda room: -room.area)
        if rooms[0].area < target:
            break
        cut = _cut(rng, rooms[0], junctions)
        if cut is None:
            target = rooms[0].area + 1
            break
        parts, line = cut
        rooms[0:1] = parts
        ends = [(float(x), float(y)) for x, y in line.coords]
        junctions += ends
        thickness = outer if rng.random() < 0.15 else inner
        walls.append(TrueWall(ends[0], ends[-1], thickness, external=False))

    plan = Plan(walls=walls)
    _place_openings(rng, plan, rooms)
    _place_columns(rng, plan, rooms, ring)
    names = NAMES[language].split(",")
    rng.shuffle(names)
    solid = shapely.union_all([plan.wall_shape(i) for i in range(len(walls))])
    posts = shapely.union_all([_column_shape(column) for column in plan.columns])
    for index, room in enumerate(rooms):
        free = _largest(room - solid - posts)
        used: list[Polygon] = []
        if not plan.stairs and rng.random() < 0.3:
            stair = _fit_stair(rng, free, plan)
            if stair:
                plan.stairs.append(stair)
                used.append(stair.outline.buffer(150))
        _furnish(rng, plan, free, used)
        spot = free - shapely.union_all(used) if used else free
        center = shapely.maximum_inscribed_circle(_largest(spot), tolerance=50).coords[0]
        plan.rooms.append(TrueRoom(names[index % len(names)], center, free.area))
    return plan


def _largest(shape) -> Polygon:
    return max(shapely.get_parts(shape), key=lambda part: part.area)


def _column_shape(column: TrueColumn) -> Polygon:
    x, y = column.center
    half = column.size / 2
    return Point(x, y).buffer(half) if column.round else box(x - half, y - half, x + half, y + half)


def _place_openings(rng: random.Random, plan: Plan, rooms: list[Polygon]) -> None:
    taken: dict[int, list[tuple[float, float]]] = {}

    def place(edge: LineString, width: float, nib: float, **values) -> bool:
        """Puts an opening on the part of a wall that borders one room, or two."""
        middle = edge.interpolate(0.5, normalized=True)
        index = min(
            range(len(plan.walls)),
            key=lambda i: LineString([plan.walls[i].start, plan.walls[i].end]).distance(middle),
        )
        wall = plan.walls[index]
        line = LineString([wall.start, wall.end])
        low, high = sorted(line.project(Point(end)) for end in (edge.coords[0], edge.coords[-1]))
        margin = max(other.thickness for other in plan.walls) / 2 + nib + width / 2
        if high - low < 2 * margin:
            return False
        for _ in range(8):
            position = rng.choice(
                [low + margin, high - margin, rng.uniform(low + margin, high - margin)]
            )
            position = float(round(position))
            if all(
                abs(position - other) > (width + size) / 2 + 200
                for other, size in taken.get(index, [])
            ):
                taken.setdefault(index, []).append((position, width))
                plan.openings.append(TrueOpening(index, position, width, **values))
                return True
        return False

    def door() -> dict:
        roll = rng.random()
        leaf = "double" if roll < 0.12 else "sliding" if roll < 0.2 else "swing"
        width = {"double": rng.choice([1400.0, 1600.0, 1800.0])}.get(
            leaf, rng.choice([700.0, 750.0, 800.0, 900.0, 1000.0])
        )
        return {
            "width": width,
            "kind": "door",
            "leaf": leaf,
            "hinge": rng.choice(["start", "end"]),
            "side": rng.choice(["left", "right"]),
        }

    connected = {0}
    order = [(i, j) for i in range(len(rooms)) for j in range(len(rooms)) if i < j]
    rng.shuffle(order)
    for _ in range(len(rooms)):
        for i, j in order:
            if (i in connected) == (j in connected):
                continue
            edge = _shared_edge(rooms[i], rooms[j])
            if edge is None:
                continue
            values = (
                door()
                if rng.random() < 0.88
                else {
                    "width": float(rng.randrange(900, 2000, 100)),
                    "kind": "opening",
                }
            )
            if place(edge, nib=rng.choice([50.0, 100.0, 200.0]), **values):
                connected |= {i, j}
    entrance = False
    for room in rooms:
        edges = [
            edge
            for wall in plan.walls
            if wall.external and (edge := _shared_line(room, LineString([wall.start, wall.end])))
        ]
        rng.shuffle(edges)
        for edge in edges[: rng.choice([1, 1, 2])]:
            if not entrance and place(edge, nib=150.0, **door()):
                entrance = True
                continue
            width = float(rng.choice([600, 900, 1200, 1500, 1800, 2400]))
            place(edge, width=width, nib=200.0, kind="window")


def _shared_edge(first: Polygon, second: Polygon) -> LineString | None:
    return _longest(first.exterior.intersection(second.exterior))


def _shared_line(room: Polygon, line: LineString) -> LineString | None:
    # Cut positions are rounded, so on oblique walls the edge can be off by a hair.
    shared = _longest(line.intersection(room.buffer(1)))
    return shared if shared is not None and shared.length > 500 else None


def _longest(shape) -> LineString | None:
    merged = shapely.line_merge(shape) if shape.geom_type == "MultiLineString" else shape
    lines = [part for part in shapely.get_parts(merged) if part.length > 0]
    return max(lines, key=lambda part: part.length, default=None)


def _place_columns(rng: random.Random, plan: Plan, rooms: list[Polygon], ring: list[Vec]) -> None:
    if rng.random() < 0.55:
        return
    size = float(rng.choice([300, 400, 450]))
    if rng.random() < 0.5:
        # Square columns in the corners of the building, wider than the walls.
        size = max(size, plan.walls[0].thickness + 100)
        for index, (x, y) in enumerate(ring):
            before, after = ring[index - 1], ring[(index + 1) % len(ring)]
            straight = all(x == other[0] or y == other[1] for other in (before, after))
            if straight:
                plan.columns.append(TrueColumn((x, y), size))
    large = max(rooms, key=lambda room: room.area)
    if large.area > 18e6:
        center = shapely.maximum_inscribed_circle(large, tolerance=50).coords[0]
        plan.columns.append(
            TrueColumn((round(center[0]), round(center[1])), size, rng.random() < 0.5)
        )


def _fit_stair(rng: random.Random, free: Polygon, plan: Plan) -> TrueStair | None:
    tread, steps, width = float(rng.choice([250, 270, 280, 300])), rng.randint(8, 12), 1000.0
    left, bottom, right, _ = free.bounds
    for corner in ((left, bottom), (right - width, bottom)):
        stair = TrueStair(corner, width, tread, steps)
        doors = [plan.opening_shape(item).buffer(900) for item in plan.openings]
        if free.buffer(1).contains(stair.outline) and not any(
            stair.outline.intersects(door) for door in doors
        ):
            return stair
    return None


FURNITURE = {
    "bed": (1600.0, 2000.0),
    "table": (900.0, 1600.0),
    "wardrobe": (1800.0, 600.0),
    "counter": (2400.0, 600.0),
    "sofa": (2000.0, 850.0),
    "shelf": (1200.0, 300.0),
}


def _furnish(rng: random.Random, plan: Plan, free: Polygon, used: list[Polygon]) -> None:
    left, bottom, right, top = free.bounds
    for _ in range(rng.randint(0, 3)):
        kind = rng.choice(list(FURNITURE))
        width, depth = FURNITURE[kind]
        if rng.random() < 0.5:
            width, depth = depth, width
        gap = rng.choice([0.0, 0.0, 50.0, 400.0])
        corners = [
            (left + gap, bottom + gap),
            (right - width - gap, bottom + gap),
            (right - width - gap, top - depth - gap),
            (left + gap, top - depth - gap),
        ]
        corner = rng.choice(corners)
        shape = box(*corner, corner[0] + width, corner[1] + depth)
        if free.buffer(1).contains(shape) and not any(shape.intersects(item) for item in used):
            used.append(shape)
            plan.furniture.append(Furniture(kind, corner, width, depth))
