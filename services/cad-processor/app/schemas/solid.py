"""Pydantic mirror of packages/shared/src/schemas/solid.ts, which is the source of truth."""

from typing import Annotated, Literal

from pydantic import Field

from app.schemas.ir import Model

SCHEMA_VERSION = "1.0.0"

SolidKind = Literal["external_wall", "internal_wall", "wall", "column", "slab"]


class SolidGroup(Model):
    kind: SolidKind
    count: int
    volume: float


class SolidSummary(Model):
    schema_version: Literal["1.0.0"] = SCHEMA_VERSION
    groups: list[SolidGroup]
    openings: int
    triangles: int
    size: tuple[float, float, float]
    offset: tuple[float, float]
    notes: list[Annotated[str, Field(max_length=300)]] = Field(max_length=10)
    duration_ms: int
