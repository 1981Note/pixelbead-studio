import {
  ciede2000,
  labDistance,
  nearestMard,
  PREPARED_MARD,
  rgbToLab,
  type PreparedColor,
  type RGB,
} from "./color";

export type Cell = string | null;
export type Grid = Cell[][];

export type ProcessOptions = {
  width: number;
  height: number;
  denoise: boolean;
  simplify: number;
  maxColors: number;
};

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function medianFilter(src: ImageData): ImageData {
  const { width: w, height: h, data } = src;
  const out = new ImageData(w, h);
  const dst = out.data;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const xm = Math.max(0, x - 1);
      const xp = Math.min(w - 1, x + 1);
      const ym = Math.max(0, y - 1);
      const yp = Math.min(h - 1, y + 1);
      for (let c = 0; c < 3; c++) {
        const vals: number[] = [];
        for (let yy = ym; yy <= yp; yy++) {
          for (let xx = xm; xx <= xp; xx++) {
            vals.push(data[(yy * w + xx) * 4 + c]);
          }
        }
        vals.sort((a, b) => a - b);
        dst[i + c] = vals[4];
      }
      dst[i + 3] = data[i + 3];
    }
  }
  return out;
}

function boxBlur(src: ImageData): ImageData {
  const { width: w, height: h, data } = src;
  const tmp = new Float32Array(w * h * 4);
  const out = new ImageData(w, h);
  const dst = out.data;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(w - 1, x + 1);
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        n = 0;
      for (let xx = xm; xx <= xp; xx++) {
        const i = (y * w + xx) * 4;
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        a += data[i + 3];
        n++;
      }
      const o = (y * w + x) * 4;
      tmp[o] = r / n;
      tmp[o + 1] = g / n;
      tmp[o + 2] = b / n;
      tmp[o + 3] = a / n;
    }
  }

  for (let y = 0; y < h; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      let r = 0,
        g = 0,
        b = 0,
        a = 0,
        n = 0;
      for (let yy = ym; yy <= yp; yy++) {
        const i = (yy * w + x) * 4;
        r += tmp[i];
        g += tmp[i + 1];
        b += tmp[i + 2];
        a += tmp[i + 3];
        n++;
      }
      const o = (y * w + x) * 4;
      dst[o] = r / n;
      dst[o + 1] = g / n;
      dst[o + 2] = b / n;
      dst[o + 3] = a / n;
    }
  }
  return out;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): RGB {
  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  if (s === 0) {
    const v = Math.round(l * 255);
    return { r: v, g: v, b: v };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    g: Math.round(hue2rgb(p, q, h) * 255),
    b: Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  };
}

function stylize(src: ImageData, simplify: number): ImageData {
  const t = clamp(simplify, 0, 100) / 100;
  const satBoost = 1 + 0.55 * t;
  const contrast = 1 + 0.45 * t;
  // Gentler posterize than before: at low simplify (the new default
  // ~20) we keep ~29 levels instead of ~15, so close shades like
  // pale pink / beige / skin don't collapse into one colour.
  const levels = Math.round(32 - t * 16);
  const step = 255 / Math.max(2, levels);
  const { data, width, height } = src;
  const out = new ImageData(width, height);
  const dst = out.data;

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];
    const a = data[i + 3];

    r = clamp((r - 128) * contrast + 128, 0, 255);
    g = clamp((g - 128) * contrast + 128, 0, 255);
    b = clamp((b - 128) * contrast + 128, 0, 255);

    const [h, s, l] = rgbToHsl(r, g, b);
    const rgb = hslToRgb(h, clamp(s * satBoost, 0, 1), l);
    r = rgb.r;
    g = rgb.g;
    b = rgb.b;

    const poster = (v: number) => clamp(Math.round(v / step) * step, 0, 255);
    dst[i] = poster(r);
    dst[i + 1] = poster(g);
    dst[i + 2] = poster(b);
    dst[i + 3] = a;
  }
  return out;
}

