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

  // Photo speckles: same cleanup as Pixel mode. A photo has more
  // real colours than a pixel picture, but a lone cell that maps
  // to a neighbour code (one pale speck in a cheek, one dark speck
  // in a sky) is still a speck, not a detail. Black outlines and
  // greys are protected inside the cleaners, so eyes and shading
  // survive.
  return cleanIsolatedCells(cleanRareColors(reducePalette(grid, options.maxColors)));
}

// Pixel mode: drop one-off speckles. A flat pixel picture only has
// a handful of real colours, but JPEG blur / anti-aliasing at cell
// edges makes a few cells map to a neighbour MARD code (one G1 in a
// sea of G18, one F11 in a yellow belly). Those 1-2 bead colours
// would each become a separate line in the shopping list, so merge
// any colour used less than 1% of filled cells into its nearest
// frequent colour. Frequent colours — real shading like A25 / A6
// in a chick's body — are kept.
function cleanRareColors(grid: Grid): Grid {
  const counts = new Map<string, number>();
  let filled = 0;
  for (const row of grid) {
    for (const c of row) {
      if (!c) continue;
      filled++;
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
  }
  if (!filled) return grid;
  const minCount = Math.max(3, Math.floor(filled * 0.01));
  const keep = new Set<string>();
  for (const [code, n] of counts) if (n >= minCount) keep.add(code);
  if (keep.size === 0) return grid;
  const out = cloneGrid(grid);
  for (const [code, n] of counts) {
    if (n >= minCount) continue;
    // Never merge black outline cells: a 1-cell vertical line on
    // the right of a body is only a few black beads, but it is a
    // real line, not a speckle. Merging it into dark brown would
    // delete the line entirely.
    // Same for greys: the panda's light-grey head is only a few
    // dozen beads split across H9/H11/H14, and each shade is close
    // to white (CIEDE < 12) — merging them into white deletes the
    // grey entirely, which is exactly the "grey wasn't recognised"
    // bug. Greys are real colours, never speckles.
    if (code === "H7" || code === "H6") continue;
    if (["H3", "H4", "H9", "H11", "H14", "H15", "H17", "H20", "H22", "H23"].includes(code)) continue;
    const from = PREPARED_MARD.find((c) => c.code === code);
    if (!from) continue;
    let nearest: PreparedColor | null = null;
    let bestD = Infinity;
    for (const kept of keep) {
      const to = PREPARED_MARD.find((c) => c.code === kept);
      if (!to) continue;
      const d = ciede2000(from.lab, to.lab);
      if (d < bestD) {
        bestD = d;
        nearest = to;
      }
    }
    if (!nearest) continue;
    // Only merge when the rare colour is actually close to a
    // frequent one (a JPEG speckle of the same beige/yellow).
    // A lone black seed or eye is far from its red neighbours —
    // merging it would delete a real 1-cell detail, so leave it.
    if (bestD > 12) continue;
    for (let y = 0; y < out.length; y++) {
      for (let x = 0; x < out[0].length; x++) {
        if (out[y][x] === code) out[y][x] = nearest.code;
      }
    }
  }
  return out;
}

// Spatial speckle cleanup: a real colour forms a patch — at least
// two neighbouring cells share it. A speckle is a lone cell whose
// four neighbours are all different colours (an anti-aliased edge
// pixel that mapped to F9 in a sea of E4, or A25 in a sea of A17).
// Replace a lone cell with its most common neighbour colour, but
// only when that neighbour is actually close (CIEDE < 12), so a
// real 1-cell detail like a black eye or a pink cheek is never
// overwritten. A 2-cell highlight survives, because the two cells
// are neighbours of each other.
function cleanIsolatedCells(grid: Grid): Grid {
  const out = cloneGrid(grid);
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const code = grid[y][x];
      if (!code) continue;
      const neighbours: string[] = [];
      if (y > 0 && grid[y - 1][x]) neighbours.push(grid[y - 1][x]!);
      if (y < rows - 1 && grid[y + 1][x]) neighbours.push(grid[y + 1][x]!);
      if (x > 0 && grid[y][x - 1]) neighbours.push(grid[y][x - 1]!);
      if (x < cols - 1 && grid[y][x + 1]) neighbours.push(grid[y][x + 1]!);
      if (neighbours.length === 0) continue;
      if (neighbours.includes(code)) continue;
      // Most common neighbour colour.
      const counts = new Map<string, number>();
      for (const n of neighbours) counts.set(n, (counts.get(n) ?? 0) + 1);
      let best = "";
      let bestN = 0;
      for (const [n, c] of counts) if (c > bestN) { best = n; bestN = c; }
      const from = PREPARED_MARD.find((c) => c.code === code);
      const to = PREPARED_MARD.find((c) => c.code === best);
      if (!from || !to) continue;
      // A colour used exactly once in the whole picture, surrounded
      // on all sides by one other colour, is a JPEG speck — the
      // math dog's single red F3 cell in the middle of a black
      // nose. Replace it no matter how far it is in colour space:
      // a real 1-cell detail (an eye) uses a colour that appears
      // many times elsewhere (the outline), so it never triggers this.
      const totalUse = grid.flat().filter((c) => c === code).length;
      if (totalUse === 1 && bestN === neighbours.length) {
        out[y][x] = best;
        continue;
      }
      if (ciede2000(from.lab, to.lab) < 12) out[y][x] = best;
    }
  }
  return out;
}

