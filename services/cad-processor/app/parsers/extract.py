"""Turns modelspace into a flat list of IR entities in world coordinates.

Inserts and dimensions are emitted themselves and then expanded; the expanded entities refer to them
through `parent`. The total is bounded, because a small file with nested blocks can expand without
limit.
"""

import itertools
import logging
import math
from collections import Counter
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field

import ezdxf.path
from ezdxf import upright
from ezdxf.document import Drawing
from ezdxf.entities import DXFEntity, DXFGraphic
from ezdxf.enums import TextEntityAlignment
from ezdxf.math import Matrix44, Vec3
from ezdxf.protocols import SupportsVirtualEntities, virtual_entities

from app.errors import ProcessingError
from app.geometry import curves
from app.geometry.entities import entity_extents
from app.parsers.layers import LayerTable, aci_hex, rgb_hex
from app.schemas import ir

logger = logging.getLogger("cad_processor")

FLATTENING_RATIO = 0.001
MAX_BLOCK_DEPTH = 32

BYBLOCK, BYLAYER = 0, 256

# Drawn as text or arrows by CAD programs; the parts that matter are picked up when expanded.
_EXPANDABLE = frozenset(
    {"MLINE", "LEADER", "MLEADER", "MULTILEADER", "ACAD_TABLE", "ACAD_PROXY_ENTITY"}
)
_NOT_DRAWN = frozenset({"VIEWPORT", "ATTDEF", "SEQEND", "VERTEX"})

_HALIGN = {
    TextEntityAlignment.CENTER: "center",
    TextEntityAlignment.MIDDLE: "center",
    TextEntityAlignment.BOTTOM_CENTER: "center",
    TextEntityAlignment.MIDDLE_CENTER: "center",
    TextEntityAlignment.TOP_CENTER: "center",
    TextEntityAlignment.RIGHT: "right",
    TextEntityAlignment.BOTTOM_RIGHT: "right",
    TextEntityAlignment.MIDDLE_RIGHT: "right",
    TextEntityAlignment.TOP_RIGHT: "right",
}
_VALIGN = {
    TextEntityAlignment.MIDDLE: "middle",
    TextEntityAlignment.BOTTOM_LEFT: "bottom",
    TextEntityAlignment.BOTTOM_CENTER: "bottom",
    TextEntityAlignment.BOTTOM_RIGHT: "bottom",
    TextEntityAlignment.MIDDLE_LEFT: "middle",
    TextEntityAlignment.MIDDLE_CENTER: "middle",
    TextEntityAlignment.MIDDLE_RIGHT: "middle",
    TextEntityAlignment.TOP_LEFT: "top",
    TextEntityAlignment.TOP_CENTER: "top",
    TextEntityAlignment.TOP_RIGHT: "top",
}
_DIMENSION_KIND = {
    0: "linear",
    1: "aligned",
    2: "angular",
    3: "diameter",
    4: "radius",
    5: "angular",
    6: "ordinate",
    8: "arc",
}


def _readable(entity: DXFGraphic, angle: float, halign: str, valign: str) -> tuple[float, str, str]:
    """Rotation and alignment of a text, without mirroring.

    Text in a mirrored block is stored back to front. The IR has no mirrored text, so such a text
    gets the rotation and alignment that put readable text into the same box.
    """
    if entity.dxf.get("extrusion", Vec3(0, 0, 1)).z >= 0:
        return angle, halign, valign
    radians = math.radians(angle)
    cos, sin = round(math.cos(radians), 6), round(math.sin(radians), 6)
    if cos > 0 or (cos == 0 and sin > 0):
        # Already reads from the left or from below: turn the letters over along the baseline.
        return angle, halign, {"middle": "middle", "top": "bottom"}.get(valign, "top")
    flipped = {"left": "right", "right": "left"}.get(halign, halign)
    return angle - 180 if angle > 0 else angle + 180, flipped, valign


