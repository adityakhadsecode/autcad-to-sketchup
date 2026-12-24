"""Turns the drawing IR into plain geometry for detection.

Everything here is in millimetres, relative to the middle of the drawing, so tolerances mean the
same in every drawing and large map coordinates cost no precision. `Scale` converts results back.
"""

import itertools
import math
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass, field

from app.detection.layer_names import classify_block_name
from app.geometry.curves import (
    arc_point,
    arc_sweep,
    bulge_to_arc,
    flatten_ellipse,
    flatten_polyline,
    segments,
)
from app.schemas import ir
from app.schemas import model as m

Vec = tuple[float, float]

#: Roles that name a building element. A block with such a role keeps it on any layer.
ELEMENT_ROLES = frozenset(
    {"wall", "door", "window", "column", "stair", "furniture", "fixture", "services"}
)
#: Blocks at least this large on both sides may hold a whole plan.
PLAN_BLOCK_MM = 4000.0
#: Shorter lines are points that were drawn twice.
_SAME_POINT = 0.5


@dataclass(frozen=True)
class Scale:
    origin: Vec
    mm_per_unit: float

    def to_mm(self, point: Vec) -> Vec:
        return (
            (point[0] - self.origin[0]) * self.mm_per_unit,
            (point[1] - self.origin[1]) * self.mm_per_unit,
        )

    def to_drawing(self, point: Vec) -> Vec:
        return (
            point[0] / self.mm_per_unit + self.origin[0],
            point[1] / self.mm_per_unit + self.origin[1],
        )

    def length(self, mm: float) -> float:
        return mm / self.mm_per_unit


@dataclass(slots=True)
class Item:
    """One entity with its meaning. `owner` is the outermost small block that it belongs to."""

    id: str
    layer: str
    role: m.Role | None
    owner: str | None
    #: The innermost small block, a key of `Linework.nesting`.
    block: str | None = None


@dataclass(slots=True)
class Segment:
    start: Vec
    end: Vec
    item: Item

    @property
    def length(self) -> float:
        return math.dist(self.start, self.end)


@dataclass(slots=True)
class ArcShape:
    center: Vec
    radius: float
    #: Degrees, counter-clockwise from `start`.
    start: float
    sweep: float
    item: Item
    #: Of a polyline with a width, else 0.
    width: float = 0.0


@dataclass(slots=True)
class Ring:
    """A closed outline: polyline, hatch loop, filled shape or circle."""

    points: list[Vec]
    filled: bool
    item: Item
    circle: tuple[Vec, float] | None = None


@dataclass(slots=True)
class Curve:
    points: list[Vec]
    item: Item


@dataclass(slots=True)
class Band:
    """A polyline with a width: how some people draw walls."""

    start: Vec
    end: Vec
    width: float
    item: Item


@dataclass(slots=True)
class Label:
    text: str
    position: Vec
    height: float
    item: Item


@dataclass(slots=True)
class Block:
    """One use of a small block."""

    id: str
    name: str
    role: m.Role | None
    position: Vec
    points: list[Vec] = field(default_factory=list)


@dataclass
class Linework:
    scale: Scale
    segments: list[Segment] = field(default_factory=list)
    arcs: list[ArcShape] = field(default_factory=list)
    rings: list[Ring] = field(default_factory=list)
    bands: list[Band] = field(default_factory=list)
    #: Ellipses and splines. Only furniture is drawn with them.
    curves: list[Curve] = field(default_factory=list)
    labels: list[Label] = field(default_factory=list)
    #: Lines that end in a point: arrow heads drawn with the width of a polyline. From wide to thin.
    tapers: list[tuple[Vec, Vec, Item]] = field(default_factory=list)
    blocks: dict[str, Block] = field(default_factory=dict)
    #: For every small block its name, its layer and the small block around it.
    nesting: dict[str, tuple[str, str, str | None]] = field(default_factory=dict)


# --- Roles ---


@dataclass
class RoleTable:
    layers: dict[str, m.RoleAssignment]
    blocks: dict[str, m.RoleAssignment]

    def assignments(self) -> list[m.RoleAssignment]:
        return [*self.layers.values(), *self.blocks.values()]


def assign_roles(drawing: ir.DrawingIR, options: m.DetectionOptions) -> RoleTable:
    """The user decides first, then the name, then the AI."""

    def decide(kind, name: str, hint: str | None, count: int) -> m.RoleAssignment:
        user = getattr(options.user_roles, f"{kind}s").get(name)
        ai = getattr(options.ai_roles, f"{kind}s").get(name)
        if user:
            role, origin = user, "user"
        elif hint:
            role, origin = hint, "name"
        elif ai:
            role, origin = ai, "ai"
        else:
            role, origin = None, "none"
        return m.RoleAssignment(kind=kind, name=name, role=role, origin=origin, count=count)

    on_layer = Counter(entity.layer for entity in drawing.entities)
    uses: Counter[str] = Counter()
    # Arrow heads of dimensions are nothing that a user could explain.
    in_dimension: set[str] = set()
    for entity in drawing.entities:
        if isinstance(entity, ir.Dimension) or entity.parent in in_dimension:
            in_dimension.add(entity.id)
        if isinstance(entity, ir.Insert):
            uses[entity.block] += entity.id not in in_dimension
    return RoleTable(
        layers={
            layer.name: decide("layer", layer.name, layer.category_hint, on_layer[layer.name])
            for layer in drawing.layers
        },
        blocks={
            name: decide("block", name, classify_block_name(name), count)
            for name, count in uses.items()
        },
    )