// Background auto-erase: in Pixel mode the background is usually
// a flat colour (white, light grey, pink…) that fills the whole
// canvas, so without this the shopping list counts 1,000+ background
// beads and the price is wrong. Take the most common code among the
// four corners as the background, then flood-fill from the border
// through cells of that colour (or a shade within CIEDE 8 of it —
// anti-aliased background edges). The fill stops at the subject's
// outline, so a white cat on a pink background keeps its white fur,
// and a flower stem that touches the bottom edge is safe: the fill
// only ever follows the background colour, never the subject.
function eraseBackground(grid: Grid): Grid {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  if (rows === 0 || cols === 0) return grid;
  const corners = [grid[0][0], grid[0][cols - 1], grid[rows - 1][0], grid[rows - 1][cols - 1]].filter(
    (c): c is string => !!c,
  );
  if (corners.length === 0) return grid;
  const counts = new Map<string, number>();
  for (const c of corners) counts.set(c, (counts.get(c) ?? 0) + 1);
  let bg = "";
  let bestN = 0;
  for (const [c, n] of counts) if (n > bestN) { bg = c; bestN = n; }
  const isBg = (code: string | null): boolean => {
    // Exact match only. The old version also ate any shade within
    // CIEDE 8 of the background — that is exactly how the panda's
    // light grey (H9/H17, ~6–10 from white) got erased as
    // "background" even though it is a real colour. Anti-aliased
    // background edge shades are already cleaned by
    // cleanIsolatedCells before this runs, so the tolerance is
    // redundant — and it was eating real greys.
    return code === bg;
  };
  const out = cloneGrid(grid);
  const seen = new Set<string>();
  const queue: [number, number][] = [];
  const push = (y: number, x: number) => {
    const key = `${x},${y}`;
    if (seen.has(key)) return;
    if (!isBg(grid[y][x])) return;
    seen.add(key);
    queue.push([y, x]);
  };
  for (let x = 0; x < cols; x++) { push(0, x); push(rows - 1, x); }
  for (let y = 0; y < rows; y++) { push(y, 0); push(y, cols - 1); }
  while (queue.length) {
    const [y, x] = queue.pop()!;
    out[y][x] = null;
    if (y > 0) push(y - 1, x);
    if (y < rows - 1) push(y + 1, x);
    if (x > 0) push(y, x - 1);
    if (x < cols - 1) push(y, x + 1);
  }
  return out;
}

// ---- Pixel-image mode ----
// For a downloaded pixel picture (with grid lines or without):
// we never sample the cell borders, only the centre of each cell,
// so grid lines — thick, thin, or absent — can't leak in as black
// specks. One cell = one bead, centre colour = that bead's colour.
export type PixelBox = { x0: number; y0: number; x1: number; y1: number };