def _varying(widths: list[tuple[float, float]]) -> list[tuple[float, float]] | None:
    """Widths at the start and end of each segment. None if they are all the same."""
    values = {value for pair in widths for value in pair}
    if len(values) < 2 or not all(math.isfinite(value) and value >= 0 for value in values):
        return None
    return widths


class InvalidGeometry(Exception):
    """The entity has no usable shape, for example a line of zero length."""


class EmptyText(Exception):
    """Text without characters. Common and harmless, so it is not reported as a problem."""


@dataclass
class Extraction:
    entities: list[ir.Entity] = field(default_factory=list)
    source_counts: Counter[str] = field(default_factory=Counter)
    skipped: Counter[str] = field(default_factory=Counter)
    invalid: list[tuple[str, ir.Point | None]] = field(default_factory=list)
    elevated: list[str] = field(default_factory=list)
    proprietary: Counter[str] = field(default_factory=Counter)
    external_references: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class _Context:
    """What an expanded entity inherits from the insert or dimension that contains it."""

    parent: str | None = None
    layer: str | None = None
    color: str | None = None
    handle: str | None = None
    depth: int = 0


class Extractor:
    def __init__(self, doc: Drawing, layers: LayerTable, max_entities: int) -> None:
        self._doc = doc
        self._layers = layers
        self._max_entities = max_entities
        self._visited = 0
        self._elevation = 0.0
        self.result = Extraction()
        self._converters: dict[str, Callable[[DXFGraphic, dict], ir.Entity]] = {
            "LINE": self._line,
            "LWPOLYLINE": self._lwpolyline,
            "POLYLINE": self._polyline,
            "ARC": self._arc,
            "CIRCLE": self._circle,
            "ELLIPSE": self._ellipse,
            "SPLINE": self._spline,
            "TEXT": self._text,
            "ATTRIB": self._text,
            "MTEXT": self._mtext,
            "HATCH": self._hatch,
            "MPOLYGON": self._hatch,
            "SOLID": self._solid,
            "TRACE": self._solid,
            "3DFACE": self._solid,
            "POINT": self._point,
        }

    def run(self) -> Extraction:
        modelspace = self._doc.modelspace()
        self._flatten_scales()
        for entity in modelspace:
            self.result.source_counts[entity.dxftype()] += 1
        self._emit_all(modelspace, _Context())
        return self.result

    def _flatten_scales(self) -> None:
        """Some programs give flat blocks a height scale of zero, which cannot be calculated with.

        The height does not matter in a plan.
        """
        for entity in self._doc.entitydb.values():
            if entity.dxftype() == "INSERT" and abs(entity.dxf.get("zscale", 1.0)) < 1e-9:
                entity.dxf.zscale = 1.0

    # --- Traversal ---

    def _emit_all(self, entities: Iterable[DXFEntity], context: _Context) -> int:
        """Emits entities and returns how many direct children were kept."""
        emitted = 0
        for entity in entities:
            self._visited += 1
            if self._visited > self._max_entities:
                raise ProcessingError(
                    "too_complex",
                    f"The drawing expands to more than {self._max_entities:,} objects. "
                    "Remove unused blocks, trees or furniture, run PURGE, and try again.",
                )
            emitted += self._emit(entity, context)
        return emitted

    def _emit(self, entity: DXFEntity, context: _Context) -> bool:
        kind = entity.dxftype()
        if kind in _NOT_DRAWN:
            return False
        if entity.dxf.get("invisible", 0):
            # Dynamic blocks keep every unused visibility state as invisible geometry.
            self.result.skipped["(invisible)"] += 1
            return False

        if kind == "POLYLINE" and (entity.is_poly_face_mesh or entity.is_polygon_mesh):
            self.result.skipped["POLYLINE (3D mesh)"] += 1
            return False

        base = self._base(entity, context)
        self._elevation = 0.0
        before = len(self.result.entities), len(self.result.elevated)
        try:
            if kind == "INSERT":
                return self._insert(entity, base, context)
            if kind in {"DIMENSION", "ARC_DIMENSION", "LARGE_RADIAL_DIMENSION"}:
                return self._dimension(entity, base, context)
            if kind in self._converters:
                converted = self._converters[kind](entity, base)
                if self._elevation:
                    self.result.elevated.append(converted.id)
                self.result.entities.append(converted)
                return True
        except InvalidGeometry:
            self.result.invalid.append((kind, self._any_point(entity)))
            return False
        except EmptyText:
            self.result.skipped["(empty text)"] += 1
            return False
        except (ProcessingError, MemoryError):
            raise
        except Exception:
            # One object that breaks the rules must not cost the user the whole drawing.
            logger.warning("Could not convert a %s", kind, exc_info=True)
            del self.result.entities[before[0] :], self.result.elevated[before[1] :]
            self.result.invalid.append((kind, self._any_point(entity)))
            return False
        return self._expand_unknown(entity, kind, context)

    def _expand_unknown(self, entity: DXFEntity, kind: str, context: _Context) -> bool:
        before = len(self.result.entities)
        proprietary = kind == "ACAD_PROXY_ENTITY" or kind.startswith("AEC")
        if (kind in _EXPANDABLE or proprietary) and isinstance(entity, SupportsVirtualEntities):
            try:
                self._emit_all(virtual_entities(entity), context)
            except ProcessingError:
                raise
            except Exception:
                # Proxy graphics are written by third-party code and are often broken.
                del self.result.entities[before:]
        if len(self.result.entities) > before:
            return True
        if proprietary:
            self.result.proprietary[kind] += 1
        self.result.skipped[kind] += 1
        return False

    def _base(self, entity: DXFEntity, context: _Context) -> dict:
        layer = entity.dxf.get("layer", "0")
        # Content on layer 0 of a block takes the layer of the insert.
        layer = context.layer if context.layer and layer == "0" else self._layers.canonical(layer)
        source = entity.source_of_copy or entity
        return {
            "id": f"e{self._visited}",
            "handle": source.dxf.get("handle") or context.handle,
            "layer": layer,
            "color": self._color(entity, context),
            "parent": context.parent,
        }

    @staticmethod
    def _color(entity: DXFEntity, context: _Context) -> str | None:
        rgb = entity.rgb if isinstance(entity, DXFGraphic) else None
        if rgb is not None:
            return rgb_hex(rgb)
        index = entity.dxf.get("color", BYLAYER)
        if index == BYBLOCK:
            return context.color
        return aci_hex(index) if 1 <= index <= 255 else None

    @staticmethod
    def _any_point(entity: DXFEntity) -> ir.Point | None:
        for name in ("start", "insert", "center", "location"):
            value = entity.dxf.get(name) if entity.dxf.is_supported(name) else None
            if value is not None and curves.finite(value):
                return (value[0], value[1])
        return None

    # --- Coordinates ---

    def _xy(self, point: Iterable[float]) -> ir.Point:
        x, y, z = Vec3(point)
        if not curves.finite((x, y, z)):
            raise InvalidGeometry
        if abs(z) > 1e-6:
            self._elevation = z
        return (x, y)

    @staticmethod
    def _is_planar(entity: DXFGraphic) -> bool:
        """Makes mirrored entities upright, then reports whether they lie parallel to the plan."""
        upright.upright(entity)
        return Vec3(entity.dxf.get("extrusion", (0, 0, 1))).normalize().isclose((0, 0, 1))

    def _projected(self, entity: DXFGraphic, base: dict) -> ir.Polyline:
        """Plan view of a curve that is tilted out of the plan."""
        path = ezdxf.path.make_path(entity)
        points = [self._xy(point) for point in path.flattening(self._chord_error(path))]
        return self._make_polyline(base, points, None, None, path.is_closed)

    @staticmethod
    def _chord_error(path: ezdxf.path.Path) -> float:
        points = path.control_vertices()
        if not points or not curves.finite(*points):
            raise InvalidGeometry
        spread = Vec3(
            max(p.x for p in points) - min(p.x for p in points),
            max(p.y for p in points) - min(p.y for p in points),
        ).magnitude
        if spread == 0.0:
            raise InvalidGeometry
        return spread * FLATTENING_RATIO

    # --- Linework ---

    def _line(self, entity: DXFGraphic, base: dict) -> ir.Line:
        start, end = self._xy(entity.dxf.start), self._xy(entity.dxf.end)
        if start == end:
            raise InvalidGeometry
        return ir.Line(**base, start=start, end=end)

    def _make_polyline(
        self,
        base: dict,
        points: list[ir.Point],
        bulges: list[float] | None,
        width: float | None,
        closed: bool,
        widths: list[tuple[float, float]] | None = None,
    ) -> ir.Polyline:
        if len(set(points)) < 2:
            raise InvalidGeometry
        if bulges is not None:
            if not curves.finite(bulges):
                raise InvalidGeometry
            if not any(bulges):
                bulges = None
        closure = "flag" if closed else "open"
        if len(points) > 2 and points[0] == points[-1]:
            # The closing vertex is repeated; drop it so every outline has the same form.
            points = points[:-1]
            bulges = bulges[:-1] if bulges else None
            widths = widths[:-1] if widths else None
            closure = "flag" if closed else "coincident"
            closed = True
        return ir.Polyline(
            **base,
            coordinates=points,
            bulges=bulges,
            width=width,
            widths=widths if width is None else None,
            closed=closed,
            closure=closure,
        )

    def _lwpolyline(self, entity: DXFGraphic, base: dict) -> ir.Polyline:
        if not self._is_planar(entity):
            return self._projected(entity, base)
        rows = entity.get_points("xyseb")
        elevation = entity.dxf.get("elevation", 0.0)
        width = entity.dxf.get("const_width", 0.0)
        widths = {value for row in rows for value in (row[2], row[3])}
        if not width and len(widths) == 1:
            width = widths.pop()
        return self._make_polyline(
            base,
            [self._xy((row[0], row[1], elevation)) for row in rows],
            [row[4] for row in rows],
            width if width and width > 0 and math.isfinite(width) else None,
            entity.closed,
            _varying([(row[2], row[3]) for row in rows]),
        )

    def _polyline(self, entity: DXFGraphic, base: dict) -> ir.Entity:
        if entity.is_2d_polyline and not self._is_planar(entity):
            return self._projected(entity, base)
        # Bit 16 marks the control frame of a spline-fit polyline, which is not part of the curve.
        vertices = [vertex for vertex in entity.vertices if not vertex.dxf.flags & 16]
        width = entity.dxf.get("default_start_width", 0.0)
        if width != entity.dxf.get("default_end_width", 0.0):
            width = 0.0
        return self._make_polyline(
            base,
            [self._xy(vertex.dxf.location) for vertex in vertices],
            [vertex.dxf.get("bulge", 0.0) for vertex in vertices],
            width if width and width > 0 and math.isfinite(width) else None,
            entity.is_closed,
            _varying(
                [
                    (vertex.dxf.get("start_width", 0.0), vertex.dxf.get("end_width", 0.0))
                    for vertex in vertices
                ]
            ),
        )

    def _arc(self, entity: DXFGraphic, base: dict) -> ir.Entity:
        self._require_radius(entity)
        if not self._is_planar(entity):
            return self._projected(entity, base)
        return ir.Arc(
            **base,
            center=self._xy(entity.dxf.center),
            radius=entity.dxf.radius,
            start_angle=entity.dxf.start_angle,
            end_angle=entity.dxf.end_angle,
        )

    def _circle(self, entity: DXFGraphic, base: dict) -> ir.Entity:
        self._require_radius(entity)
        if not self._is_planar(entity):
            return self._projected(entity, base)
        return ir.Circle(**base, center=self._xy(entity.dxf.center), radius=entity.dxf.radius)

    @staticmethod
    def _require_radius(entity: DXFGraphic) -> None:
        # Some programs write a negative radius for mirrored circles; the size is still right.
        radius = abs(entity.dxf.radius)
        if not math.isfinite(radius) or radius < 1e-9:
            raise InvalidGeometry
        entity.dxf.radius = radius

    def _ellipse(self, entity: DXFGraphic, base: dict) -> ir.Entity:
        if not self._is_planar(entity):
            return self._projected(entity, base)
        major = self._xy(entity.dxf.major_axis)
        ratio = abs(entity.dxf.ratio)
        if major == (0.0, 0.0) or not math.isfinite(ratio) or ratio < 1e-9:
            raise InvalidGeometry
        return ir.Ellipse(
            **base,
            center=self._xy(entity.dxf.center),
            major_axis=major,
            ratio=ratio,
            start_param=entity.dxf.start_param,
            end_param=entity.dxf.end_param,
        )

    def _spline(self, entity: DXFGraphic, base: dict) -> ir.Spline:
        try:
            path = ezdxf.path.make_path(entity)
        except (ValueError, TypeError, ZeroDivisionError, IndexError) as error:
            raise InvalidGeometry from error
        points = [self._xy(point) for point in path.flattening(self._chord_error(path))]
        if len(set(points)) < 2:
            raise InvalidGeometry
        return ir.Spline(
            **base,
            coordinates=points,
            degree=max(1, entity.dxf.degree),
            closed=bool(entity.closed or path.is_closed),
        )

    # --- Areas, points and text ---

    def _hatch(self, entity: DXFGraphic, base: dict) -> ir.Hatch:
        loops = []
        for path in ezdxf.path.from_hatch(entity):
            points = [self._xy(point) for point in path.flattening(self._chord_error(path))]
            if len(points) > 1 and points[0] == points[-1]:
                points.pop()
            if len(points) >= 3:
                loops.append(points)
        if not loops:
            raise InvalidGeometry
        return ir.Hatch(
            **base,
            pattern=entity.dxf.get("pattern_name", "SOLID"),
            solid=bool(entity.dxf.get("solid_fill", 0)),
            loops=loops,
        )

    def _solid(self, entity: DXFGraphic, base: dict) -> ir.Solid:
        points = list(dict.fromkeys(self._xy(point) for point in entity.wcs_vertices()))
        if len(points) < 3:
            raise InvalidGeometry
        return ir.Solid(**base, coordinates=points)

    def _point(self, entity: DXFGraphic, base: dict) -> ir.PointEntity:
        return ir.PointEntity(**base, position=self._xy(entity.dxf.location))

    def _text(self, entity: DXFGraphic, base: dict) -> ir.Text:
        content = entity.plain_text().strip()
        height = entity.dxf.get("height", 0.0)
        if not content:
            raise EmptyText
        if not math.isfinite(height) or height <= 0:
            raise InvalidGeometry
        alignment, position, _ = entity.get_placement()
        ocs = entity.ocs()
        direction = ocs.to_wcs(Vec3.from_deg_angle(entity.dxf.get("rotation", 0.0)))
        rotation, halign, valign = _readable(
            entity,
            direction.angle_deg,
            _HALIGN.get(alignment, "left"),
            _VALIGN.get(alignment, "baseline"),
        )
        return ir.Text(
            **base,
            text=content,
            position=self._xy(ocs.to_wcs(position)),
            height=height,
            rotation=rotation,
            halign=halign,
            valign=valign,
            wrap_width=None,
        )

    def _mtext(self, entity: DXFGraphic, base: dict) -> ir.Text:
        content = entity.all_columns_plain_text().strip()
        height = entity.dxf.get("char_height", 0.0)
        if not content:
            raise EmptyText
        if not math.isfinite(height) or height <= 0:
            raise InvalidGeometry
        attachment = entity.dxf.get("attachment_point", 1) - 1
        rotation, halign, valign = _readable(
            entity,
            entity.get_rotation(),
            ("left", "center", "right")[attachment % 3],
            ("top", "middle", "bottom")[min(attachment // 3, 2)],
        )
        width = entity.columns.width if entity.has_columns else entity.dxf.get("width", 0.0)
        return ir.Text(
            **base,
            text=content,
            position=self._xy(entity.dxf.insert),
            height=height,
            rotation=rotation,
            halign=halign,
            valign=valign,
            wrap_width=width if width and math.isfinite(width) and width > 0 else None,
        )

    # --- Compound entities ---

    def _insert(self, entity: DXFGraphic, base: dict, context: _Context) -> bool:
        block = entity.block()
        name = entity.dxf.name
        if block is None:
            self.result.skipped["INSERT (missing block)"] += 1
            return False
        if block.block.is_xref or block.block.is_xref_overlay:
            self.result.external_references.append(name)
            self.result.skipped["INSERT (external reference)"] += 1
            return False
        if context.depth >= MAX_BLOCK_DEPTH:
            raise ProcessingError(
                "too_complex", "Blocks are nested too deeply, or a block contains itself."
            )
        if entity.mcount > 1:
            # An array insert: rows × columns copies of the block. _emit_all enforces the limit.
            return self._emit_all(entity.multi_insert(), context) > 0

        matrix = entity.matrix44()
        origin = matrix.transform(block.block.dxf.base_point)
        x_axis, y_axis = self._axes(matrix)
        mirrored = x_axis.x * y_axis.y - x_axis.y * y_axis.x < 0
        insert = ir.Insert(
            **base,
            block=name,
            position=self._xy(origin),
            rotation=x_axis.angle_deg,
            scale=(x_axis.magnitude, -y_axis.magnitude if mirrored else y_axis.magnitude),
            attributes={attrib.dxf.tag: attrib.plain_text() for attrib in entity.attribs},
        )
        self._emit_children(
            insert,
            # Lazy on purpose: _emit_all stops at the entity limit before the rest is expanded.
            itertools.chain(
                entity.virtual_entities(skipped_entity_callback=self._on_skipped), entity.attribs
            ),
            context,
        )
        return True

    @staticmethod
    def _axes(matrix: Matrix44) -> tuple[Vec3, Vec3]:
        """Plan-view images of the block's x and y axis; their length is the scale."""
        x, y = matrix.transform_direction((1, 0, 0)), matrix.transform_direction((0, 1, 0))
        return Vec3(x.x, x.y), Vec3(y.x, y.y)

    def _on_skipped(self, entity: DXFEntity, _reason: str) -> None:
        self.result.skipped[entity.dxftype()] += 1

    def _dimension(self, entity: DXFGraphic, base: dict, context: _Context) -> bool:
        override = entity.dxf.get("text", "")
        points = []
        for name in ("defpoint", "defpoint2", "defpoint3", "defpoint4", "defpoint5"):
            if entity.dxf.hasattr(name):
                points.append(self._xy(entity.dxf.get(name)))
        dimension = ir.Dimension(
            **base,
            kind=_DIMENSION_KIND.get(entity.dimtype, "unknown"),
            measurement=self._measurement(entity),
            text_override=override if override.strip() not in ("", "<>") else None,
            points=points,
        )
        self._emit_children(dimension, entity.virtual_entities(), context)
        return True

    @staticmethod
    def _measurement(entity: DXFGraphic) -> float | None:
        try:
            value = entity.get_measurement()
        except (TypeError, ValueError, ZeroDivisionError, ezdxf.DXFError):
            value = entity.dxf.get("actual_measurement")
        if isinstance(value, Vec3):  # ordinate: distance along the measured axis
            value = value.x if entity.dxf.dimtype & 64 else value.y
        return float(value) if value is not None and math.isfinite(value) else None

    def _emit_children(
        self,
        parent: ir.Insert | ir.Dimension,
        children: Iterable[DXFEntity],
        context: _Context,
    ) -> None:
        first_child = len(self.result.entities) + 1
        self.result.entities.append(parent)
        parent.child_count = self._emit_all(
            children,
            _Context(
                parent=parent.id,
                layer=parent.layer,
                color=parent.color,
                handle=parent.handle,
                depth=context.depth + 1,
            ),
        )
        if isinstance(parent, ir.Insert):
            for child in self.result.entities[first_child:]:
                if child.parent == parent.id:
                    parent.extents = curves.merge(parent.extents, entity_extents(child))