// Unsharp mask: the "myopia" fix. Take the blurred version, subtract
// it from the original, and add the difference back — edges get
// crisper without changing flat areas much. Amount 0.6 is a middle
// ground: visible, but not crunchy / halo-y.
function sharpen(src: ImageData, amount = 0.6): ImageData {
  const blurred = boxBlur(src);
  const out = new ImageData(src.width, src.height);
  const s = src.data;
  const b = blurred.data;
  const d = out.data;
  for (let i = 0; i < s.length; i += 4) {
    d[i] = clamp(s[i] + amount * (s[i] - b[i]), 0, 255);
    d[i + 1] = clamp(s[i + 1] + amount * (s[i + 1] - b[i + 1]), 0, 255);
    d[i + 2] = clamp(s[i + 2] + amount * (s[i + 2] - b[i + 2]), 0, 255);
    d[i + 3] = s[i + 3];
  }
  return out;
}

function drawImageCover(
  img: HTMLImageElement,
  tw: number,
  th: number,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = tw;
  canvas.height = th;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas unsupported");
  const scale = Math.max(tw / img.width, th / img.height);
  const dw = img.width * scale;
  const dh = img.height * scale;
  const dx = (tw - dw) / 2;
  const dy = (th - dh) / 2;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, dx, dy, dw, dh);
  return canvas;
}

function averageCells(
  image: ImageData,
  cols: number,
  rows: number,
): { rgb: RGB; alpha: number }[][] {
  const { width, height, data } = image;
  const cells: { rgb: RGB; alpha: number }[][] = [];
  for (let y = 0; y < rows; y++) {
    const row: { rgb: RGB; alpha: number }[] = [];
    const y0 = Math.floor((y * height) / rows);
    const y1 = Math.floor(((y + 1) * height) / rows);
    for (let x = 0; x < cols; x++) {
      const x0 = Math.floor((x * width) / cols);
      const x1 = Math.floor(((x + 1) * width) / cols);
      // Dominant colour, not a plain average: group the cell's pixels
      // into coarse buckets (16 steps per channel), take the biggest
      // bucket, and average only those pixels. A small red dot, an
      // eye, or a blush patch keeps its own colour instead of being
      // averaged into a muddy pink-grey that no bead actually is.
      // One bead can only be one colour anyway, so the dominant
      // colour is the honest choice for that bead.
      const buckets = new Map<string, { r: number; g: number; b: number; a: number; n: number }>();
      let totalA = 0;
      for (let yy = y0; yy < Math.max(y1, y0 + 1); yy++) {
        for (let xx = x0; xx < Math.max(x1, x0 + 1); xx++) {
          const i = (yy * width + xx) * 4;
          const alpha = data[i + 3];
          const w = alpha / 255;
          totalA += alpha;
          const key = `${data[i] >> 4},${data[i + 1] >> 4},${data[i + 2] >> 4}`;
          const bkt = buckets.get(key) ?? { r: 0, g: 0, b: 0, a: 0, n: 0 };
          bkt.r += data[i] * w;
          bkt.g += data[i + 1] * w;
          bkt.b += data[i + 2] * w;
          bkt.a += alpha;
          bkt.n += w;
          buckets.set(key, bkt);
        }
      }
      let best = null as { r: number; g: number; b: number; a: number; n: number } | null;
      for (const bkt of buckets.values()) {
        if (!best || bkt.n > best.n) best = bkt;
      }
      const count = Math.max(1, (Math.max(y1, y0 + 1) - y0) * (Math.max(x1, x0 + 1) - x0));
      row.push({
        rgb:
          best && best.n > 0.15
            ? { r: best.r / best.n, g: best.g / best.n, b: best.b / best.n }
            : { r: 255, g: 255, b: 255 },
        alpha: totalA / count / 255,
      });
    }
    cells.push(row);
  }
  return cells;
}

