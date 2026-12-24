/**
 * Reads lengths and slopes that a person wrote, in a field or in a sentence. A text that could mean two
 * things is not read at all.
 */
import { MM_PER_UNIT, type Unit } from "./schemas/ir";

const DECIMAL = String.raw`(?:\d+(?:[.,]\d+)?|\.\d+)`;
/** "4 1/2", "4-1/2" or "1/2". Only used for feet and inches. */
const FRACTION = String.raw`(?:(?:\d+[\s-]+)?\d+\/\d+)`;
const FEET = String.raw`(?:'|′|ft|feet|foot)`;
const INCHES = String.raw`(?:"|″|inches|inch|in)`;

const words = (unit: Unit, list: string) => list.normalize().split(" ").map((word) => [word, unit] as const);

const UNIT_WORDS = new Map<string, Unit>([
  ['"', "in"],
  ["″", "in"],
  ["inch", "in"],
  ["inches", "in"],
  ["'", "ft"],
  ["′", "ft"],
  ["foot", "ft"],
  ["feet", "ft"],
  ["yard", "yd"],
  ["yards", "yd"],
  ...(Object.keys(MM_PER_UNIT) as Unit[]).map((unit) => [unit, unit] as const),
  ...(["milli", "centi", "deci", "", "kilo"] as const).flatMap((prefix, index) =>
    ["metre", "metres", "meter", "meters"].map(
      (word) => [prefix + word, (["mm", "cm", "dm", "m", "km"] as const)[index]!] as const,
    ),
  ),
  // The signs are the same in most languages, the words are not.
  ...words("mm", "millimètre millimètres milímetro milímetros मिमी मि.मी. मिलीमीटर"),
  ...words("cm", "zentimeter centimètre centimètres centímetro centímetros सेमी से.मी. सेंटीमीटर"),
  ...words("m", "mètre mètres metro metros मी मी. मीटर"),
  ...words("in", "zoll pouce pouces pulgada pulgadas इंच इन्च"),
  ...words("ft", "fuß fuss pied pieds pie pies फुट फ़ुट फीट फ़ीट"),
]);

/** "1,200" is 1200 for some and 1.2 for others. */
const hasTwoMeanings = (text: string) => /^\s*[1-9]\d{0,2}(,\d{3})+(?!\d)/.test(text);

function numberOf(text: string): number {
  const match = /^(?:(\d+)[\s-]+)?(\d+)\/(\d+)$/.exec(text);
  return match ? Number(match[1] ?? 0) + Number(match[2]) / Number(match[3]) : Number(text);
}

const FEET_AND_INCHES = new RegExp(`^(${DECIMAL})\\s*${FEET}\\s*-?\\s*(${FRACTION}|${DECIMAL})\\s*${INCHES}?$`);
const LENGTH = new RegExp(`^(${FRACTION}|${DECIMAL})\\s*([\\p{L}\\p{M}.]+|["″'′])?$`, "u");

/**
 * Reads a length: "230", "0,23 m", "9 inches", 4 1/2" or 4'-6". Without a unit it is in `unit`. Returns
 * null when it is not a length, or when it could be two, such as "1,200".
 */
export function parseLength(text: string, unit: Unit): number | null {
  if (hasTwoMeanings(text)) return null;
  const input = text.normalize().trim().toLowerCase().replace(",", ".");
  const read = (value: number, from: Unit) =>
    Number.isFinite(value) ? (value * MM_PER_UNIT[from]) / MM_PER_UNIT[unit] : null;
  const feet = FEET_AND_INCHES.exec(input);
  if (feet) return read(numberOf(feet[1]!) * 12 + numberOf(feet[2]!), "in");
  const match = LENGTH.exec(input);
  if (!match) return null;
  const from = match[2] ? UNIT_WORDS.get(match[2]) : unit;
  // Without a sign for feet or inches, "6/12" is a slope and not half of something.
  if (!from || (match[1]!.includes("/") && !(match[2] && ["in", "ft"].includes(from)))) return null;
  return read(numberOf(match[1]!), from);
}

/**
 * Reads the angle of a slope in degrees: "35", "35°", "6:12" (rise to run) or "70%". Returns null when it
 * is none of these.
 */
export function parseSlope(text: string): number | null {
  if (hasTwoMeanings(text)) return null;
  const match = /^(\d+(?:\.\d+)?|\.\d+)\s*(?:(°|%)|[:/]\s*(\d+(?:\.\d+)?))?$/.exec(text.trim().replace(",", "."));
  if (!match) return null;
  const [, first, sign, run] = match;
  if (sign !== "%" && run === undefined) return Number(first);
  return (Math.atan2(Number(first), sign ? 100 : Number(run)) * 180) / Math.PI;
}

// --- In a sentence ---------------------------------------------------------------------------------

const ANY_UNIT = [...UNIT_WORDS.keys()]
  .filter((word) => word !== "in")
  .sort((a, b) => b.length - a.length)
  .map((word) => word.replaceAll(".", "\\."))
  .join("|");
/** "900 in the kitchen" is not about inches, "9 in thick" is. */
const AFTER_INCHES =
  "and|or|by|to|from|on|for|at|with|than|thick|wide|high|tall|long|deep|thicker|wider|higher|taller|longer|" +
  "deeper|thinner|narrower|lower|shorter|more|less|above|below|over|up|down|left|right";
const LONE_INCHES = String.raw`in|\s+in(?=\s*(?:$|[^\p{L}\s]|(?:${AFTER_INCHES})(?!\p{L})))`;

const MEASURE = new RegExp(
  // Not the "12" of "W12", and not the "5" of "2.5".
  String.raw`(?<![\p{L}\d]|\d[.,])(?:` +
    [
      `${DECIMAL}\\s*${FEET}\\s*-?\\s*(?:${FRACTION}|${DECIMAL})\\s*${INCHES}`,
      `${FRACTION}\\s*${INCHES}`,
      `${DECIMAL}\\s*[:/]\\s*${DECIMAL}`,
      `${DECIMAL}\\s*(?:%|°|per\\s?cent|degrees?)`,
      `(?:\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|${DECIMAL})(?:${LONE_INCHES}|\\s*(?:${ANY_UNIT}))`,
      `(?:\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|${DECIMAL})`,
    ].join("|") +
    // Not the "2" of "2nd", and not the "12 m" of "12 m²".
    String.raw`)(?![\p{L}\p{M}\d²³])`,
  "giu",
);

/** All numbers in a sentence, each with its unit. Every one can be given to `parseLength` or `parseSlope`. */
export const measuresIn = (text: string): string[] =>
  Array.from(text.normalize().replace(/(\d)\s*[x×]\s*(?=[\d.])/g, "$1 × ").matchAll(MEASURE), ([found]) =>
    found
      .replace(/\s*per\s?cent$/i, "%")
      .replace(/\s*degrees?$/i, "°")
      .replace(/\s+/g, " "),
  );
