import { jsPDF } from "jspdf";
import { contrastText, getPrepared } from "./color";
import { beadsToCm, formatCm, formatMoney, nearestPreset } from "./pricing";
import { countBeads, filledCount, type Grid } from "./process";

export type DrawOptions = {
  showGrid: boolean;
  showCoords: boolean;
  showCodes: boolean;
};

function cellFontSize(cell: number, code: string): number {
  const max = cell * (code.length > 3 ? 0.42 : 0.5);
  return Math.max(7, Math.min(18, max));
}

export function drawPattern(
  grid: Grid,
  options: DrawOptions,
  cellPx = 28,
): HTMLCanvasElement {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const label = options.showCoords ? Math.max(18, Math.round(cellPx * 0.7)) : 0;
  const pad = 12;
  const canvas = document.createElement("canvas");
  canvas.width = pad * 2 + label + cols * cellPx;
  canvas.height = pad * 2 + label + rows * cellPx;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unsupported");

  ctx.fillStyle = "#f7f4ee";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = "#5c564c";
  ctx.font = `600 ${Math.max(10, Math.round(label * 0.45))}px "IBM Plex Sans", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  if (options.showCoords) {
    for (let x = 0; x < cols; x++) {
      ctx.fillText(
        String(x + 1),
        pad + label + x * cellPx + cellPx / 2,
        pad + label / 2,
      );
    }
    for (let y = 0; y < rows; y++) {
      ctx.fillText(
        String(y + 1),
        pad + label / 2,
        pad + label + y * cellPx + cellPx / 2,
      );
    }
  }

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const code = grid[y][x];
      const px = pad + label + x * cellPx;
      const py = pad + label + y * cellPx;
      if (!code) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(px, py, cellPx, cellPx);
        ctx.strokeStyle = "#e6e1d6";
        ctx.lineWidth = 1;
        ctx.strokeRect(px + 0.5, py + 0.5, cellPx - 1, cellPx - 1);
        continue;
      }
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
    ctx.strokeStyle = "rgba(30, 24, 16, 0.28)";
    ctx.lineWidth = Math.max(1, cellPx / 28);
    for (let x = 0; x <= cols; x++) {
      const px = pad + label + x * cellPx;
      ctx.beginPath();
      ctx.moveTo(px, pad + label);
      ctx.lineTo(px, pad + label + rows * cellPx);
      ctx.stroke();
    }
    for (let y = 0; y <= rows; y++) {
      const py = pad + label + y * cellPx;
      ctx.beginPath();
      ctx.moveTo(pad + label, py);
      ctx.lineTo(pad + label + cols * cellPx, py);
      ctx.stroke();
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
  const cell = cols >= 40 ? 36 : cols >= 30 ? 32 : 28;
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
  const { price, exact, calculated } = nearestPreset(cols, rows);
  const priceNote = exact
    ? formatMoney(price)
    : calculated
      ? `${formatMoney(price)} (calculated by area)`
      : `${formatMoney(price)} (closest size — confirm in store)`;

  const pdf = new jsPDF({ orientation: cols > rows ? "landscape" : "portrait", unit: "mm", format: "a4" });
  const pageW = pdf.internal.pageSize.getWidth();
  const pageH = pdf.internal.pageSize.getHeight();
  const margin = 10;

  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(14);
  pdf.text("PixelBead Studio  ·  YOLO Halifax", margin, 12);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  pdf.text(
    `${cols} × ${rows} beads  ·  ${formatCm(beadsToCm(cols))} × ${formatCm(beadsToCm(rows))}  ·  ${beads} beads placed  ·  ${priceNote}`,
    margin,
    18,
  );

  const top = 22;
  const availW = pageW - margin * 2;
  const availH = pageH - top - 12;
  const label = 6;
  const cell = Math.min((availW - label) / cols, (availH - label) / rows);
  const ox = margin + label;
  const oy = top + label;

  pdf.setFontSize(5);
  pdf.setTextColor(80);
  for (let x = 0; x < cols; x++) {
    pdf.text(String(x + 1), ox + x * cell + cell / 2, oy - 1.6, { align: "center" });
  }
  for (let y = 0; y < rows; y++) {
    pdf.text(String(y + 1), ox - 1.6, oy + y * cell + cell / 2 + 1, { align: "right" });
  }

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const code = grid[y][x];
      const px = ox + x * cell;
      const py = oy + y * cell;
      if (!code) {
        pdf.setDrawColor(220);
        pdf.setFillColor(255, 255, 255);
        pdf.rect(px, py, cell, cell, "S");
        continue;
      }
      const color = getPrepared(code);
      const hex = color?.hex ?? "#cccccc";
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      pdf.setFillColor(r, g, b);
      pdf.setDrawColor(40);
      pdf.rect(px, py, cell, cell, "FD");
      const ink = contrastText(hex) === "#ffffff" ? 255 : 17;
      pdf.setTextColor(ink);
      pdf.setFont("helvetica", "bold");
      const fs = Math.max(3.2, Math.min(8, cell * (code.length > 3 ? 0.38 : 0.46)));
      pdf.setFontSize(fs);
      pdf.text(code, px + cell / 2, py + cell / 2 + fs * 0.12, { align: "center" });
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
