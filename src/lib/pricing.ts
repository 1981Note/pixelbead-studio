export const BEAD_MM = 2.6;
export const MIN_SIZE = 10;
export const MAX_SIZE = 60;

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
} {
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
  const exact = PRESETS.some((p) => p.size === width && p.size === height);
  return { preset: best, exact };
}

export function clampSize(n: number): number {
  return Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.round(n)));
}
