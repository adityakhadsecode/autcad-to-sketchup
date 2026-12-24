import { MM_PER_UNIT, type Unit } from "@planform/shared";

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

const UNIT_SIGNS: Record<string, Unit> = { '"': "in", "″": "in", "'": "ft", "′": "ft" };

/**
 * Reads a length typed by a person: "230", "0,23 m", "9 in" or 4'-6". Without a unit it is in `unit`.
 * Returns null when it is not a length, or when it could be two: "1,200" is 1200 for some and 1.2 for others.
 */
export function parseLength(text: string, unit: Unit): number | null {
  if (/^\s*[1-9]\d{0,2}(,\d{3})+(?!\d)/.test(text)) return null;
  const input = text.trim().toLowerCase().replace(",", ".");
  const feet = /^(\d+(?:\.\d+)?)\s*(?:'|′|ft)\s*-?\s*(\d+(?:\.\d+)?)\s*(?:"|″|in)?$/.exec(input);
  if (feet) {
    return ((Number(feet[1]) * 12 + Number(feet[2])) * MM_PER_UNIT.in) / MM_PER_UNIT[unit];
  }
  const match = /^(\d+(?:\.\d+)?|\.\d+)\s*([a-z]+|["″'′])?$/.exec(input);
  if (!match) return null;
  const given = match[2] ?? unit;
  const from = UNIT_SIGNS[given] ?? (given in MM_PER_UNIT ? (given as Unit) : null);
  return from && (Number(match[1]) * MM_PER_UNIT[from]) / MM_PER_UNIT[unit];
}

/**
 * Reads the angle of a slope typed by a person, in degrees: "35", "35°", "6:12" (rise to run) or "70%".
 * Returns null when it is none of these.
 */
export function parseSlope(text: string): number | null {
  const match = /^(\d+(?:\.\d+)?|\.\d+)\s*(?:(°|%)|[:/]\s*(\d+(?:\.\d+)?))?$/.exec(text.trim().replace(",", "."));
  if (!match) return null;
  const [, first, sign, run] = match;
  if (sign !== "%" && run === undefined) return Number(first);
  return (Math.atan2(Number(first), sign ? 100 : Number(run)) * 180) / Math.PI;
}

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