# --- Extraction ---


def extract_linework(drawing: ir.DrawingIR, roles: RoleTable, unit: ir.Unit) -> Linework:
    extents = drawing.extents
    origin = (
        ((extents.min[0] + extents.max[0]) / 2.0, (extents.min[1] + extents.max[1]) / 2.0)
        if extents
        else (0.0, 0.0)
    )
    scale = Scale(origin, ir.MM_PER_UNIT[unit])
    result = Linework(scale)
    containers = {
        entity.id: entity
        for entity in drawing.entities
        if isinstance(entity, ir.Insert | ir.Dimension)
    }
    hidden = {
        layer.name
        for layer in drawing.layers
        if not layer.visible and roles.layers[layer.name].origin != "user"
    }
    context = _Context(containers, roles, scale)
    for entity in drawing.entities:
        if entity.duplicate_of or entity.layer in hidden:
            continue
        if isinstance(entity, ir.Dimension) or context.in_dimension(entity):
            continue
        # Blocks are represented by their content, including attributes such as room names.
        if not isinstance(entity, ir.Insert):
            _add(result, entity, context.item(entity), scale)
    for entity in containers.values():
        if not isinstance(entity, ir.Insert) or context.in_dimension(entity):
            continue
        if context.is_small(entity):
            around = context.innermost(entity.parent)
            result.nesting[entity.id] = (entity.block, entity.layer, around)
        if context.outermost(entity.id) == entity.id:
            result.blocks[entity.id] = Block(
                id=entity.id,
                name=entity.block,
                role=context.block_role(entity),
                position=scale.to_mm(entity.position),
            )
    _collect_block_points(result)
    return result


class _Context:
    def __init__(self, containers: dict, roles: RoleTable, scale: Scale) -> None:
        self._containers = containers
        self._roles = roles
        self._scale = scale
        self._chains: dict[str | None, tuple] = {None: ()}

    def _chain(self, parent: str | None) -> tuple:
        """Containers around an entity, innermost first."""
        chain = self._chains.get(parent)
        if chain is None:
            container = self._containers.get(parent)
            chain = (container, *self._chain(container.parent)) if container else ()
            self._chains[parent] = chain
        return chain

    def in_dimension(self, entity: ir.Entity) -> bool:
        return any(isinstance(item, ir.Dimension) for item in self._chain(entity.parent))

    def is_small(self, insert: ir.Insert) -> bool:
        if insert.extents is None:
            return True
        width = (insert.extents.max[0] - insert.extents.min[0]) * self._scale.mm_per_unit
        depth = (insert.extents.max[1] - insert.extents.min[1]) * self._scale.mm_per_unit
        return min(width, depth) < PLAN_BLOCK_MM

    def _said(self, layer_name: str) -> m.Role | None:
        """What the user said about a layer, if that also goes for the blocks on it.

        It does, except for walls: a door block on a layer for walls is still a door.
        """
        layer = self._roles.layers.get(layer_name)
        return layer.role if layer and layer.origin == "user" and layer.role != "wall" else None

    def block_role(self, insert: ir.Insert) -> m.Role | None:
        assignment = self._roles.blocks[insert.block]
        if assignment.origin == "user":
            return assignment.role
        if said := self._said(insert.layer):
            return said
        if assignment.role in ELEMENT_ROLES and self.is_small(insert):
            return assignment.role
        layer = self._roles.layers.get(insert.layer)
        return layer.role if layer else None

    def innermost(self, parent: str | None) -> str | None:
        """The smallest block around an entity, if that is an object and not a whole plan."""
        chain = self._chain(parent)
        return chain[0].id if chain and self.is_small(chain[0]) else None

    def outermost(self, insert_id: str) -> str | None:
        """The largest block around this one that is still an object, not a whole plan."""
        insert = self._containers[insert_id]
        small = [item for item in (insert, *self._chain(insert.parent)) if self.is_small(item)]
        return small[-1].id if small else None

    def item(self, entity: ir.Entity) -> Item:
        chain = self._chain(entity.parent)
        layer = self._roles.layers.get(entity.layer)
        role = layer.role if layer else None
        said = self._said(entity.layer)
        for insert in chain:
            assignment = self._roles.blocks[insert.block]
            if assignment.origin == "user":
                role = assignment.role
                break
            if said:
                continue
            if self.is_small(insert) and (on_layer := self._said(insert.layer)):
                role = on_layer
                break
            own_layer = role in ELEMENT_ROLES and entity.layer != insert.layer
            if assignment.role in ELEMENT_ROLES and self.is_small(insert) and not own_layer:
                role = assignment.role
                break
            if assignment.role == "room" and isinstance(entity, ir.Text) and self.is_small(insert):
                role = "room"
                break
        owner = self.outermost(chain[0].id) if chain else None
        return Item(entity.id, entity.layer, role, owner, self.innermost(entity.parent))


