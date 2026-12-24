"""DXF file in, validated drawing IR out."""

from collections import Counter
from dataclasses import dataclass
from pathlib import Path

from app.errors import ProcessingError
from app.geometry import curves, diagnostics
from app.geometry.diagnostics import plural
from app.geometry.entities import entity_extents
from app.parsers.extract import FLATTENING_RATIO, Extraction, Extractor
from app.parsers.layers import LayerTable
from app.parsers.reader import LoadedDrawing, load
from app.parsers.units import detect_units, door_swing_radii
from app.schemas import ir


@dataclass(frozen=True)
class ParseOptions:
    max_entities: int = 250_000
    gap_tolerance_mm: float = 5.0


def parse_drawing(path: Path, options: ParseOptions | None = None) -> ir.DrawingIR:
    options = options or ParseOptions()
    loaded = load(path)
    doc = loaded.doc
    table = LayerTable(doc)
    extraction = Extractor(doc, table, options.max_entities).run()
    entities = extraction.entities
    if not entities:
        if loaded.recovered:
            raise ProcessingError(
                "invalid_dxf",
                "The file is damaged and no geometry could be recovered from it. "
                "Open it in your CAD program, run AUDIT, and save it as DXF again.",
            )
        raise ProcessingError("empty_drawing", _empty_message(doc, extraction))

    extents = None
    for entity in entities:
        if entity.parent is None:
            extents = curves.merge(extents, entity_extents(entity))

    units = detect_units(
        insunits=doc.header.get("$INSUNITS", 0),
        measurement=doc.header.get("$MEASUREMENT"),
        extents=extents,
        door_radii=door_swing_radii(entities),
        linear_format=doc.header.get("$LUNITS"),
    )
    tol = diagnostics.tolerances(extents, units, options.gap_tolerance_mm, FLATTENING_RATIO)
    # Duplicates first: the other checks leave them out.
    geometry_issues = [
        *diagnostics.flag_duplicates(entities, extents, tol.coincidence),
        *diagnostics.find_overlaps(entities, extents, tol),
        *diagnostics.find_gaps(entities, extents, tol),
        *diagnostics.find_open_outlines(entities, tol),
        *diagnostics.find_self_intersections(entities),
    ]
    layers = table.to_ir(Counter(entity.layer for entity in entities))
    severity_order = {"error": 0, "warning": 1, "info": 2}
    issues = sorted(
        [*_file_issues(loaded, units, layers, extraction), *geometry_issues],
        key=lambda issue: severity_order[issue.severity],
    )

    return ir.DrawingIR(
        source=ir.Source(
            dxf_version=doc.dxfversion,
            release=doc.acad_release,
            encoding=doc.encoding,
            recovered=loaded.recovered,
        ),
        units=units,
        extents=extents,
        tolerances=tol,
        layers=layers,
        entities=entities,
        issues=issues,
        stats=ir.Stats(
            entities=dict(Counter(entity.type for entity in entities)),
            source_entities=dict(extraction.source_counts),
            skipped=dict(extraction.skipped),
        ),
    )


def summarize(drawing: ir.DrawingIR, duration_ms: int) -> ir.DrawingSummary:
    severities = Counter(issue.severity for issue in drawing.issues)
    return ir.DrawingSummary(
        schema_version=drawing.schema_version,
        release=drawing.source.release,
        units=drawing.units,
        extents=drawing.extents,
        entity_count=len(drawing.entities),
        layer_count=len(drawing.layers),
        issue_counts=ir.IssueCounts(
            info=severities["info"], warning=severities["warning"], error=severities["error"]
        ),
        duration_ms=duration_ms,
    )


def _empty_message(doc, extraction: Extraction) -> str:
    if extraction.proprietary:
        return (
            "The drawing only contains AutoCAD Architecture or other proprietary objects. "
            "In AutoCAD, run EXPORTTOAUTOCAD and upload the file it creates."
        )
    if extraction.external_references:
        return (
            "The drawing only contains external references. "
            "Bind them (XREF, Bind) and save the DXF again."
        )
    if any(len(layout) for layout in doc.layouts if layout.name != "Model"):
        return (
            "Model space is empty. The drawing is on a layout sheet: "
            "copy it to model space and save the DXF again."
        )
    return "The drawing contains no geometry."


def _file_issues(
    loaded: LoadedDrawing, units: ir.Units, layers: list[ir.Layer], extraction: Extraction
) -> list[ir.Issue]:
    issues: list[ir.Issue] = []

    def add(code: ir.IssueCode, severity: str, count: int, message: str, **where) -> None:
        issues.append(ir.Issue(code=code, severity=severity, count=count, message=message, **where))

    if extraction.proprietary:
        count = extraction.proprietary.total()
        add(
            "proprietary_objects",
            "error",
            count,
            f"{plural(count, 'AutoCAD Architecture or other proprietary object')} could not be "
            "read, so walls or doors may be missing. In AutoCAD, run EXPORTTOAUTOCAD and upload "
            "the file it creates.",
        )
    if extraction.external_references:
        names = sorted(set(extraction.external_references))
        add(
            "external_references",
            "warning",
            len(names),
            f"{plural(len(names), 'external reference')} not included: {', '.join(names[:5])}. "
            "Bind them in your CAD program to include their content.",
        )
    if units.needs_confirmation:
        add("units_unconfirmed", "warning", 1, f"Confirm the drawing unit. {units.reason}")
    if loaded.recovered or loaded.repairs:
        add(
            "file_repaired",
            "info",
            max(1, loaded.repairs),
            "The file broke some DXF rules and was repaired while reading. "
            "Check that nothing is missing.",
        )
    if extraction.invalid:
        count = len(extraction.invalid)
        add(
            "invalid_geometry",
            "info",
            count,
            f"{plural(count, 'object')} left out because of an empty or impossible shape, "
            "such as a line of zero length.",
            locations=[point for _, point in extraction.invalid if point][
                : diagnostics.MAX_REPORTED
            ],
        )
    if extraction.elevated:
        count = len(extraction.elevated)
        add(
            "nonzero_elevation",
            "info",
            count,
            f"{plural(count, 'object')} drawn above or below zero height. The plan view is used.",
            entity_ids=extraction.elevated[: diagnostics.MAX_REPORTED],
        )
    unsupported = {
        kind: count
        for kind, count in extraction.skipped.items()
        if not kind.startswith(("(", "INSERT (external")) and kind not in extraction.proprietary
    }
    if unsupported:
        kinds = ", ".join(f"{kind} ({count:,})" for kind, count in sorted(unsupported.items()))
        add(
            "unsupported_entities",
            "warning",
            sum(unsupported.values()),
            f"Some object types are not supported and were left out: {kinds}.",
        )
    hidden = [layer for layer in layers if not layer.visible and layer.entity_count]
    if hidden:
        add(
            "hidden_layers",
            "info",
            len(hidden),
            f"{plural(len(hidden), 'layer')} switched off or frozen in the file "
            f"({plural(sum(layer.entity_count for layer in hidden), 'object')}). "
            "You can turn them on in the layer list.",
        )
    return issues
