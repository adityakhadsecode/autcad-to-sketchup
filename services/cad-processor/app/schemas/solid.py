"""Pydantic mirror of packages/shared/src/schemas/solid.ts, which is the source of truth."""

from typing import Annotated, Literal

from pydantic import Field

from app.schemas.ir import Model
from app.schemas.model import OpeningKind

SCHEMA_VERSION = "1.1.0"

ExportFormat = Literal["glb", "dae", "obj"]
SolidKind = Literal[
    "external_wall", "internal_wall", "wall", "column", "slab", "stair", "furniture", "roof"
]


class CutOpening(Model):
    id: str
    kind: OpeningKind
    corners: list[tuple[float, float]] = Field(min_length=4, max_length=1000)
    bottom: float
    top: float


class SolidExtras(Model):
    kind: SolidKind
    id: str | None = None
    part_of: str | None = None
    openings: list[CutOpening] | None = None


class SolidGroup(Model):
    kind: SolidKind
    count: int
    volume: float


class ExportFile(Model):
    format: ExportFormat
    size: int


class SolidSummary(Model):
    schema_version: Literal["1.1.0"] = SCHEMA_VERSION
    groups: list[SolidGroup]
    openings: int
    triangles: int
    size: tuple[float, float, float]
    offset: tuple[float, float]
    notes: list[Annotated[str, Field(max_length=300)]] = Field(max_length=10)
    files: list[ExportFile] = Field(min_length=1)
    duration_ms: int
