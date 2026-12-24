"""Interprets a drawing: from the IR to a building model. Deterministic, without AI.

The AI only ever helps with names: roles for layers and blocks arrive in the options. All geometry
in the result is measured here.
"""

import itertools
import math
import time
from collections import Counter, defaultdict
from collections.abc import Sequence

import numpy as np
import shapely
from shapely import Geometry, LineString, Point, Polygon, STRtree

from app.detection.circles import curves_in, path_of
from app.detection.elements import (
    FoundColumn,
    find_columns,
    find_room_names,
)
from app.detection.furniture import FoundFurniture, find_furniture
from app.detection.layer_names import is_any_fixture
from app.detection.linework import (
    ArcShape,
    Band,
    Linework,
    Ring,
    RoleTable,
    Segment,
    Vec,
    assign_roles,
    extract_linework,
)
from app.detection.marks import Mark, find_marks
from app.detection.settings import DetectionSettings
from app.detection.stairs import FoundStair, find_stairs
from app.detection.strips import (
    Strip,
    StripResult,
    Thicknesses,
    find_strips,
    on_own_circles,
)
from app.detection.walls import FoundWall, WallBuilder
from app.errors import ProcessingError
from app.geometry.curves import arc_point
from app.geometry.plan import build_plan, model_origin, resolve
from app.schemas import ir
from app.schemas import model as m

MAX_QUESTIONS = 200
MAX_SOURCES = 100


def detect(
    drawing: ir.DrawingIR,
    options: m.DetectionOptions,
    settings: DetectionSettings | None = None,
) -> m.DetectionResult:
    started = time.monotonic()
    settings = settings or DetectionSettings()
    roles = assign_roles(drawing, options)
    linework = extract_linework(drawing, roles, options.unit)
    ai_items = _ai_items(drawing, roles)

    stairs = find_stairs(linework, settings)
    columns = find_columns(linework, settings)
    marks = find_marks(linework, settings)
    candidates = _Candidates(linework, stairs, columns, marks, settings)
    strips = candidates.strips()
    for mark in marks:
        mark.by_ai = any(source in ai_items for source in mark.entity_ids)
    walls = WallBuilder(
        strips.strips,
        [column.polygon for column in columns],
        marks,
        linework.segments,
        settings,
        linework.arcs,
    ).build()
    walls = _drop_unlikely(walls, strips, candidates.guessed)

    _check_size(walls, columns, stairs)

    builder = _ModelBuilder(linework, candidates.guessed, strips, ai_items)
    model = builder.build(options.unit, walls, columns, stairs)
    plan = build_plan(model)
    model.rooms = builder.rooms(model, [space.polygon for space in plan.spaces])
    solid = builder.to_linework(plan.solid, model_origin(model))
    found, crowded = find_furniture(linework, settings, solid)
    found, lamps = _without_lamps(found, linework, roles)
    furniture, too_many = _largest(found, m.MAX_FURNITURE)
    too_many += _too_crowded(crowded) + lamps
    model.furniture = builder.furniture(furniture)
    issues = _unplaced_doors(linework, marks, walls) + too_many
    issues += _unread_curves(linework, walls, columns, settings)
    report = m.DetectionReport(
        roles=roles.assignments(),
        wall_layers=candidates.wall_layers,
        guessed_wall_layers=candidates.guessed,
        issues=issues,
        duration_ms=int((time.monotonic() - started) * 1000),
    )
    return m.DetectionResult(
        model=model,
        resolution=resolve(model),
        report=report,
        questions=_questions(drawing, roles, options.unit),
    )


def _check_size(walls: Sequence[FoundWall], *others: Sequence) -> None:
    openings = sum(len(wall.openings) for wall in walls)
    if max(len(walls), openings, *(len(items) for items in others)) > m.MAX_ELEMENTS:
        raise ProcessingError(
            "too_complex",
            f"The drawing has more than {m.MAX_ELEMENTS} walls, openings or columns. "
            "Keep one floor plan in the file and try again.",
        )


