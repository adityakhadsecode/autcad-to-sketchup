"""Layer table and colour resolution."""

from collections import Counter

from ezdxf import colors
from ezdxf.document import Drawing

from app.detection.layer_names import classify_layer_name
from app.schemas import ir

DEFAULT_COLOR = "#ffffff"  # ACI 7, drawn white on a dark background


def rgb_hex(rgb: tuple[int, int, int]) -> str:
    return "#{:02x}{:02x}{:02x}".format(*rgb)


def aci_hex(index: int) -> str:
    return rgb_hex(colors.aci2rgb(index)) if 1 <= index <= 255 else DEFAULT_COLOR


class LayerTable:
    """Looks layers up case-insensitively, as CAD programs do, and reports the declared spelling."""

    def __init__(self, doc: Drawing) -> None:
        self._layers = {layer.dxf.name.lower(): layer for layer in doc.layers}
        self._undeclared: dict[str, str] = {}

    def canonical(self, name: str) -> str:
        key = name.lower()
        if key in self._layers:
            return self._layers[key].dxf.name
        return self._undeclared.setdefault(key, name)

    def is_visible(self, name: str) -> bool:
        layer = self._layers.get(name.lower())
        return layer is None or (layer.is_on() and not layer.is_frozen())

    def to_ir(self, counts: Counter[str]) -> list[ir.Layer]:
        result = []
        for layer in self._layers.values():
            name = layer.dxf.name
            hint, evidence = classify_layer_name(name)
            rgb = layer.rgb
            result.append(
                ir.Layer(
                    name=name,
                    color=rgb_hex(rgb) if rgb else aci_hex(abs(layer.color)),
                    linetype=layer.dxf.get("linetype", "Continuous"),
                    visible=self.is_visible(name),
                    locked=layer.is_locked(),
                    plot=bool(layer.dxf.get("plot", 1)),
                    entity_count=counts[name],
                    category_hint=hint,
                    category_evidence=evidence,
                )
            )
        for name in self._undeclared.values():
            hint, evidence = classify_layer_name(name)
            result.append(
                ir.Layer(
                    name=name,
                    color=DEFAULT_COLOR,
                    linetype="Continuous",
                    visible=True,
                    locked=False,
                    plot=True,
                    entity_count=counts[name],
                    category_hint=hint,
                    category_evidence=evidence,
                )
            )
        return sorted(result, key=lambda layer: layer.name.casefold())