export function processPixelImage(
  img: HTMLImageElement,
  cols: number,
  rows: number,
  box?: PixelBox | null,
): Grid {
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas unsupported");
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { width, height, data: d } = data;
  // The grid may not start at (0,0): many downloaded pictures have
  // a border frame around them (the watermelon's black frame is
  // half a cell thick). If we divide the whole image, the cells are
  // shifted by half a cell and 1-cell details — black seeds — land
  // on a cell corner and get outvoted by their neighbours.
  // box is the detected grid area; without it, the whole image.
  const bx0 = box ? Math.max(0, Math.floor(box.x0)) : 0;
  const by0 = box ? Math.max(0, Math.floor(box.y0)) : 0;
  const bx1 = box ? Math.min(width, Math.ceil(box.x1)) : width;
  const by1 = box ? Math.min(height, Math.ceil(box.y1)) : height;
  // First pass: each cell's dominant centre colour, as RGB.
  // Mapping to MARD happens cell by cell in the second pass —
  // do not pre-cluster the RGBs (see the note there).
  const rgbGrid: (RGB | null)[][] = [];
  for (let y = 0; y < rows; y++) {
    const row: (RGB | null)[] = [];
    const y0 = Math.floor(by0 + ((y * (by1 - by0)) / rows));
    const y1 = Math.floor(by0 + (((y + 1) * (by1 - by0)) / rows));
    // Centre 50% of the cell only: borders (grid lines) are excluded.
    const cy0 = Math.floor(y0 + (y1 - y0) * 0.25);
    const cy1 = Math.max(cy0 + 1, Math.floor(y0 + (y1 - y0) * 0.75));
    for (let x = 0; x < cols; x++) {
      const x0 = Math.floor(bx0 + ((x * (bx1 - bx0)) / cols));
      const x1 = Math.floor(bx0 + (((x + 1) * (bx1 - bx0)) / cols));
      const cx0 = Math.floor(x0 + (x1 - x0) * 0.25);
      const cx1 = Math.max(cx0 + 1, Math.floor(x0 + (x1 - x0) * 0.75));
      // Dominant colour in the centre patch (same bucket idea as
      // averageCells): a stray dark pixel in the middle can't
      // drag the whole bead to black.
      const buckets = new Map<string, { r: number; g: number; b: number; n: number }>();
      let totalA = 0;
      for (let yy = cy0; yy < cy1; yy++) {
        for (let xx = cx0; xx < cx1; xx++) {
          const i = (yy * width + xx) * 4;
          const w = d[i + 3] / 255;
          totalA += d[i + 3];
          const key = `${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`;
          const bkt = buckets.get(key) ?? { r: 0, g: 0, b: 0, n: 0 };
          bkt.r += d[i] * w;
          bkt.g += d[i + 1] * w;
          bkt.b += d[i + 2] * w;
          bkt.n += w;
          buckets.set(key, bkt);
        }
      }
      let best = null as { r: number; g: number; b: number; n: number } | null;
      for (const bkt of buckets.values()) {
        if (!best || bkt.n > best.n) best = bkt;
      }
      const count = Math.max(1, (cy1 - cy0) * (cx1 - cx0));
      const alpha = totalA / count / 255;
      if (!best || alpha < 0.12) {
        row.push(null);
      } else {
        row.push({ r: best.r / best.n, g: best.g / best.n, b: best.b / best.n });
      }
    }
    rgbGrid.push(row);
  }
  // Second pass: cluster similar RGBs, most frequent first.
  // Threshold is 7, not 12 and not 0 — that is the sweet spot
  // between the two failures:
  // - 12 (v13) merged the heart's light pink (249,123,156) and
  //   dark pink (240,87,127): they are only CIEDE 7.8 apart, so
  //   the whole heart came out one colour (E4).
  // - 0 (v16, no clustering) kept the two pinks apart, but every
  //   anti-aliased edge shade became its own code again — the
  //   duck's feet and the heart both filled up with speckles
  //   (F9, F14, A25, G21, …).
  // At 7, speckles (usually <7 from the main colour) merge, while
  // the heart's two pinks (7.8 apart) stay separate.
  const freq = new Map<string, { rgb: RGB; n: number }>();
  for (const row of rgbGrid) {
    for (const c of row) {
      if (!c) continue;
      const key = `${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)}`;
      const e = freq.get(key) ?? { rgb: c, n: 0 };
      e.n++;
      freq.set(key, e);
    }
  }
  const sorted = [...freq.values()].sort((a, b) => b.n - a.n);
  const clusters: { rep: RGB; lab: ReturnType<typeof rgbToLab> }[] = [];
  const codeOf = new Map<string, string>();
  for (const { rgb } of sorted) {
    const lab = rgbToLab(rgb);
    let found: { rep: RGB; lab: ReturnType<typeof rgbToLab> } | null = null;
    for (const cl of clusters) {
      if (ciede2000(lab, cl.lab) < 7) {
        // Grey protection: a light grey (all channels under 240,
        // almost no saturation) must never merge into a white
        // cluster, even when it is within 7 of white. The panda's
        // grey head is ~#d3d3d3, only ~5–6 from white — merging it
        // turns the whole grey head white, and then the background
        // erase deletes it. Greys stay their own cluster and map
        // to H9/H11 instead.
        const repIsWhite = cl.rep.r > 245 && cl.rep.g > 245 && cl.rep.b > 245;
        const rgbIsGrey =
          Math.max(rgb.r, rgb.g, rgb.b) < 240 &&
          Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b) < 20;
        if (repIsWhite && rgbIsGrey) continue;
        found = cl;
        break;
      }
    }
    if (!found) {
      found = { rep: rgb, lab };
      clusters.push(found);
    }
    codeOf.set(`${Math.round(rgb.r)},${Math.round(rgb.g)},${Math.round(rgb.b)}`, nearestMard(found.rep).code);
  }
  const grid: Grid = rgbGrid.map((row) =>
    row.map((c) => {
      if (!c) return null;
      return codeOf.get(`${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)}`) ?? nearestMard(c).code;
    }),
  );
  return eraseBackground(cleanIsolatedCells(cleanRareColors(grid)));
}