def _largest(
    found: list[FoundFurniture], limit: int
) -> tuple[list[FoundFurniture], list[m.ModelIssue]]:
    """Rows of seats are no reason to refuse a plan."""
    if len(found) <= limit:
        return found, []
    smallest = sorted((piece.outline.area for piece in found), reverse=True)[limit - 1]
    kept = [piece for piece in found if piece.outline.area >= smallest][:limit]
    message = (
        f"The drawing has {len(found)} pieces of furniture. Only the {limit} largest are kept."
    )
    return kept, [m.ModelIssue(code="furniture_left_out", severity="warning", message=message)]


#: Nobody draws this many pieces of furniture without a name that says what they are.
_MANY_LAMPS = 20


def _without_lamps(
    found: list[FoundFurniture], linework: Linework, roles: RoleTable
) -> tuple[list[FoundFurniture], list[m.ModelIssue]]:
    """On layers called "fixtures" are toilets and basins, or lamps. Many without a name are lamps.

    The user can say that such a layer holds furniture, and then it is kept.
    """
    unclear = {
        name
        for name, role in roles.layers.items()
        if role.role == "fixture" and role.origin == "name" and is_any_fixture(name)
    }
    unknown: dict[str, set[int]] = defaultdict(set)
    for piece in found:
        block = linework.nesting.get(piece.entity_ids[0]) if piece.entity_ids else None
        if block and piece.kind == "other" and block[1] in unclear:
            unknown[block[1]].add(id(piece))
    lamps = {name: pieces for name, pieces in unknown.items() if len(pieces) >= _MANY_LAMPS}
    if not lamps:
        return found, []
    gone = set().union(*lamps.values())
    message = (
        f"{len(gone)} objects on {_listed(list(lamps))} are probably lamps, so they were left out. "
        "If they are furniture, set the meaning of the layer."
    )
    issue = m.ModelIssue(code="furniture_left_out", severity="warning", message=message)
    return [piece for piece in found if id(piece) not in gone], [issue]


def _listed(names: list[str]) -> str:
    shown = ", ".join(f"“{name}”" for name in names[:3])
    return f"{shown} and {len(names) - 3} more" if len(names) > 3 else shown


def _too_crowded(names: list[str]) -> list[m.ModelIssue]:
    if not names:
        return []
    message = (
        f"Some furniture in {_listed(names)} was left out, because too many lines cross each other."
    )
    return [m.ModelIssue(code="furniture_left_out", severity="warning", message=message)]


def _ai_items(drawing: ir.DrawingIR, roles: RoleTable) -> set[str]:
    """Entities whose meaning comes from the AI."""
    layers = {name for name, role in roles.layers.items() if role.origin == "ai"}
    blocks = {name for name, role in roles.blocks.items() if role.origin == "ai"}
    return {
        entity.id
        for entity in drawing.entities
        if entity.layer in layers or (isinstance(entity, ir.Insert) and entity.block in blocks)
    }


# --- Which lines can be walls ---


