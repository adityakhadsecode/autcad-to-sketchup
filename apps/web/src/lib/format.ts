import { MM_PER_UNIT, type Unit } from "@planform/shared";

export { parseLength, parseSlope } from "@planform/shared";

export const UNIT_NAMES: Record<Unit, string> = {
  mm: "millimetres",
  cm: "centimetres",
  dm: "decimetres",
  m: "metres",
  km: "kilometres",
  in: "inches",
  ft: "feet",
  yd: "yards",
};

/** Decimals that show about a tenth of a millimetre, so rounding never hides a real difference. */
const DECIMALS: Record<Unit, number> = { mm: 1, cm: 2, dm: 3, m: 4, km: 7, in: 3, ft: 4, yd: 4 };

export const formatNumber = (value: number, maximumFractionDigits = 0) =>
  // Adding zero turns -0 into 0.
  ((Number(value.toFixed(maximumFractionDigits)) || 0) + 0).toLocaleString("en-US", {
    maximumFractionDigits,
  });

const decimalsFor = (unit: Unit | null) => (unit ? DECIMALS[unit] : 4);

/** A coordinate in drawing units with a fixed number of decimals, so the readout does not jump. */
export const formatCoordinate = (value: number, unit: Unit | null) =>
  // Adding zero turns -0 into 0.
  (Number(value.toFixed(decimalsFor(unit))) + 0).toLocaleString("en-US", {
    minimumFractionDigits: decimalsFor(unit),
    maximumFractionDigits: decimalsFor(unit),
  });

/** A length in drawing units, followed by metres when the unit is known and is not metres. */
export function formatLength(value: number, unit: Unit | null): string {
  const text = `${formatNumber(value, decimalsFor(unit))} ${unit ?? "units"}`;
  if (!unit || unit === "m") return text;
  return `${text} (${formatNumber((value * MM_PER_UNIT[unit]) / 1000, 3)} m)`;
}

/** A length as it stands in an input field: no separators, no unit. */
export const lengthInput = (value: number, unit: Unit) => String(Number(value.toFixed(DECIMALS[unit])));

/** An area in square metres, or in square drawing units when the unit is unknown. */
export function formatArea(value: number, unit: Unit | null, decimals = 3): string {
  if (!unit) return `${formatNumber(value, 2)} units²`;
  return `${formatNumber(value * (MM_PER_UNIT[unit] / 1000) ** 2, decimals)} m²`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${formatNumber(bytes / 1024)} KB`;
  return `${formatNumber(bytes / 1024 ** 2, 1)} MB`;
}

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export const formatDate = (iso: string) => dateFormat.format(new Date(iso));

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${formatNumber(count)} ${count === 1 ? one : many}`;
