export const BEAD_MM = 2.6;
export const MIN_SIZE = 10;
// Max beads per side: 104×104 = 10,816 beads, 27.0 cm × 27.0 cm.
// Bigger than that gets very slow to make in store, and the
// pattern gets hard to follow.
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

// Pricing is by frame, not by area: a pattern is charged at the
// smallest kit frame it fits inside, judged by its longest side.
//   fits 15×15 → $9.99    fits 25×25 → $14.99
//   fits 35×35 → $19.99   fits 45×45 → $35.99
// A pattern with one side over 45 fits no frame (53×10, 30×60):
// the old area formula priced 53×10 at $9.42, below the cheapest
// kit, so those show no number — actual price confirmed in store.
// Only when BOTH sides are over 45 does the area formula apply,
// at the 45×45 rate: $35.99 × (width × height) / 2025
// e.g. 50×50 → $44.43, 60×60 → $63.98, 104×104 → $192.23.
export function nearestPreset(width: number, height: number): {
  preset: SizePreset;
  exact: boolean;
  // The price the customer pays. Meaningless when inStore is true.
  price: number;
  // True when the pattern fits no frame and staff price it in store.
  inStore: boolean;
  // True when both sides are over 45 and price is by area.
  calculated: boolean;
} {
  if (width > 45 && height > 45) {
    const price = Math.round((35.99 * width * height) / (45 * 45) * 100) / 100;
    return { preset: PRESETS[PRESETS.length - 1], exact: false, price, inStore: false, calculated: true };
  }
  const side = Math.max(width, height);
  const preset = PRESETS.find((p) => side <= p.size);
  if (!preset) {
    return { preset: PRESETS[PRESETS.length - 1], exact: false, price: 0, inStore: true, calculated: false };
  }
  const exact = width === preset.size && height === preset.size;
  return { preset, exact, price: preset.price, inStore: false, calculated: false };
}

export function clampSize(n: number): number {
  if (!Number.isFinite(n)) return MIN_SIZE;
  return Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.round(n)));
}
