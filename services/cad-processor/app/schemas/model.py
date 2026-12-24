"""Pydantic mirror of packages/shared/src/schemas/model.ts, which is the source of truth.

Lengths and coordinates are in drawing units. A value the drawing does not show is None.
"""

from typing import Annotated, Literal, Self, get_args

from pydantic import Field, model_validator

from app.schemas.ir import LayerCategory, Model, Unit

SCHEMA_VERSION = "1.0.0"

#: Limit for walls, openings and columns.
MAX_ELEMENTS = 5000
MAX_FURNITURE = 2000

Coordinate = Annotated[float, Field(ge=-1e13, le=1e13)]
Point = tuple[Coordinate, Coordinate]
Length = Annotated[float, Field(gt=0, le=1e12)]
Distance = Annotated[float, Field(ge=0, le=1e12)]
Id = Annotated[str, Field(min_length=1, max_length=64)]

Role = LayerCategory | Literal["other"]
ROLES: tuple[str, ...] = (*get_args(LayerCategory), "other")


class Source(Model):
    method: Literal["rules", "ai", "user"]
    confidence: float = Field(ge=0, le=1)
    entity_ids: list[Annotated[str, Field(max_length=64)]] = Field(max_length=100)
    evidence: list[Annotated[str, Field(max_length=300)]] = Field(max_length=10)


class Wall(Model):
    id: Id
    start: Point
    end: Point
    bulge: Annotated[float, Field(ge=-1, le=1)] = 0.0
    thickness: Length | None
    height: Length | None = None
    classification: Literal["external", "internal"] | None = None
    roof_side: Literal["slope", "gable"] | None = None
    material: Id | None = None
    source: Source


class Swing(Model):
    hinge: Literal["start", "end", "both"]
    side: Literal["left", "right"]


OpeningKind = Literal["door", "window", "opening"]


class Opening(Model):
    id: Id
    kind: OpeningKind
    wall_id: Id
    position: Distance
    width: Length
    height: Length | None = None
    sill: Distance | None = None
    swing: Swing | None = None
    source: Source


class PolygonShape(Model):
    type: Literal["polygon"] = "polygon"
    points: list[Point] = Field(min_length=3, max_length=200)


class CircleShape(Model):
    type: Literal["circle"] = "circle"
    center: Point
    radius: Length


class Column(Model):
    id: Id
    shape: Annotated[PolygonShape | CircleShape, Field(discriminator="type")]
    height: Length | None = None
    material: Id | None = None
    source: Source


class Flight(Model):
    start: Point
    end: Point
    width: Length
    risers: Annotated[int, Field(ge=2, le=200)] | None


Outline = Annotated[list[Point], Field(min_length=3, max_length=200)]


class Stair(Model):
    id: Id
    outline: Outline
    step_lines: Annotated[int, Field(gt=0)] | None
    flights: list[Flight] = Field(default_factory=list, max_length=10)
    landings: list[Outline] = Field(default_factory=list, max_length=9)
    up: Literal["forward", "backward"] | None = None
    height: Length | None = None
    material: Id | None = None
    source: Source

    @model_validator(mode="after")
    def _connected(self) -> Self:
        if len(self.landings) != max(len(self.flights) - 1, 0):
            raise ValueError("a stair needs a landing between every two flights")
        if any(flight.start == flight.end for flight in self.flights):
            raise ValueError("a flight has no length")
        return self


FurnitureKind = Literal[
    "bed",
    "sofa",
    "chair",
    "table",
    "cabinet",
    "counter",
    "appliance",
    "toilet",
    "basin",
    "bathtub",
    "shower",
    "other",
]


class Furniture(Model):
    id: Id
    kind: FurnitureKind
    shape: Annotated[PolygonShape | CircleShape, Field(discriminator="type")]
    front: Annotated[float, Field(ge=0, lt=360)] | None = None
    height: Length | None = None
    material: Id | None = None
    source: Source


class Room(Model):
    id: Id
    name: str = Field(min_length=1, max_length=120)
    anchor: Point
    source: Source


class FurnitureHeights(Model):
    bed: Length | None = None
    sofa: Length | None = None
    chair: Length | None = None
    table: Length | None = None
    cabinet: Length | None = None
    counter: Length | None = None
    appliance: Length | None = None
    toilet: Length | None = None
    basin: Length | None = None
    bathtub: Length | None = None
    shower: Length | None = None
    other: Length | None = None


class Heights(Model):
    wall: Length | None = None
    door: Length | None = None
    window_sill: Distance | None = None
    window_head: Length | None = None
    opening: Length | None = None
    slab: Length | None = None
    stair: Length | None = None
    stair_slab: Length | None = None
    furniture: FurnitureHeights = Field(default_factory=FurnitureHeights)


