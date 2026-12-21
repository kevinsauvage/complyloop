/**
 * Painted on a 1×1 canvas and read back, so Chromium does every CSS Color 4 conversion.
 * Self-contained: `parseCssColor.toString()` runs in the page.
 */

export interface ParsedCssColor {
  rgb: [number, number, number];
  alpha: number;
}

export function parseCssColor(value: string): ParsedCssColor | null {
  const text = value.trim();
  if (text === "") return null;
  // `currentcolor` has no element on the canvas and would resolve to black.
  if (text.toLowerCase() === "currentcolor") return null;

  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;

  // Rejected `fillStyle` values are ignored silently: paint over two sentinels and compare.
  context.fillStyle = "#000000";
  context.fillStyle = text;
  const overBlack = context.fillStyle;
  context.fillStyle = "#ffffff";
  context.fillStyle = text;
  if (context.fillStyle !== overBlack) return null;

  context.clearRect(0, 0, 1, 1);
  context.fillRect(0, 0, 1, 1);
  const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
  return {
    rgb: [red ?? 0, green ?? 0, blue ?? 0],
    alpha: (alpha ?? 0) / 255,
  };
}
