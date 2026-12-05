import { MARD_BY_CODE, MARD_COLORS, type MardColor } from "../data/mardColors";

export type RGB = { r: number; g: number; b: number };
export type Lab = { L: number; a: number; b: number };

export type PreparedColor = MardColor & {
  rgb: RGB;
  lab: Lab;
};

const XYZ_N = { x: 0.95047, y: 1, z: 1.08883 };

function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function fLab(t: number): number {
  return t > 216 / 24389 ? Math.cbrt(t) : (841 / 108) * t + 4 / 29;
}

export function hexToRgb(hex: string): RGB {
  const h = hex.replace("#", "");
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const to = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

export function rgbToLab(rgb: RGB): Lab {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);
  const x = r * 0.4124564 + g * 0.3575761 + b * 0.1804375;
  const y = r * 0.2126729 + g * 0.7151522 + b * 0.072175;
  const z = r * 0.0193339 + g * 0.119192 + b * 0.9503041;
  const fx = fLab(x / XYZ_N.x);
  const fy = fLab(y / XYZ_N.y);
  const fz = fLab(z / XYZ_N.z);
  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

export function labDistance(a: Lab, b: Lab): number {
  const dL = a.L - b.L;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return dL * dL + da * da + db * db;
}

export function relativeLuminance(rgb: RGB): number {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastText(hex: string): "#111111" | "#ffffff" {
  return relativeLuminance(hexToRgb(hex)) > 0.42 ? "#111111" : "#ffffff";
}

export const PREPARED_MARD: readonly PreparedColor[] = MARD_COLORS.map((c) => {
  const rgb = hexToRgb(c.hex);
  return { ...c, rgb, lab: rgbToLab(rgb) };
});

const PREPARED_BY_CODE = new Map(PREPARED_MARD.map((c) => [c.code, c]));

export function nearestMard(rgb: RGB): PreparedColor {
  const lab = rgbToLab(rgb);
  let best = PREPARED_MARD[0];
  let bestD = Infinity;
  for (const color of PREPARED_MARD) {
    const d = labDistance(lab, color.lab);
    if (d < bestD) {
      bestD = d;
      best = color;
    }
  }
  return best;
}

export function getPrepared(code: string): PreparedColor | undefined {
  return PREPARED_BY_CODE.get(code);
}

export function getMard(code: string): MardColor | undefined {
  return MARD_BY_CODE.get(code);
}

export function rgbDistanceSq(a: RGB, b: RGB): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return dr * dr + dg * dg + db * db;
}