class Roof(Model):
    form: Literal["flat", "shed", "gable", "hip"]
    pitch: Annotated[float, Field(ge=1, le=80)] | None = None
    overhang: Distance = 0.0
    thickness: Length | None = None
    direction: Annotated[float, Field(ge=0, lt=360)] | None = None


class Material(Model):
    id: Id
    name: str = Field(min_length=1, max_length=60)
    color: str = Field(pattern="^#[0-9a-f]{6}$")


class Finishes(Model):
    """The material of all elements of a kind that have none of their own."""

    external_wall: Id | None = None
    internal_wall: Id | None = None
    wall: Id | None = None
    column: Id | None = None
    slab: Id | None = None
    stair: Id | None = None
    furniture: Id | None = None
    roof: Id | None = None


class BuildingModel(Model):
    schema_version: Literal["1.0.0"] = SCHEMA_VERSION
    unit: Unit
    heights: Heights
    walls: list[Wall] = Field(max_length=MAX_ELEMENTS)
    openings: list[Opening] = Field(max_length=MAX_ELEMENTS)
    columns: list[Column] = Field(max_length=MAX_ELEMENTS)
    stairs: list[Stair] = Field(max_length=500)
    furniture: list[Furniture] = Field(default_factory=list, max_length=MAX_FURNITURE)
    rooms: list[Room] = Field(max_length=2000)
    roof: Roof | None = None
    materials: list[Material] = Field(default_factory=list, max_length=100)
    finishes: Finishes = Field(default_factory=Finishes)


# --- Resolution ---

Polygon = list[list[Point]]
Exposure = Literal["external", "internal"]
IssueCode = Literal[
    "thickness_missing",
    "wall_end_loose",
    "walls_overlap",
    "opening_outside_wall",
    "openings_overlap",
    "opening_height",
    "opening_at_joint",
    "room_not_enclosed",
    "door_without_wall",
    "curved_wall",
    "curve_too_tight",
    "stair_incomplete",
    "stair_steps",
    "stair_in_wall",
    "furniture_in_wall",
    "furniture_height",
    "furniture_left_out",
    "roof_incomplete",
    "roof_gable",
    "roof_form",
]


class ModelIssue(Model):
    code: IssueCode
    severity: Literal["info", "warning", "error"]
    message: str
    element_ids: list[str] = Field(default_factory=list)
    location: Point | None = None


class ResolvedWall(Model):
    wall_id: str
    footprint: list[Polygon]
    exposure: Exposure | None


class ResolvedRoom(Model):
    room_id: str | None
    boundary: Polygon
    area: float = Field(gt=0)
    label_point: Point


RoofLineKind = Literal["ridge", "hip", "valley"]


class ResolvedRoofSide(Model):
    start: Point
    end: Point
    wall_ids: list[str]
    gable: bool
    can_be_gable: bool


class ResolvedRoofLine(Model):
    kind: RoofLineKind
    start: Point
    end: Point


class ResolvedRoof(Model):
    outline: Polygon
    sides: list[ResolvedRoofSide]
    lines: list[ResolvedRoofLine]


class MissingHeight(Model):
    height: Literal["wall", "door", "window_sill", "window_head", "opening"]
    element_ids: list[str]


class Resolution(Model):
    walls: list[ResolvedWall]
    rooms: list[ResolvedRoom]
    roofs: list[ResolvedRoof] = Field(default_factory=list)
    issues: list[ModelIssue]
    missing: list[MissingHeight] = Field(default_factory=list)


# --- Detection ---

RoleName = Annotated[str, Field(max_length=300)]


class Roles(Model):
    layers: dict[RoleName, Role] = Field(default_factory=dict)
    blocks: dict[RoleName, Role] = Field(default_factory=dict)


class DetectionOptions(Model):
    unit: Unit
    user_roles: Roles = Roles()
    ai_roles: Roles = Roles()


class RoleAssignment(Model):
    kind: Literal["layer", "block"]
    name: str
    role: Role | None
    origin: Literal["user", "name", "ai", "none"]
    count: int


class RoleQuestion(Model):
    id: str
    kind: Literal["layer", "block"]
    name: str
    count: int
    contents: dict[str, int]
    size_m: tuple[float, float] | None


class DetectionReport(Model):
    roles: list[RoleAssignment]
    wall_layers: list[str]
    guessed_wall_layers: bool
    issues: list[ModelIssue]
    duration_ms: int


class DetectionResult(Model):
    model: BuildingModel
    resolution: Resolution
    report: DetectionReport
    questions: list[RoleQuestion]
