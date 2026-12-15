import { useEffect, useRef, useState, type PointerEvent } from "react";
import { contrastText, getPrepared } from "../lib/color";
import type { Grid } from "../lib/process";

type Props = {
  grid: Grid;
  zoom: number;
  showGrid: boolean;
  showCoords: boolean;
  showCodes: boolean;
  selected: { x: number; y: number } | null;
  tool: "view" | "paint" | "erase";
  // fitWidth=true (default): shrink cells so the whole pattern fits
  // its column. fitWidth=false: keep the real cell size and let the
  // container scroll — used by the enlarged full-screen view, where
  // shrinking would defeat the point of zooming in.
  fitWidth?: boolean;
  onCell: (x: number, y: number, dragging: boolean) => void;
};

export function PixelGrid({
  grid,
  zoom,
  showGrid,
  showCoords,
  showCodes,
  selected,
  tool,
  fitWidth = true,
  onCell,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const rows = grid.length;
  const cols = grid[0]?.length ?? 0;
  // Responsive fix: the old code always used cell = 14 * zoom.
  // At 45x45 with zoom 1.4 that is 45 * 20 = 900px wide, wider than
  // the ~400px column it sits in, so it overflowed and looked huge.
  // Now we measure the real container width and shrink the cell
  // so the whole pattern always fits. Zoom still works, it just
  // cannot grow past the container. Minimum 6px per cell so codes
  // stay usable on small screens.
  const [wrapWidth, setWrapWidth] = useState(0);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      setWrapWidth(entries[0].contentRect.width);
    });
    ro.observe(el);
    setWrapWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const desiredCell = Math.round(14 * zoom);
  const labelBase = showCoords ? 20 : 0;
  const maxCell =
    fitWidth && wrapWidth > 0 && cols > 0
      ? Math.max(6, Math.floor((wrapWidth - labelBase) / cols))
      : desiredCell;
  // At the default zoom the pattern shrinks to fit its column.
  // Zooming in past default (slider or Ctrl+wheel) means the user
  // wants bigger cells, so stop capping and let the container
  // scroll instead — otherwise zoom does nothing on big patterns.
  const zoomedIn = zoom > 1.4;
  const cell = fitWidth && !zoomedIn ? Math.min(desiredCell, maxCell) : desiredCell;
  const label = showCoords ? Math.max(16, Math.round(cell * 0.72)) : 0;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !rows || !cols) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = label + cols * cell;
    const h = label + rows * cell;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    // Second safety net: even if the JS width is a little too big,
    // CSS shrinks the canvas to its container (height scales with it).
    // cellFromEvent() already converts clicks using getBoundingClientRect(),
    // so tapping / painting still lands on the right cell after shrinking.
    // In the enlarged view (fitWidth=false) don't cap it — the whole
    // point is to let cells grow past the screen and scroll.
    canvas.style.maxWidth = fitWidth && !zoomedIn ? "100%" : "none";
    canvas.style.height = "auto";
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#f4f1ea";
    ctx.fillRect(0, 0, w, h);

    if (showCoords) {
      ctx.fillStyle = "#6b6458";
      ctx.font = `600 ${Math.max(8, cell * 0.32)}px "IBM Plex Sans", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (let x = 0; x < cols; x++) {
        ctx.fillText(String(x + 1), label + x * cell + cell / 2, label / 2);
      }
      for (let y = 0; y < rows; y++) {
        ctx.fillText(String(y + 1), label / 2, label + y * cell + cell / 2);
      }
    }

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const code = grid[y][x];
        const px = label + x * cell;
        const py = label + y * cell;
        if (!code) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(px, py, cell, cell);
          continue;
        }
        const color = getPrepared(code);
        ctx.fillStyle = color?.hex ?? "#ddd";
        ctx.fillRect(px, py, cell, cell);
        if (showCodes && cell >= 12) {
          ctx.fillStyle = contrastText(color?.hex ?? "#888");
          ctx.font = `700 ${Math.max(7, cell * (code.length > 3 ? 0.32 : 0.38))}px "IBM Plex Sans", sans-serif`;
          ctx.fillText(code, px + cell / 2, py + cell / 2);
        }
      }
    }

    if (showGrid) {
      // Minor lines light, orange major lines every 5 cells —
      // same as the exported chart, so counting is easy.
      ctx.strokeStyle = "rgba(28, 22, 16, 0.16)";
      ctx.lineWidth = 1;
      for (let x = 0; x <= cols; x++) {
        ctx.beginPath();
        ctx.moveTo(label + x * cell + 0.5, label);
        ctx.lineTo(label + x * cell + 0.5, label + rows * cell);
        ctx.stroke();
      }
      for (let y = 0; y <= rows; y++) {
        ctx.beginPath();
        ctx.moveTo(label, label + y * cell + 0.5);
        ctx.lineTo(label + cols * cell, label + y * cell + 0.5);
        ctx.stroke();
      }
      ctx.strokeStyle = "#f59e0b";
      ctx.lineWidth = 1.5;
      for (let x = 0; x <= cols; x += 5) {
        ctx.beginPath();
        ctx.moveTo(label + x * cell, label);
        ctx.lineTo(label + x * cell, label + rows * cell);
        ctx.stroke();
      }
      for (let y = 0; y <= rows; y += 5) {
        ctx.beginPath();
        ctx.moveTo(label, label + y * cell);
        ctx.lineTo(label + cols * cell, label + y * cell);
        ctx.stroke();
      }
      ctx.strokeRect(label, label, cols * cell, rows * cell);
    }

    if (selected) {
      ctx.strokeStyle = "#111";
      ctx.lineWidth = 2;
      ctx.strokeRect(
        label + selected.x * cell + 1,
        label + selected.y * cell + 1,
        cell - 2,
        cell - 2,
      );
    }
  }, [grid, zoom, showGrid, showCoords, showCodes, selected, cell, label, rows, cols, wrapWidth, fitWidth]);

  function cellFromEvent(e: PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const w = label + cols * cell;
    const h = label + rows * cell;
    const x = ((e.clientX - rect.left) * w) / rect.width;
    const y = ((e.clientY - rect.top) * h) / rect.height;
    const cx = Math.floor((x - label) / cell);
    const cy = Math.floor((y - label) / cell);
    if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return null;
    return { x: cx, y: cy };
  }

  return (
    <div className="grid-scroll" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className={`pixel-canvas tool-${tool}`}
        onPointerDown={(e) => {
          // Only Paint / Erase capture the pointer: in View
          // the finger needs to scroll the page, not start a stroke.
          if (tool === "paint" || tool === "erase") {
            (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
          }
          const c = cellFromEvent(e);
          if (c) onCell(c.x, c.y, false);
        }}
        onPointerMove={(e) => {
          if (tool === "view") return;
          if (e.buttons !== 1) return;
          const c = cellFromEvent(e);
          if (c) onCell(c.x, c.y, true);
        }}
      />
    </div>
  );
}
