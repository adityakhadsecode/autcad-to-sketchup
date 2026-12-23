/** Keeps CAD colours readable on the dark canvas. Dark blue or black lines are common in real files. */

export const CANVAS_COLOR = "#131619";
const MIN_CONTRAST = 3;

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

function luminance(rgb: readonly number[]): number {
  const [r = 0, g = 0, b = 0] = rgb.map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const canvasLuminance = luminance(channels(CANVAS_COLOR));

export const contrast = (hex: string) => (luminance(channels(hex)) + 0.05) / (canvasLuminance + 0.05);

const cache = new Map<string, string>();

/** The colour itself, or mixed with just enough white to be visible. */
export function readableColor(hex: string): string {
  let result = cache.get(hex);
  if (!result) {
    const original = channels(hex);
    result = hex;
    for (let mix = 0.1; contrast(result) < MIN_CONTRAST && mix <= 1; mix += 0.1) {
      result = `#${original
        .map((value) => Math.round(value + (255 - value) * mix).toString(16).padStart(2, "0"))
        .join("")}`;
    }
    cache.set(hex, result);
  }
  return result;
}
