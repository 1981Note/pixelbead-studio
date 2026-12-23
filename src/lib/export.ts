import { jsPDF } from "jspdf";
import { contrastText, getPrepared } from "./color";
import { beadsToCm, formatCm, formatMoney, nearestPreset } from "./pricing";
import { countBeads, filledCount, type Grid } from "./process";

export type DrawOptions = {
  showGrid: boolean;
  showCoords: boolean;
  showCodes: boolean;
  // Colour legend strip under the chart: CODE (count) blocks,
  // like printed fuse-bead patterns. Chart export only, not the
  // plain preview picture.
  legend?: boolean;
};

function cellFontSize(cell: number, code: string): number {
  return Math.max(8, Math.min(16, cell * (code.length > 3 ? 0.34 : 0.4)));
}

const MAJOR_LINE = "#f59e0b"; // orange every-5-cells line, pattern convention
const MINOR_LINE = "#dcdcdc";

export function drawPattern(
  grid: Grid,
  options: DrawOptions,
  cellPx = 36,
): HTMLCanvasElement {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const label = options.showCoords ? Math.max(20, Math.round(cellPx * 0.62)) : 0;
  const pad = 14;
  const gridW = cols * cellPx;
  const gridH = rows * cellPx;
  const width = pad * 2 + label * 2 + gridW;

  // Legend entries, sorted by code so a colour is easy to find.
  const legendEntries = options.legend
    ? [...countBeads(grid).entries()].sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
    : [];
  const entryH = 30;
  const entryGap = 6;
  const entryW = (code: string, n: number) => 26 + `${code} (${n})`.length * 9;
  let legendH = 0;
  if (legendEntries.length) {
    let x = pad;
    let lines = 1;
    for (const [code, n] of legendEntries) {
      const w = entryW(code, n);
      if (x + w > width - pad && x > pad) {
        lines++;
        x = pad;
      }
      x += w + entryGap;
    }
    legendH = lines * (entryH + entryGap) + 10;
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = pad * 2 + label * 2 + gridH + legendH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unsupported");

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const ox = pad + label;
  const oy = pad + label;

  if (options.showCoords) {
    ctx.fillStyle = "#444444";
    ctx.font = `600 ${Math.max(10, Math.round(cellPx * 0.38))}px "IBM Plex Sans", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let x = 0; x < cols; x++) {
      const cx = ox + x * cellPx + cellPx / 2;
      ctx.fillText(String(x + 1), cx, pad + label / 2);
      ctx.fillText(String(x + 1), cx, oy + gridH + label / 2);
    }
    for (let y = 0; y < rows; y++) {
      const cy = oy + y * cellPx + cellPx / 2;
      ctx.fillText(String(y + 1), pad + label / 2, cy);
      ctx.fillText(String(y + 1), ox + gridW + label / 2, cy);
    }
  }

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const code = grid[y][x];
      const px = ox + x * cellPx;
      const py = oy + y * cellPx;
      if (!code) continue; // empty stays white; grid lines drawn below
      const color = getPrepared(code);
      ctx.fillStyle = color?.hex ?? "#cccccc";
      ctx.fillRect(px, py, cellPx, cellPx);
      if (options.showCodes) {
        ctx.fillStyle = contrastText(color?.hex ?? "#888888");
        ctx.font = `700 ${cellFontSize(cellPx, code)}px "IBM Plex Sans", sans-serif`;
        ctx.fillText(code, px + cellPx / 2, py + cellPx / 2);
      }
    }
  }

  if (options.showGrid) {
    // Minor lines first, then the orange every-5 major lines on
    // top, so counting across a big chart is easy.
    ctx.strokeStyle = MINOR_LINE;
    ctx.lineWidth = 1;
    for (let x = 0; x <= cols; x++) {
      const px = ox + x * cellPx + 0.5;
      ctx.beginPath();
      ctx.moveTo(px, oy);
      ctx.lineTo(px, oy + gridH);
      ctx.stroke();
    }
    for (let y = 0; y <= rows; y++) {
      const py = oy + y * cellPx + 0.5;
      ctx.beginPath();
      ctx.moveTo(ox, py);
      ctx.lineTo(ox + gridW, py);
      ctx.stroke();
    }
    ctx.strokeStyle = MAJOR_LINE;
    ctx.lineWidth = Math.max(1.5, cellPx / 18);
    for (let x = 0; x <= cols; x += 5) {
      const px = ox + x * cellPx;
      ctx.beginPath();
      ctx.moveTo(px, oy);
      ctx.lineTo(px, oy + gridH);
      ctx.stroke();
    }
    for (let y = 0; y <= rows; y += 5) {
      const py = oy + y * cellPx;
      ctx.beginPath();
      ctx.moveTo(ox, py);
      ctx.lineTo(ox + gridW, py);
      ctx.stroke();
    }
    // Outer border always major, even when size isn't a multiple of 5.
    ctx.strokeRect(ox, oy, gridW, gridH);
  }

  if (legendEntries.length) {
    let x = pad;
    let y = oy + gridH + label + 10;
    ctx.font = `700 15px "IBM Plex Sans", sans-serif`;
    for (const [code, n] of legendEntries) {
      const w = entryW(code, n);
      if (x + w > width - pad && x > pad) {
        x = pad;
        y += entryH + entryGap;
      }
      const hex = getPrepared(code)?.hex ?? "#cccccc";
      ctx.fillStyle = hex;
      ctx.beginPath();
      ctx.roundRect(x, y, w, entryH, 6);
      ctx.fill();
      ctx.fillStyle = contrastText(hex);
      ctx.fillText(`${code} (${n})`, x + w / 2, y + entryH / 2);
      x += w + entryGap;
    }
  }

  return canvas;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadPng(grid: Grid, options: DrawOptions, filename: string) {
  const cols = grid[0]?.length ?? 0;
  // Bigger cells than before so codes stay legible in the export.
  const cell = cols >= 60 ? 30 : cols >= 45 ? 34 : cols >= 30 ? 38 : 44;
  const canvas = drawPattern(grid, options, cell);
  canvas.toBlob((blob) => {
    if (blob) downloadBlob(blob, filename);
  }, "image/png");
}

export async function downloadPdf(grid: Grid, filename: string) {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const beads = filledCount(grid);
  const usage = [...countBeads(grid).entries()].sort((a, b) => b[1] - a[1]);
  const { preset, price, exact, inStore, calculated } = nearestPreset(cols, rows);
  const priceNote = inStore
    ? "price confirmed in store"
    : calculated
      ? `${formatMoney(price)} (calculated by area)`
      : exact
        ? formatMoney(price)
        : `${formatMoney(price)} (fits ${preset.label} frame)`;

  const pdf = new jsPDF({ orientation: cols > rows ? "landscape" : "portrait", unit: "mm", format: "a4" });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 10;
  const top = 22;
  const availW = pageW - margin * 2;
  const availH = pageH - top - 10;
  const label = 6;

  // Tile the chart across pages when one page would shrink the
  // cells below ~6.5mm: a customer reported the codes were
  // unreadable on a phone when a tall pattern was squeezed onto
  // a single page. Tiles overlap by one row/column so the pieces
  // can be lined up, and coordinates stay global.
  const MIN_CELL = 6.5;
  const maxCols = Math.max(10, Math.floor((availW - label * 2) / MIN_CELL));
  const maxRows = Math.max(10, Math.floor((availH - label * 2) / MIN_CELL));
  const tileStarts = (total: number, max: number) => {
    if (total <= max) return [0];
    const starts = [0];
    while (starts[starts.length - 1] + max < total) {
      starts.push(starts[starts.length - 1] + max - 1);
    }
    return starts;
  };
  const colStarts = tileStarts(cols, maxCols);
  const rowStarts = tileStarts(rows, maxRows);
  const tileCount = colStarts.length * rowStarts.length;

  // Legend strip under the chart, CODE (count) blocks sorted by
  // code, like printed bead patterns. Single-page charts only —
  // tiled charts rely on the shopping-list page. Skipped when it
  // would shrink the cells too far or there are too many colours.
  const legendEntries = [...usage].sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { numeric: true }),
  );
  const entryW = 30;
  const entryH = 6.5;
  const perRow = Math.max(1, Math.floor(availW / entryW));
  const legendRows = Math.ceil(legendEntries.length / perRow);
  let legendH =
    tileCount === 1 && legendRows <= 8 ? legendRows * (entryH + 1.5) + 4 : 0;
  if (
    legendH > 0 &&
    Math.min((availW - label * 2) / cols, (availH - label * 2 - legendH) / rows) < 6
  ) {
    legendH = 0;
  }

  let tileIndex = 0;
  for (const rowStart of rowStarts) {
    for (const colStart of colStarts) {
      tileIndex += 1;
      if (tileIndex > 1) pdf.addPage();
      const tileCols = Math.min(maxCols, cols - colStart);
      const tileRows = Math.min(maxRows, rows - rowStart);
      const cell = Math.min(
        14,
        (availW - label * 2) / tileCols,
        (availH - label * 2 - legendH) / tileRows,
      );
      const gridW = tileCols * cell;
      const gridH = tileRows * cell;
      const ox = margin + label + (availW - label * 2 - gridW) / 2;
      const oy = top + label;

      pdf.setTextColor(20);
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(14);
      pdf.text("PixelBead Studio  ·  YOLO Halifax", margin, 12);
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(9);
      pdf.text(
        tileCount === 1
          ? `${cols} × ${rows} beads  ·  ${formatCm(beadsToCm(cols))} × ${formatCm(beadsToCm(rows))}  ·  ${beads} beads placed  ·  ${priceNote}`
          : `${cols} × ${rows} beads  ·  columns ${colStart + 1}–${colStart + tileCols}, rows ${rowStart + 1}–${rowStart + tileRows}  ·  page ${tileIndex} of ${tileCount}`,
        margin,
        18,
      );

      pdf.setFontSize(6);
      pdf.setTextColor(80);
      for (let x = 0; x < tileCols; x++) {
        pdf.text(String(colStart + x + 1), ox + x * cell + cell / 2, oy - 1.6, { align: "center" });
        pdf.text(String(colStart + x + 1), ox + x * cell + cell / 2, oy + gridH + 4, { align: "center" });
      }
      for (let y = 0; y < tileRows; y++) {
        pdf.text(String(rowStart + y + 1), ox - 1.6, oy + y * cell + cell / 2 + 1, { align: "right" });
        pdf.text(String(rowStart + y + 1), ox + gridW + 1.6, oy + y * cell + cell / 2 + 1, { align: "left" });
      }

      for (let y = 0; y < tileRows; y++) {
        for (let x = 0; x < tileCols; x++) {
          const code = grid[rowStart + y][colStart + x];
          if (!code) continue; // empty stays white; lines drawn below
          const px = ox + x * cell;
          const py = oy + y * cell;
          const hex = getPrepared(code)?.hex ?? "#cccccc";
          const r = parseInt(hex.slice(1, 3), 16);
          const g = parseInt(hex.slice(3, 5), 16);
          const b = parseInt(hex.slice(5, 7), 16);
          pdf.setFillColor(r, g, b);
          pdf.rect(px, py, cell, cell, "F");
          pdf.setTextColor(contrastText(hex) === "#ffffff" ? 255 : 17);
          pdf.setFont("helvetica", "bold");
          // Font size is in points, cell is in mm: 1pt = 0.353mm,
          // so a code filling ~40% of the cell height needs
          // cell * 0.4 / 0.353 ≈ cell * 1.15 points. The old
          // cell * 0.4 treated mm as points and printed the codes
          // at a third of the intended size.
          const fs = Math.max(4, Math.min(9, cell * 1.15));
          pdf.setFontSize(fs);
          pdf.text(code, px + cell / 2, py + cell / 2 + fs * 0.12, { align: "center" });
        }
      }

      // Minor lines light grey, orange major lines every 5 cells
      // (global coordinates, so tiles line up with the full chart).
      pdf.setDrawColor(220);
      pdf.setLineWidth(0.1);
      for (let x = 0; x <= tileCols; x++) pdf.line(ox + x * cell, oy, ox + x * cell, oy + gridH);
      for (let y = 0; y <= tileRows; y++) pdf.line(ox, oy + y * cell, ox + gridW, oy + y * cell);
      pdf.setDrawColor(245, 158, 11);
      pdf.setLineWidth(0.35);
      for (let x = 0; x <= tileCols; x++) {
        if ((colStart + x) % 5 === 0) pdf.line(ox + x * cell, oy, ox + x * cell, oy + gridH);
      }
      for (let y = 0; y <= tileRows; y++) {
        if ((rowStart + y) % 5 === 0) pdf.line(ox, oy + y * cell, ox + gridW, oy + y * cell);
      }
      pdf.rect(ox, oy, gridW, gridH, "S");

      if (legendH > 0) {
        pdf.setFont("helvetica", "bold");
        pdf.setFontSize(7.5);
        legendEntries.forEach(([code, n], i) => {
          const lx = margin + (i % perRow) * entryW;
          const ly = oy + gridH + label + 2 + Math.floor(i / perRow) * (entryH + 1.5);
          const hex = getPrepared(code)?.hex ?? "#cccccc";
          const r = parseInt(hex.slice(1, 3), 16);
          const g = parseInt(hex.slice(3, 5), 16);
          const b = parseInt(hex.slice(5, 7), 16);
          pdf.setFillColor(r, g, b);
          pdf.roundedRect(lx, ly, entryW - 2, entryH, 1.2, 1.2, "F");
          pdf.setTextColor(contrastText(hex) === "#ffffff" ? 255 : 17);
          pdf.text(`${code} (${n})`, lx + (entryW - 2) / 2, ly + entryH / 2 + 0.9, { align: "center" });
        });
      }
    }
  }

  pdf.addPage();
  pdf.setTextColor(20);
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(14);
  pdf.text("Bead shopping list", margin, 14);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  pdf.text(
    `${usage.length} colors  ·  ${beads} beads  ·  extra 10% included  ·  ${priceNote}`,
    margin,
    20,
  );

  const colW = (pageW - margin * 2) / 2;
  const rowH = 7;
  let y = 28;
  let col = 0;

  usage.forEach(([code, n], i) => {
    if (y > pageH - 16) {
      col += 1;
      y = 28;
      if (col > 1) {
        pdf.addPage();
        col = 0;
        y = 20;
      }
    }
    const x = margin + col * colW;
    const color = getPrepared(code);
    const hex = color?.hex ?? "#ccc";
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    pdf.setFillColor(r, g, b);
    pdf.rect(x, y - 4, 6, 6, "F");
    pdf.setTextColor(20);
    pdf.setFontSize(9);
    const extra = Math.ceil(n * 1.1);
    pdf.text(
      `${i + 1}.  ${code}   ${n} beads   ${((n / Math.max(1, beads)) * 100).toFixed(1)}%   → buy ${extra}`,
      x + 8,
      y,
    );
    y += rowH;
  });

  pdf.setFont("helvetica", "bold");
  pdf.text(
    `Total: ${usage.length} colors · ${beads} beads · ${priceNote}`,
    margin,
    pageH - 10,
  );

  pdf.save(filename);
}
