import { MARD_COLORS, type MardColor } from "../data/mardColors";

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

// CIEDE2000: much closer to how eyes actually see a colour gap
// than plain Lab distance, especially for pinks, reds and skin tones.
// Returns a Delta E value (0 = identical, ~2 = just noticeable).
export function ciede2000(a: Lab, b: Lab): number {
  const L1 = a.L;
  const a1 = a.a;
  const b1 = a.b;
  const L2 = b.L;
  const a2 = b.a;
  const b2 = b.b;
  const kL = 1;
  const kC = 1;
  const kH = 1;
  const C1 = Math.sqrt(a1 * a1 + b1 * b1);
  const C2 = Math.sqrt(a2 * a2 + b2 * b2);
  const Cbar = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Math.pow(Cbar, 7) / (Math.pow(Cbar, 7) + Math.pow(25, 7))));
  const a1p = a1 * (1 + G);
  const a2p = a2 * (1 + G);
  const C1p = Math.sqrt(a1p * a1p + b1 * b1);
  const C2p = Math.sqrt(a2p * a2p + b2 * b2);
  const h1p = C1p === 0 ? 0 : (Math.atan2(b1, a1p) * 180) / Math.PI + (Math.atan2(b1, a1p) < 0 ? 360 : 0);
  const h2p = C2p === 0 ? 0 : (Math.atan2(b2, a2p) * 180) / Math.PI + (Math.atan2(b2, a2p) < 0 ? 360 : 0);
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp * Math.PI) / 360);
  const Lbarp = (L1 + L2) / 2;
  const Cbarp = (C1p + C2p) / 2;
  let hbarp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hbarp = (h1p + h2p) / 2;
    else if (h1p + h2p < 360) hbarp = (h1p + h2p + 360) / 2;
    else hbarp = (h1p + h2p - 360) / 2;
  }
  const T =
    1 -
    0.17 * Math.cos(((hbarp - 30) * Math.PI) / 180) +
    0.24 * Math.cos((2 * hbarp * Math.PI) / 180) +
    0.32 * Math.cos(((3 * hbarp + 6) * Math.PI) / 180) -
    0.20 * Math.cos(((4 * hbarp - 63) * Math.PI) / 180);
  const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
  const Rc = 2 * Math.sqrt(Math.pow(Cbarp, 7) / (Math.pow(Cbarp, 7) + Math.pow(25, 7)));
  const Sl = 1 + (0.015 * Math.pow(Lbarp - 50, 2)) / Math.sqrt(20 + Math.pow(Lbarp - 50, 2));
  const Sc = 1 + 0.045 * Cbarp;
  const Sh = 1 + 0.015 * Cbarp * T;
  const Rt = -Math.sin((2 * dTheta * Math.PI) / 180) * Rc;
  const dL = dLp / (kL * Sl);
  const dC = dCp / (kC * Sc);
  const dH = dHp / (kH * Sh);
  return Math.sqrt(dL * dL + dC * dC + dH * dH + Rt * dC * dH);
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

// Memoised by exact RGB: a 104×104 pattern asks for 10,816
// matches, but flat areas repeat the same colours thousands of
// times, so caching turns most of those into map lookups instead
// of 221 CIEDE2000 comparisons each.
const nearestCache = new Map<number, PreparedColor>();

export function nearestMard(rgb: RGB): PreparedColor {
  const key = (rgb.r << 16) | (rgb.g << 8) | rgb.b;
  const cached = nearestCache.get(key);
  if (cached) return cached;
  const lab = rgbToLab(rgb);
  let best = PREPARED_MARD[0];
  let bestD = Infinity;
  for (const color of PREPARED_MARD) {
    // H1 is the transparent bead in the shop's stock. Auto-generated
    // patterns must never contain it — a near-white cell mapped to
    // H1 would bead up clear instead of white. Whites map to H2.
    // H1 stays in the manual swatch picker for customers who want
    // to paint with transparent on purpose.
    if (color.code === "H1") continue;
    // CIEDE2000 instead of plain Lab distance: pinks, reds and
    // skin tones match much closer to what the eye actually sees.
    const d = ciede2000(lab, color.lab);
    if (d < bestD) {
      bestD = d;
      best = color;
    }
  }
  if (nearestCache.size > 8192) nearestCache.clear();
  nearestCache.set(key, best);
  return best;
}

export function getPrepared(code: string): PreparedColor | undefined {
  return PREPARED_BY_CODE.get(code);
}

