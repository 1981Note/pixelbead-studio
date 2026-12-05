export const BEAD_MM = 2.6;
export const MIN_SIZE = 10;
// Max beads per side: 104×104 = 10,816 beads, 27.0 cm × 27.0 cm.
// Price for anything over 45×45 is by area ($35.99 / 2025 per bead),
// so 80×80 = $113.75, 104×104 = $192.23. Bigger than that gets
// very slow to make in store, and the pattern gets hard to follow.
export const MAX_SIZE = 104;

export type SizePreset = {
  size: number;
  price: number;
  label: string;
};

export const PRESETS: SizePreset[] = [
  { size: 15, price: 9.99, label: "15×15" },
  { size: 25, price: 14.99, label: "25×25" },
  { size: 35, price: 19.99, label: "35×35" },
  { size: 45, price: 35.99, label: "45×45" },
];

export function formatMoney(n: number): string {
  return `$${n.toFixed(2)}`;
}

export function beadsToCm(count: number): number {
  return (count * BEAD_MM) / 10;
}

export function formatCm(n: number): string {
  return `${n.toFixed(1)} cm`;
}

export function nearestPreset(width: number, height: number): {
  preset: SizePreset;
  exact: boolean;
  // The price the customer actually pays.
  price: number;
  // True when the price was worked out by area, not from a preset.
  calculated: boolean;
} {
  const exact = PRESETS.some((p) => p.size === width && p.size === height);
  if (exact) {
    const preset = PRESETS.find((p) => p.size === width)!;
    return { preset, exact: true, price: preset.price, calculated: false };
  }
  // Bigger than 45×45: price by area, at the 45×45 rate.
  // $35.99 / (45 × 45) × (width × height)
  // e.g. 60×60 → $35.99 × 3600 / 2025 = $63.98
  //      50×50 → $35.99 × 2500 / 2025 = $44.43
  if (width > 45 || height > 45) {
    const preset = PRESETS.find((p) => p.size === 45)!;
    const price = Math.round((35.99 * width * height) / (45 * 45) * 100) / 100;
    return { preset, exact: false, price, calculated: true };
  }
  const side = Math.max(width, height);
  let best = PRESETS[0];
  let bestD = Infinity;
  for (const p of PRESETS) {
    const d = Math.abs(p.size - side);
    if (d < bestD || (d === bestD && p.size > best.size)) {
      bestD = d;
      best = p;
    }
  }
  return { preset: best, exact: false, price: best.price, calculated: false };
}

export function clampSize(n: number): number {
  return Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.round(n)));
}