def _add(result: Linework, entity: ir.Entity, item: Item, scale: Scale) -> None:
    mm = scale.mm_per_unit
    match entity:
        case ir.Line():
            _add_segment(result, scale.to_mm(entity.start), scale.to_mm(entity.end), item)
        case ir.Polyline():
            _add_polyline(result, entity, item, scale)
        case ir.Arc():
            sweep = arc_sweep(entity.start_angle, entity.end_angle)
            center = scale.to_mm(entity.center)
            result.arcs.append(
                ArcShape(center, entity.radius * mm, entity.start_angle, sweep, item)
            )
        case ir.Circle():
            center, radius = scale.to_mm(entity.center), entity.radius * mm
            points = [arc_point(center, radius, angle) for angle in range(0, 360, 10)]
            result.rings.append(Ring(points, False, item, (center, radius)))
        case ir.Hatch():
            for loop in entity.loops:
                if len(loop) >= 3:
                    result.rings.append(Ring([scale.to_mm(p) for p in loop], True, item))
        case ir.Solid():
            result.rings.append(Ring([scale.to_mm(p) for p in entity.coordinates], True, item))
        case ir.Ellipse():
            points = flatten_ellipse(
                entity.center,
                entity.major_axis,
                entity.ratio,
                entity.start_param,
                entity.end_param,
            )
            result.curves.append(Curve([scale.to_mm(point) for point in points], item))
        case ir.Spline():
            points = entity.coordinates + (entity.coordinates[:1] if entity.closed else [])
            result.curves.append(Curve([scale.to_mm(point) for point in points], item))
        case ir.Text():
            position = scale.to_mm(entity.position)
            result.labels.append(Label(entity.text, position, entity.height * mm, item))


def _add_segment(result: Linework, start: Vec, end: Vec, item: Item) -> None:
    if math.dist(start, end) > _SAME_POINT:
        result.segments.append(Segment(start, end, item))


def _add_polyline(result: Linework, entity: ir.Polyline, item: Item, scale: Scale) -> None:
    mm = scale.mm_per_unit
    wide = entity.width is not None and entity.width * mm > 1.0
    points = entity.coordinates + (entity.coordinates[:1] if entity.closed else [])
    for (start, end), (first, last) in zip(
        itertools.pairwise(points), entity.widths or [], strict=False
    ):
        if max(first, last) * mm > 20.0 and min(first, last) < 0.2 * max(first, last):
            wide_end, thin_end = (start, end) if first > last else (end, start)
            result.tapers.append((scale.to_mm(wide_end), scale.to_mm(thin_end), item))
    for start, end, bulge in segments(entity.coordinates, entity.bulges, entity.closed):
        first, second = scale.to_mm(start), scale.to_mm(end)
        if bulge != 0.0 and start != end:
            center, radius, start_angle, end_angle = bulge_to_arc(first, second, bulge)
            sweep = arc_sweep(start_angle, end_angle)
            width = entity.width * mm if wide and entity.width else 0.0
            result.arcs.append(ArcShape(center, radius, start_angle, sweep, item, width))
        elif wide and entity.width:
            if math.dist(first, second) <= _SAME_POINT:
                continue
            result.bands.append(Band(first, second, entity.width * mm, item))
        else:
            _add_segment(result, first, second, item)
    if entity.closed and len(entity.coordinates) >= 3 and not wide:
        points = flatten_polyline(entity.coordinates, entity.bulges, True)
        result.rings.append(Ring([scale.to_mm(point) for point in points], False, item))


def _collect_block_points(result: Linework) -> None:
    points: dict[str, list[Vec]] = defaultdict(list)
    for segment in result.segments:
        if segment.item.owner:
            points[segment.item.owner] += (segment.start, segment.end)
    for ring in result.rings:
        if ring.item.owner:
            points[ring.item.owner] += ring.points
    for band in result.bands:
        if band.item.owner:
            points[band.item.owner] += (band.start, band.end)
    for arc in result.arcs:
        if arc.item.owner:
            points[arc.item.owner] += arc_samples(arc)
    for block_id, block in result.blocks.items():
        block.points = points.get(block_id, [])


def arc_samples(arc: ArcShape, count: int = 4) -> list[Vec]:
    steps: Iterable[int] = range(count + 1)
    return [arc_point(arc.center, arc.radius, arc.start + arc.sweep * i / count) for i in steps]
