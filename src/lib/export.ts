import { jsPDF } from "jspdf";
import { contrastText, getPrepared, hexToRgb } from "./color";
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

// Set the PDF fill colour from a MARD code.
function fillFromCode(pdf: jsPDF, code: string): string {
  const hex = getPrepared(code)?.hex ?? "#cccccc";
  const { r, g, b } = hexToRgb(hex);
  pdf.setFillColor(r, g, b);
  return hex;
}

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

export async function downloadPdf(grid: Grid, filename: string, showPrice = true) {
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  const beads = filledCount(grid);
  const usage = [...countBeads(grid).entries()].sort((a, b) => b[1] - a[1]);
  const { preset, price, exact, inStore, calculated } = nearestPreset(cols, rows);
  // Some customers do not want the price on their copy.
  const priceNote = !showPrice
    ? ""
    : inStore
      ? "price confirmed in store"
      : calculated
        ? `${formatMoney(price)} (calculated by area)`
        : exact
          ? formatMoney(price)
          : `${formatMoney(price)} (fits ${preset.label} frame)`;
  const priceSuffix = priceNote ? `  ·  ${priceNote}` : "";

  // One chart page, always. Small patterns get a normal A4 page.
  // Big patterns get a page sized to the pattern instead of being
  // tiled across many A4 pages (104x104 was 13 pages): the cell
  // stays 7mm and the codes stay vector-crisp, so on a phone you
  // pinch-zoom into the one page like a picture, and a printer
  // can scale it to fit or tile it itself.
  const margin = 10;
  const top = 22;
  const label = 6;
  const landscape = cols > rows;
  const a4W = landscape ? 297 : 210;
  const a4H = landscape ? 210 : 297;
  const a4Cell = Math.min(
    (a4W - margin * 2 - label * 2) / cols,
    (a4H - top - 10 - label * 2) / rows,
  );
  const cell = a4Cell >= 5 ? Math.min(14, a4Cell) : 7;
  const gridW = cols * cell;
  const gridH = rows * cell;

  // Legend strip under the chart, CODE (count) blocks sorted by
  // code, like printed bead patterns. Skipped when there are too
  // many colours to fit it sensibly — the shopping-list page
  // still lists every colour.
  const legendEntries = [...usage].sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { numeric: true }),
  );
  const entryW = 30;
  const entryH = 6.5;
  const perRow = Math.max(1, Math.floor((gridW + label * 2) / entryW));
  const legendRows = Math.ceil(legendEntries.length / perRow);
  const legendH = legendRows <= 8 ? legendRows * (entryH + 1.5) + 4 : 0;

  const pageW = Math.max(a4W, gridW + label * 2 + margin * 2);
  const pageH = Math.max(a4H, top + label * 2 + gridH + legendH + 10);
  const pdf = new jsPDF({
    orientation: pageW > pageH ? "landscape" : "portrait",
    unit: "mm",
    format: [pageW, pageH],
  });
  const ox = margin + label + (pageW - margin * 2 - label * 2 - gridW) / 2;
  const oy = top + label;

  pdf.setTextColor(20);
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(14);
  pdf.text("PixelBead Studio  ·  YOLO Halifax", margin, 12);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  pdf.text(
    `${cols} × ${rows} beads  ·  ${formatCm(beadsToCm(cols))} × ${formatCm(beadsToCm(rows))}  ·  ${beads} beads placed${priceSuffix}`,
    margin,
    18,
  );

  pdf.setFontSize(6);
  pdf.setTextColor(80);
  for (let x = 0; x < cols; x++) {
    pdf.text(String(x + 1), ox + x * cell + cell / 2, oy - 1.6, { align: "center" });
    pdf.text(String(x + 1), ox + x * cell + cell / 2, oy + gridH + 4, { align: "center" });
  }
  for (let y = 0; y < rows; y++) {
    pdf.text(String(y + 1), ox - 1.6, oy + y * cell + cell / 2 + 1, { align: "right" });
    pdf.text(String(y + 1), ox + gridW + 1.6, oy + y * cell + cell / 2 + 1, { align: "left" });
  }

  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const code = grid[y][x];
      if (!code) continue; // empty stays white; lines drawn below
      const px = ox + x * cell;
      const py = oy + y * cell;
      const hex = fillFromCode(pdf, code);
      pdf.rect(px, py, cell, cell, "F");
      pdf.setTextColor(contrastText(hex) === "#ffffff" ? 255 : 17);
      pdf.setFont("helvetica", "bold");
      // Font size is in points, cell is in mm: 1pt = 0.353mm, so
      // a code filling ~40% of the cell height needs
      // cell * 0.4 / 0.353 ≈ cell * 1.15 points. The old
      // cell * 0.4 treated mm as points and printed the codes at
      // a third of the intended size — the customer complaint.
      const fs = Math.max(4, Math.min(9, cell * 1.15));
      pdf.setFontSize(fs);
      pdf.text(code, px + cell / 2, py + cell / 2 + fs * 0.12, { align: "center" });
    }
  }

  // Minor lines light grey, orange major lines every 5 cells.
  pdf.setDrawColor(220);
  pdf.setLineWidth(0.1);
  for (let x = 0; x <= cols; x++) pdf.line(ox + x * cell, oy, ox + x * cell, oy + gridH);
  for (let y = 0; y <= rows; y++) pdf.line(ox, oy + y * cell, ox + gridW, oy + y * cell);
  pdf.setDrawColor(245, 158, 11);
  pdf.setLineWidth(0.35);
  for (let x = 0; x <= cols; x += 5) pdf.line(ox + x * cell, oy, ox + x * cell, oy + gridH);
  for (let y = 0; y <= rows; y += 5) pdf.line(ox, oy + y * cell, ox + gridW, oy + y * cell);
  pdf.rect(ox, oy, gridW, gridH, "S");

  if (legendH > 0) {
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(7.5);
    legendEntries.forEach(([code, n], i) => {
      const lx = ox - label + (i % perRow) * entryW;
      const ly = oy + gridH + label + 2 + Math.floor(i / perRow) * (entryH + 1.5);
      const hex = fillFromCode(pdf, code);
      pdf.setDrawColor(200);
      pdf.setLineWidth(0.2);
      pdf.roundedRect(lx, ly, entryW - 2, entryH, 1.2, 1.2, "FD");
      pdf.setTextColor(contrastText(hex) === "#ffffff" ? 255 : 17);
      pdf.text(`${code} (${n})`, lx + (entryW - 2) / 2, ly + entryH / 2 + 0.9, { align: "center" });
    });
  }

  pdf.addPage("a4", "portrait");
  const listH = 297;
  pdf.setTextColor(20);
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(14);
  pdf.text("Bead shopping list", margin, 14);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  pdf.text(
    `${usage.length} colors  ·  ${beads} beads  ·  extra 10% included${priceSuffix}`,
    margin,
    20,
  );

  // Table columns: swatch, code, beads, share, buy (with spare).
  const tableX = margin;
  const tableW = 190;
  const colCode = tableX + 12;
  const colBeads = tableX + 70;
  const colShare = tableX + 105;
  const colBuy = tableX + 140;
  const rowH = 8;
  let y = 26;

  const tableHeader = () => {
    pdf.setFillColor(255, 107, 157);
    pdf.rect(tableX, y - 5.5, tableW, 8, "F");
    pdf.setTextColor(255);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(9.5);
    pdf.text("Colour", colCode, y);
    pdf.text("Beads", colBeads, y, { align: "right" });
    pdf.text("Share", colShare, y, { align: "right" });
    pdf.text("Buy (+10%)", colBuy, y, { align: "right" });
    pdf.setTextColor(20);
    pdf.setFont("helvetica", "normal");
    y += rowH;
  };
  tableHeader();

  usage.forEach(([code, n], i) => {
    if (y > listH - 18) {
      pdf.addPage("a4", "portrait");
      y = 20;
      tableHeader();
    }
    if (i % 2 === 1) {
      pdf.setFillColor(250, 243, 238);
      pdf.rect(tableX, y - 5.5, tableW, rowH, "F");
    }
    fillFromCode(pdf, code);
    pdf.setDrawColor(190);
    pdf.setLineWidth(0.2);
    pdf.roundedRect(tableX + 2, y - 4.5, 7, 6, 1, 1, "FD");
    pdf.setFontSize(10);
    pdf.setFont("helvetica", "bold");
    pdf.text(code, colCode, y);
    pdf.setFont("helvetica", "normal");
    pdf.text(String(n), colBeads, y, { align: "right" });
    pdf.text(`${((n / Math.max(1, beads)) * 100).toFixed(1)}%`, colShare, y, {
      align: "right",
    });
    pdf.text(String(Math.ceil(n * 1.1)), colBuy, y, { align: "right" });
    y += rowH;
  });

  pdf.setDrawColor(220);
  pdf.setLineWidth(0.3);
  pdf.line(tableX, y - 5.5, tableX + tableW, y - 5.5);
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(10);
  pdf.text(`Total: ${usage.length} colors · ${beads} beads${priceSuffix}`, margin, y + 4);

  pdf.save(filename);
}