// Guess the grid size of a pixel picture from its repeating lines /
// blocks. Works with grid lines and without: in both cases the
// colour changes repeat every cell. Returns null when no clear
// period is found — then the user just types the size by hand.
export function detectGridSize(img: HTMLImageElement): { cols: number; rows: number; box: PixelBox } | null {
  const maxSide = 600;
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(20, Math.round(img.naturalWidth * scale));
  const h = Math.max(20, Math.round(img.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }
  // 1-D edge profile along each axis, then autocorrelation.
  const findPitch = (profile: Float32Array): number | null => {
    const mean = profile.reduce((a, b) => a + b, 0) / profile.length;
    const centred = Array.from(profile, (v) => v - mean);
    const corrs: number[] = [];
    let maxCorr = 0;
    for (let lag = 4; lag <= 40; lag++) {
      let c = 0;
      for (let i = 0; i + lag < centred.length; i++) c += centred[i] * centred[i + lag];
      corrs[lag] = c;
      if (c > maxCorr) maxCorr = c;
    }
    if (maxCorr <= 0) return null;
    // Guard: a smooth photo has no real period — every lag
    // correlates about as well as every other (max ≈ median).
    // A real pixel picture has sharp peaks at the cell size.
    const vals = corrs.slice(4, 41).sort((a, b) => a - b);
    const median = vals[Math.floor(vals.length / 2)];
    if (median > 0 && maxCorr < 2 * median) return null;
    // Smallest lag that is almost as strong as the best one:
    // that is the true cell size, the bigger lags are its multiples.
    // NOTE: the range must go to 40, not 24. A big screenshot
    // (the dog: cells ~37px, ~27px after downscaling) has its
    // true pitch above 24 — capping at 24 made the detector pick
    // half the cell size, so one black cell became four.
    for (let lag = 4; lag <= 40; lag++) {
      if (corrs[lag] >= 0.8 * maxCorr) return lag;
    }
    return null;
  };
  const gx = new Float32Array(w - 1);
  for (let x = 0; x < w - 1; x++) {
    let s = 0;
    for (let y = 0; y < h; y++) s += Math.abs(gray[y * w + x + 1] - gray[y * w + x]);
    gx[x] = s / h;
  }
  const gy = new Float32Array(h - 1);
  for (let y = 0; y < h - 1; y++) {
    let s = 0;
    for (let x = 0; x < w; x++) s += Math.abs(gray[(y + 1) * w + x] - gray[y * w + x]);
    gy[y] = s / w;
  }
  const pitchX0 = findPitch(gx);
  const pitchY0 = findPitch(gy);
  if (!pitchX0 || !pitchY0) return null;
  // Refine the pitch from the actual grid-line peaks. Autocorrelation
  // only gives an integer lag, and 1px per cell adds up: on the cat,
  // pitch 25 instead of 24 shifts the cells by half a cell by the
  // right side, so the 1-cell vertical black line on the right of
  // the body lands on a cell boundary and vanishes (its two halves
  // are outvoted by white/pink). The median spacing between real
  // edge peaks is the true pitch, often fractional.
  const refinePitch = (profile: Float32Array, pitch: number): number => {
    const mean = profile.reduce((a, b) => a + b, 0) / profile.length;
    const sd = Math.sqrt(
      profile.reduce((a, b) => a + (b - mean) * (b - mean), 0) / profile.length,
    );
    const thr = mean + sd;
    const peaks: number[] = [];
    let i = 0;
    while (i < profile.length) {
      if (profile[i] > thr) {
        let j = i;
        let s = 0;
        let n = 0;
        while (j < profile.length && profile[j] > thr && j - i <= 3) {
          s += j;
          n++;
          j++;
        }
        peaks.push(s / n);
        i = j;
      } else {
        i++;
      }
    }
    const diffs: number[] = [];
    for (let k = 1; k < peaks.length; k++) {
      const d = peaks[k] - peaks[k - 1];
      if (Math.abs(d - pitch) <= 3) diffs.push(d);
    }
    if (diffs.length < 3) return pitch;
    diffs.sort((a, b) => a - b);
    return diffs[Math.floor(diffs.length / 2)];
  };
  const pitchX = refinePitch(gx, pitchX0);
  const pitchY = refinePitch(gy, pitchY0);
  // Phase: where does the grid actually start? Many downloaded
  // pictures have a border frame (the watermelon's black frame is
  // ~half a cell thick), so the lattice is shifted from (0,0).
  // Try every offset 0..pitch-1 and keep the one where the edge
  // profile is strongest on the lattice lines.
  const findPhase = (profile: Float32Array, pitch: number): number => {
    let bestOff = 0;
    let bestScore = -1;
    for (let off = 0; off < pitch; off++) {
      let s = 0;
      for (let x = off; x < profile.length; x += pitch) s += profile[x];
      if (s > bestScore) {
        bestScore = s;
        bestOff = off;
      }
    }
    return bestOff;
  };
  // Phase from the first real grid-line peak, not from a global
  // sum. The global sum is diluted by the pink background (most
  // rows have no edges at all), so it picked off=14 for the cat
  // when the true offset is 3 — half a cell off by the right side,
  // and the 1-cell vertical black line on the right of the body
  // lands on a cell boundary and vanishes (centre patch only 47%
  // black). The first peak IS a cell boundary, so firstPeak % pitch
  // is the true offset (centre patch then 100% black).
  const firstPeakOffset = (profile: Float32Array, pitch: number): number | null => {
    const mean = profile.reduce((a, b) => a + b, 0) / profile.length;
    const sd = Math.sqrt(
      profile.reduce((a, b) => a + (b - mean) * (b - mean), 0) / profile.length,
    );
    const thr = mean + sd;
    for (let i = 0; i < profile.length; i++) {
      if (profile[i] > thr) {
        let j = i;
        let s = 0;
        let n = 0;
        while (j < profile.length && profile[j] > thr && j - i <= 3) {
          s += j;
          n++;
          j++;
        }
        const peak = s / n;
        return ((peak % pitch) + pitch) % pitch;
      }
    }
    return null;
  };
  const offX = firstPeakOffset(gx, pitchX) ?? findPhase(gx, Math.round(pitchX));
  const offY = firstPeakOffset(gy, pitchY) ?? findPhase(gy, Math.round(pitchY));
  // Cells are the intervals between lattice lines, so the count is
  // floor, not round: (355 - 10) / 22 = 15 cells for the watermelon,
  // not 16. The grid area starts at the first lattice line.
  const cols = Math.floor((w - offX) / pitchX);
  const rows = Math.floor((h - offY) / pitchY);
  if (cols < 10 || cols > 104 || rows < 10 || rows > 104) return null;
  const box: PixelBox = {
    x0: offX / scale,
    y0: offY / scale,
    x1: (offX + cols * pitchX) / scale,
    y1: (offY + rows * pitchY) / scale,
  };
  return { cols, rows, box };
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