class _Candidates:
    def __init__(
        self,
        linework: Linework,
        stairs: Sequence[FoundStair],
        columns: Sequence[FoundColumn],
        marks: Sequence[Mark],
        settings: DetectionSettings,
    ) -> None:
        self._linework = linework
        self._settings = settings
        self._used = {source for column in columns for source in column.entity_ids}
        self._columns = [column.polygon for column in columns]
        self._everything = [*linework.segments, *linework.bands] + [
            Segment(start, end, linework.rings[0].item)
            for column in columns
            for start, end in itertools.pairwise(column.polygon.exterior.coords)
        ]
        self._other = {id(segment) for stair in stairs for segment in stair.segments}
        self._other |= {id(segment) for mark in marks for segment in mark.symbol}
        self._other |= _nested_shapes(linework.segments)
        self._other |= _leaves(linework.segments, marks)
        swings = {source for mark in marks if mark.swing for source in mark.entity_ids}
        circles = [
            ArcShape(ring.circle[0], ring.circle[1], 0.0, 360.0, ring.item)
            for ring in linework.rings
            if ring.circle and not ring.filled
        ]
        self._arcs = [
            arc
            for arc in (*linework.arcs, *circles)
            if arc.item.id not in swings
            and arc.item.id not in self._used
            and id(arc) not in self._other
        ]
        self._everything += [
            Segment(start, end, arc.item)
            for arc in self._arcs
            for start, end in itertools.pairwise(path_of(arc))
        ]
        self._stairs = [stair.outline.buffer(-30.0) for stair in stairs if not stair.named]
        named = [item for item in self._all_lines() if item.item.role == "wall"]
        filled = [ring for ring in linework.rings if ring.filled and ring.item.role == "wall"]
        #: No layer or block is known to hold walls.
        named += [arc for arc in self._arcs if arc.item.role == "wall"]
        self.guessed = not named and not filled
        self.wall_layers: list[str] = []

    def _all_lines(self) -> list[Segment | Band]:
        return [*self._linework.segments, *self._linework.bands]

    def strips(self) -> StripResult:
        if self.guessed:
            return self._guess()
        lines = [item for item in self._all_lines() if item.item.role == "wall"]
        arcs = [arc for arc in self._arcs if arc.item.role == "wall"]
        rings = [
            ring
            for ring in self._linework.rings
            if ring.filled and ring.item.role in ("wall", "hatch", None)
        ]
        self.wall_layers = sorted(
            {item.item.layer for item in (*lines, *arcs)}
            | {ring.item.layer for ring in rings if ring.item.role == "wall"}
        )
        found = self._find(lines, rings, arcs)
        if self._paired(found) < 0.3:
            # Walls drawn as filled areas without outline.
            outlined = self._find(lines + _outlines(rings), rings, arcs)
            if self._paired(outlined) >= 0.3:
                return outlined
        if self._paired(found) < 0.3 and not any(strip.kind == "band" for strip in found.strips):
            return _single_lines(found)
        return found

    def _find(
        self,
        lines: Sequence[Segment | Band],
        rings: Sequence[Ring],
        arcs: Sequence[ArcShape] = (),
    ) -> StripResult:
        segments = [item for item in lines if isinstance(item, Segment)]
        bands = [item for item in lines if isinstance(item, Band)]
        more, chords = curves_in(segments, arcs, self._settings)
        segments = [item for item in segments if id(item) not in chords]
        return find_strips(segments, bands, rings, self._columns, self._settings, [*arcs, *more])

    @staticmethod
    def _paired(found: StripResult) -> float:
        """Share of the line length that lies on both sides of a wall."""
        total = found.face_length
        paired = sum(2.0 * strip.length for strip in found.strips if strip.kind == "lines")
        return paired / total if total else 0.0

    def _guess(self) -> StripResult:
        """Looks for layers whose lines mostly come in pairs at wall distance."""
        by_layer: dict[str, list[Segment | Band]] = defaultdict(list)
        for item in self._all_lines():
            if item.item.role is None and item.item.owner is None and self._may_be_wall(item):
                by_layer[item.item.layer].append(item)
        rings = [r for r in self._linework.rings if r.filled and r.item.role in ("hatch", None)]
        scores: dict[str, float] = {}
        for layer, lines in by_layer.items():
            lines = _without_loose_ends(lines, self._everything, 1.7 * self._settings.snap)
            by_layer[layer] = lines
            found = self._find(lines, rings)
            length = sum(strip.length for strip in found.strips)
            bands = any(strip.kind == "band" for strip in found.strips)
            if bands or self._paired(found) >= 0.4:
                scores[layer] = length
        best = max(scores.values(), default=0.0)
        chosen = [layer for layer, value in scores.items() if value >= 0.4 * best]
        if not chosen:
            curved = self._only_curves(by_layer, rings)
            if curved is not None:
                return curved
            outlined = self._find(_outlines(rings), rings)
            self.wall_layers = sorted({ring.item.layer for ring in rings})
            return outlined
        self.wall_layers = sorted(chosen)
        lines = [item for layer in chosen for item in by_layer[layer]]
        return self._find(lines, rings, self._loose_arcs(chosen))

    def _only_curves(
        self, by_layer: dict[str, list[Segment | Band]], rings: Sequence[Ring]
    ) -> StripResult | None:
        """A round building has no straight walls at all."""
        best = None
        for layer in sorted({arc.item.layer for arc in self._arcs if arc.item.role is None}):
            found = self._find(by_layer.get(layer, []), rings, self._loose_arcs([layer]))
            length = sum(strip.length for strip in found.strips)
            if self._paired(found) >= 0.4 and (best is None or length > best[0]):
                best = (length, layer, found)
        if best is None:
            return None
        self.wall_layers = [best[1]]
        return best[2]

    def _loose_arcs(self, layers: Sequence[str]) -> list[ArcShape]:
        """Arcs without a name that end at something. Others are leaders, swings and symbols."""
        tree = STRtree(
            shapely.linestrings(np.array([(item.start, item.end) for item in self._everything]))
        )
        result = []
        for arc in self._arcs:
            if arc.item.role is not None or arc.item.owner is not None:
                continue
            if arc.item.layer not in layers or arc.radius < _SMALLEST_CURVE:
                continue
            path = path_of(arc)
            pieces = len(path) - 1
            # Its own pieces do not count: one at each end.
            touching = [
                len(tree.query(Point(end), "dwithin", distance=1.7 * self._settings.snap))
                for end in (path[0], path[-1])
            ]
            if arc.sweep < 360.0 and min(touching) <= _own_pieces(path, 1.7 * self._settings.snap):
                continue
            middle = Point(path[pieces // 2])
            if not any(area.contains(middle) for area in (*self._stairs, *self._columns)):
                result.append(arc)
        return result

    def _may_be_wall(self, line: Segment | Band) -> bool:
        if line.item.id in self._used or id(line) in self._other:
            return False
        middle = Point((line.start[0] + line.end[0]) / 2.0, (line.start[1] + line.end[1]) / 2.0)
        # Cladding and the steel inside a column are drawn within its outline.
        return not any(area.contains(middle) for area in (*self._stairs, *self._columns))


#: A door leaf is not thicker than this.
_LEAF = 80.0


def _leaves(segments: Sequence[Segment], marks: Sequence[Mark]) -> set[int]:
    """Lines of door leaves. Drawn as thin rectangles they look like the pieces of a wall."""
    leaves = [
        LineString([mark.swing.hinge, mark.swing.ends[mark.swing.open_end]])
        for mark in marks
        if mark.swing and mark.swing.open_end is not None
    ]
    if not leaves or not segments:
        return set()
    lines = shapely.linestrings(np.array([(item.start, item.end) for item in segments]))
    tree = STRtree(lines)
    return {
        id(segments[index])
        for leaf in leaves
        for index in tree.query(leaf.buffer(_LEAF), predicate="contains").tolist()
        if segments[index].length >= 0.85 * leaf.length
    }


def _outlines(rings: Sequence[Ring]) -> list[Segment]:
    result = []
    for ring in rings:
        for start, end in zip(ring.points, [*ring.points[1:], ring.points[0]], strict=True):
            if math.dist(start, end) > 0.5:
                result.append(Segment(start, end, ring.item))
    return result


#: No room is this small. In millimetres.
_OBJECT_SIZE = 2600.0


def _nested_shapes(segments: Sequence[Segment]) -> set[int]:
    """Furniture is often a small closed shape with another one inside. Returns its lines."""
    small = [
        segment
        for segment in segments
        if segment.item.role is None
        and segment.item.owner is None
        and segment.length <= _OBJECT_SIZE
    ]
    if not small:
        return set()
    lines = shapely.set_precision(
        shapely.linestrings(np.array([(item.start, item.end) for item in small])), 0.1
    )
    shapes = [
        shape
        for shape in shapely.get_parts(shapely.polygonize(lines))
        if shape.interiors and _larger_side(shape) <= _OBJECT_SIZE
    ]
    if not shapes:
        return set()
    corners = {
        (round(x, 1), round(y, 1))
        for shape in shapes
        for ring in (shape.exterior, *shape.interiors)
        for x, y in ring.coords
    }
    # Only whole sides: a wall face that the furniture stands against is not part of it.
    return {
        id(item)
        for item, line in zip(small, lines, strict=True)
        if all((round(x, 1), round(y, 1)) in corners for x, y in line.coords)
    }


def _larger_side(shape: Polygon) -> float:
    left, bottom, right, top = shape.bounds
    return max(right - left, top - bottom)


def _without_loose_ends(
    lines: list[Segment | Band], everything: Sequence[Segment | Band], tolerance: float
) -> list[Segment | Band]:
    """Leaves out lines with an end that touches nothing, such as grid lines and leaders."""
    if not lines:
        return []
    ends = np.array([(item.start, item.end) for item in lines])
    tree = STRtree(shapely.linestrings(np.array([(item.start, item.end) for item in everything])))
    touching = np.zeros((len(lines), 2), dtype=int)
    for side in (0, 1):
        left, _ = tree.query(shapely.points(ends[:, side]), predicate="dwithin", distance=tolerance)
        np.add.at(touching[:, side], left, 1)
    # Every end touches its own line.
    return [
        item
        for item, counts in zip(lines, touching, strict=True)
        if isinstance(item, Band) or counts.min() >= 2
    ]


#: Without a layer for walls, smaller arcs are taken for symbols and furniture.
_SMALLEST_CURVE = 500.0


def _own_pieces(path: Sequence[Vec], distance: float) -> int:
    """How many pieces of a path are near its end."""
    end = Point(path[-1])
    return sum(LineString(piece).distance(end) <= distance for piece in itertools.pairwise(path))


def _single_lines(found: StripResult) -> StripResult:
    """Walls drawn as one line each. Their thickness is not in the drawing."""
    strips = [
        Strip(
            frame,
            face.rho,
            0.0,
            face.low,
            face.high,
            list(dict.fromkeys(source for _, _, source in face.sources)),
            face.high - face.low,
            kind="single",
        )
        for frame, faces in found.faces
        for face in faces
        if face.high - face.low >= 100.0
    ]
    return StripResult(on_own_circles(strips), [], found.faces)


#: Furniture and shelves are shorter than this, or not as slender. In millimetres.
_LONG_WALL = 3000.0
_SLENDER = 8.0


def _drop_unlikely(walls: list[FoundWall], strips: StripResult, guessed: bool) -> list[FoundWall]:
    """Without a wall layer, furniture also looks like walls. Walls hold on to each other."""
    walls = [wall for wall in walls if wall.length >= 50.0]
    if not guessed:
        return walls
    amounts = Thicknesses()
    for wall in walls:
        amounts.add(wall.thickness, wall.length)
    result = []
    for wall in walls:
        ends = sum(wall.joined)
        firm = ends - sum(wall.led)
        usual = amounts.share(wall.thickness) >= 0.2
        long = wall.length >= _LONG_WALL
        slender = wall.length >= _SLENDER * wall.thickness
        held = ends > 0 or wall.hosts > 0
        # Hardly anything else is drawn as two arcs around the same centre that meet a wall.
        round_one = wall.bulge > 0.0 and slender and ends > 0
        if firm == 2 or ((ends or long) and usual) or (long and slender and held) or round_one:
            result.append(wall)
    return result


# --- Model ---


class _ModelBuilder:
    def __init__(
        self, linework: Linework, guessed: bool, strips: StripResult, ai_items: set[str]
    ) -> None:
        self._linework = linework
        self._scale = linework.scale
        self._guessed = guessed
        self._common = strips.common
        self._ai = ai_items
        self._layers = {item.item.id: item.item.layer for item in linework.segments}
        self._layers |= {item.item.id: item.item.layer for item in linework.bands}
        self._layers |= {item.item.id: item.item.layer for item in linework.arcs}
        self._layers |= {item.item.id: item.item.layer for item in linework.rings}

    def _source(self, ids: Sequence[str], confidence: float, evidence: list[str], by_ai=False):
        by_ai = by_ai or any(source in self._ai for source in ids)
        return m.Source(
            method="ai" if by_ai else "rules",
            confidence=round(max(0.05, confidence - (0.1 if by_ai else 0.0)), 2),
            entity_ids=list(ids)[:MAX_SOURCES],
            evidence=evidence,
        )

    def build(
        self,
        unit: ir.Unit,
        walls: list[FoundWall],
        columns: list[FoundColumn],
        stairs: list[FoundStair],
    ) -> m.BuildingModel:
        model = m.BuildingModel(
            unit=unit, heights=m.Heights(), walls=[], openings=[], columns=[], stairs=[], rooms=[]
        )
        openings = 0
        for number, wall in enumerate(walls, start=1):
            model.walls.append(self._wall(f"w{number}", wall))
            length = wall.length if wall.bulge else math.dist(wall.start, wall.end)
            for opening in sorted(wall.openings, key=lambda item: item.low):
                low, high = max(opening.low - wall.low, 0.0), min(opening.high - wall.low, length)
                if high - low < 1.0:
                    continue
                openings += 1
                model.openings.append(
                    m.Opening(
                        id=f"o{openings}",
                        kind=opening.kind,
                        wall_id=f"w{number}",
                        position=self._scale.length((low + high) / 2.0),
                        width=self._scale.length(high - low),
                        swing=m.Swing(hinge=opening.swing[0], side=opening.swing[1])
                        if opening.swing
                        else None,
                        source=self._source(
                            opening.entity_ids,
                            opening.confidence - (0.1 if self._guessed else 0.0),
                            opening.evidence,
                            opening.by_ai,
                        ),
                    )
                )
        for number, column in enumerate(columns, start=1):
            model.columns.append(self._column(f"c{number}", column))
        for number, stair in enumerate(stairs, start=1):
            model.stairs.append(self._stair(f"s{number}", stair))
        return model

    def _wall(self, name: str, wall: FoundWall) -> m.Wall:
        ids = list(dict.fromkeys(source for strip in wall.strips for source in strip.entity_ids))
        layers = sorted({self._layers[source] for source in ids if source in self._layers})
        where = " and ".join(f"“{layer}”" for layer in layers[:2])
        kind = wall.strips[0].kind
        confidence = 0.65 if self._guessed else 0.95
        lines = "arcs" if wall.bulge else "lines"
        if kind == "single":
            evidence = [f"A single {lines[:-1]} on layer {where}"]
            confidence = 0.6
        elif kind == "band":
            evidence = [f"A line {wall.thickness:.0f} mm wide on layer {where}"]
        else:
            evidence = [f"Parallel {lines} {wall.thickness:.0f} mm apart on layer {where}"]
            if not any(abs(wall.thickness - other) <= 5.0 for other in self._common):
                evidence.append("This thickness is rare in the drawing")
                confidence -= 0.2
        if any(strip.filled for strip in wall.strips):
            evidence.append("The area between them is hatched")
            confidence += 0.1 if self._guessed else 0.03
        if not any(wall.joined) and not wall.hosts:
            evidence.append("It touches no other wall")
            confidence -= 0.25
        if self._guessed:
            evidence.append("No layer is known to hold walls")
        return m.Wall(
            id=name,
            start=self._scale.to_drawing(wall.start),
            end=self._scale.to_drawing(wall.end),
            bulge=min(wall.bulge, 1.0),
            thickness=self._scale.length(wall.thickness) if wall.thickness else None,
            source=self._source(ids, confidence, evidence),
        )

    def _column(self, name: str, column: FoundColumn) -> m.Column:
        shape = self._shape(column.polygon, column.circle)
        source = self._source(column.entity_ids, 0.9 if column.named else 0.6, [column.evidence])
        return m.Column(id=name, shape=shape, source=source)

    def _stair(self, name: str, stair: FoundStair) -> m.Stair:
        def ring(polygon: Polygon) -> list[Vec]:
            return [self._scale.to_drawing((x, y)) for x, y in polygon.exterior.coords[:-1]]

        return m.Stair(
            id=name,
            outline=ring(stair.outline),
            step_lines=stair.step_lines,
            flights=[
                m.Flight(
                    start=self._scale.to_drawing(run.axis.start),
                    end=self._scale.to_drawing(run.axis.end),
                    width=self._scale.length(run.width),
                    risers=run.risers,
                )
                for run in stair.flights
            ],
            landings=[ring(landing) for landing in stair.landings],
            up=stair.up,
            source=self._source(stair.entity_ids, stair.confidence, stair.evidence),
        )

    def furniture(self, found: Sequence[FoundFurniture]) -> list[m.Furniture]:
        return [
            m.Furniture(
                id=f"f{number}",
                kind=piece.kind,
                shape=self._shape(piece.outline, piece.circle),
                front=piece.front,
                source=self._source(piece.entity_ids, piece.confidence, piece.evidence),
            )
            for number, piece in enumerate(found, start=1)
        ]

    def _shape(
        self, polygon: Polygon, circle: tuple[Vec, float] | None
    ) -> m.PolygonShape | m.CircleShape:
        if circle:
            center, radius = circle
            return m.CircleShape(
                center=self._scale.to_drawing(center), radius=self._scale.length(radius)
            )
        tolerance = 1.0
        outline = polygon.simplify(tolerance).exterior.coords[:-1]
        while len(outline) > 200:
            tolerance *= 2.0
            outline = polygon.simplify(tolerance).exterior.coords[:-1]
        return m.PolygonShape(points=[self._scale.to_drawing((x, y)) for x, y in outline])

    def to_linework(self, shape: Geometry, origin: Vec) -> Geometry:
        """From drawing units relative to `origin` to millimetres from the middle of the drawing."""
        mm = self._scale.mm_per_unit
        shift = np.array(origin) - np.array(self._scale.origin)
        return shapely.transform(shape, lambda xy: (xy + shift) * mm)

    def rooms(self, model: m.BuildingModel, spaces: Sequence[Polygon]) -> list[m.Room]:
        origin = model_origin(model)
        local = [self.to_linework(space, origin) for space in spaces]
        found = find_room_names(self._linework.labels, local)
        return [
            m.Room(
                id=f"r{number}",
                name=room.name,
                anchor=self._scale.to_drawing(room.position),
                source=self._source([room.entity_id], room.confidence, [room.evidence]),
            )
            for number, room in enumerate(found, start=1)
        ]


# --- What was left out ---


def _unplaced_doors(
    linework: Linework, marks: Sequence[Mark], walls: Sequence[FoundWall]
) -> list[m.ModelIssue]:
    left = [mark for mark in marks if mark.kind in ("door", "window") and not mark.used]
    # Loose lines on a door layer are leaves and frames; only whole symbols count.
    left = [mark for mark in left if mark.swing or mark.owner]
    return [
        m.ModelIssue(
            code="door_without_wall",
            severity="warning",
            message=f"A {mark.kind} in the drawing is not in any wall that was found.",
            element_ids=[],
            location=linework.scale.to_drawing(mark.swing.hinge if mark.swing else mark.points[0]),
        )
        for mark in left
    ]


def _unread_curves(
    linework: Linework,
    walls: Sequence[FoundWall],
    columns: Sequence[FoundColumn],
    settings: DetectionSettings,
) -> list[m.ModelIssue]:
    """Pairs of arcs on a wall layer that no wall was made of."""
    arcs = [arc for arc in linework.arcs if arc.item.role == "wall"]
    arcs.sort(key=lambda arc: (round(arc.center[0] / 10.0), round(arc.center[1] / 10.0)))
    taken = STRtree([wall.quad() for wall in walls] + [column.polygon for column in columns])
    issues = []
    seen: list[Vec] = []
    for index, arc in enumerate(arcs):
        for other in arcs[index + 1 : index + 6]:
            if not _concentric(arc, other, settings) or arc.center in seen:
                continue
            middle = arc.start + arc.sweep / 2.0
            point = arc_point(arc.center, (arc.radius + other.radius) / 2.0, middle)
            if len(taken.query(Point(point), predicate="dwithin", distance=settings.snap)):
                continue
            seen.append(arc.center)
            issues.append(
                m.ModelIssue(
                    code="curved_wall",
                    severity="warning",
                    message="This curve is on a wall layer, but could not be read as a wall. "
                    "Draw the wall here if there is one.",
                    location=linework.scale.to_drawing(point),
                )
            )
    return issues


def _concentric(first: ArcShape, second: ArcShape, settings: DetectionSettings) -> bool:
    apart = abs(first.radius - second.radius)
    return (
        math.dist(first.center, second.center) <= settings.snap
        and settings.min_wall_thickness <= apart <= settings.max_wall_thickness
    )


def _questions(drawing: ir.DrawingIR, roles: RoleTable, unit: ir.Unit) -> list[m.RoleQuestion]:
    """Names nobody could place. Nothing else about the drawing goes to the AI."""
    metres = ir.MM_PER_UNIT[unit] / 1000.0
    on_layer: dict[str, Counter[str]] = defaultdict(Counter)
    in_block: dict[str, Counter[str]] = defaultdict(Counter)
    sizes: dict[str, tuple[float, float]] = {}
    owner: dict[str, str] = {}
    unplaced: set[str] = set()

    def known(layer: str) -> bool:
        return roles.layers[layer].role is not None

    for entity in drawing.entities:
        on_layer[entity.layer][entity.type] += 1
        if entity.parent in owner:
            in_block[owner[entity.parent]][entity.type] += 1
        if isinstance(entity, ir.Insert):
            owner[entity.id] = entity.block
            # Says enough: a block on the door layer, or the arrow head of a dimension.
            outer = owner.get(entity.parent or "")
            inside = roles.blocks[outer].role is not None if outer else entity.parent is not None
            if not known(entity.layer) and not inside:
                unplaced.add(entity.block)
            if entity.extents and entity.block not in sizes:
                width = (entity.extents.max[0] - entity.extents.min[0]) * metres
                depth = (entity.extents.max[1] - entity.extents.min[1]) * metres
                sizes[entity.block] = (round(min(width, depth), 2), round(max(width, depth), 2))
    questions = []
    open_roles = [role for role in roles.assignments() if role.role is None and role.count > 0]
    for role in sorted(open_roles, key=lambda item: -item.count):
        # Layer 0 is where everything lands that nobody sorted.
        if role.kind == "layer" and role.name == "0":
            continue
        if role.kind == "block" and role.name not in unplaced:
            continue
        contents = on_layer[role.name] if role.kind == "layer" else in_block[role.name]
        questions.append(
            m.RoleQuestion(
                id=f"q{len(questions) + 1}",
                kind=role.kind,
                name=role.name,
                count=role.count,
                contents=dict(contents),
                size_m=sizes.get(role.name) if role.kind == "block" else None,
            )
        )
    return questions[:MAX_QUESTIONS]