function reducePalette(grid: Grid, maxColors: number): Grid {
  const usage = new Map<string, number>();
  for (const row of grid) {
    for (const cell of row) {
      if (!cell) continue;
      usage.set(cell, (usage.get(cell) ?? 0) + 1);
    }
  }
  const codes = [...usage.keys()];
  if (codes.length <= maxColors) return grid;

  const remaining = new Set(codes);
  while (remaining.size > maxColors) {
    let rarest = "";
    let rareCount = Infinity;
    for (const code of remaining) {
      const n = usage.get(code) ?? 0;
      if (n < rareCount) {
        rareCount = n;
        rarest = code;
      }
    }
    const from = PREPARED_MARD.find((c) => c.code === rarest);
    if (!from) {
      remaining.delete(rarest);
      continue;
    }
    let nearest: PreparedColor | null = null;
    let bestD = Infinity;
    for (const code of remaining) {
      if (code === rarest) continue;
      const to = PREPARED_MARD.find((c) => c.code === code);
      if (!to) continue;
      const d = ciede2000(from.lab, to.lab);
      if (d < bestD) {
        bestD = d;
        nearest = to;
      }
    }
    if (!nearest) break;
    remaining.delete(rarest);
    usage.set(nearest.code, (usage.get(nearest.code) ?? 0) + rareCount);
    for (let y = 0; y < grid.length; y++) {
      for (let x = 0; x < grid[0].length; x++) {
        if (grid[y][x] === rarest) grid[y][x] = nearest.code;
      }
    }
  }
  return grid;
}

export function processImage(
  img: HTMLImageElement,
  options: ProcessOptions,
): Grid {
  const workW = Math.max(options.width * 8, 160);
  const workH = Math.max(options.height * 8, 160);
  const canvas = drawImageCover(img, workW, workH);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas unsupported");
  let data = ctx.getImageData(0, 0, workW, workH);

  // Denoise used to be median + box blur together — that second blur
  // is a big part of the "myopia" look. Now denoise is median only
  // (it removes speckles but keeps edges), and the blur is only used
  // inside sharpen(), where it is subtracted back out.
  if (options.denoise) {
    data = medianFilter(data);
  }

  data = stylize(data, options.simplify);
  // Sharpen after stylizing, before sampling cells: edges get crisper
  // so the pattern reads sharp instead of out of focus.
  data = sharpen(data, 0.6);
  const samples = averageCells(data, options.width, options.height);

  const grid: Grid = samples.map((row) =>
    row.map((cell) => {
      if (cell.alpha < 0.12) return null;
      return nearestMard(cell.rgb).code;
    }),
  );

  return reducePalette(grid, options.maxColors);
}

export function clearNearColor(
  grid: Grid,
  target: RGB,
  tolerance: number,
): Grid {
  const tLab = rgbToLab(target);
  const maxD = (tolerance / 100) * 180;
  const maxD2 = maxD * maxD;
  return grid.map((row) =>
    row.map((cell) => {
      if (!cell) return null;
      const color = PREPARED_MARD.find((c) => c.code === cell);
      if (!color) return cell;
      return labDistance(color.lab, tLab) <= maxD2 ? null : cell;
    }),
  );
}

export function cloneGrid(grid: Grid): Grid {
  return grid.map((row) => row.slice());
}

export function countBeads(grid: Grid): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of grid) {
    for (const cell of row) {
      if (!cell) continue;
      map.set(cell, (map.get(cell) ?? 0) + 1);
    }
  }
  return map;
}

export function filledCount(grid: Grid): number {
  let n = 0;
  for (const row of grid) {
    for (const cell of row) if (cell) n++;
  }
  return n;
}

export function sampleRgbFromImage(
  img: HTMLImageElement,
  nx: number,
  ny: number,
): RGB {
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { r: 255, g: 255, b: 255 };
  ctx.drawImage(img, 0, 0);
  const x = clamp(Math.floor(nx * canvas.width), 0, canvas.width - 1);
  const y = clamp(Math.floor(ny * canvas.height), 0, canvas.height - 1);
  const d = ctx.getImageData(x, y, 1, 1).data;
  return { r: d[0], g: d[1], b: d[2] };
}
