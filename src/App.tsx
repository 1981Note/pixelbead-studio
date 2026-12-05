import { useCallback, useMemo, useRef, useState } from "react";
import { PixelGrid } from "./components/PixelGrid";
import { MARD_COLORS } from "./data/mardColors";
import { contrastText, getPrepared } from "./lib/color";
import { downloadPdf, downloadPng } from "./lib/export";
import {
  BEAD_MM,
  clampSize,
  formatCm,
  formatMoney,
  MAX_SIZE,
  MIN_SIZE,
  nearestPreset,
  PRESETS,
  beadsToCm,
} from "./lib/pricing";
import {
  cloneGrid,
  countBeads,
  filledCount,
  processImage,
  type Grid,
} from "./lib/process";
import { loadImageFile, makeSampleImage, waitForImage } from "./lib/sample";

type Tool = "view" | "paint" | "erase";

export default function App() {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const [width, setWidth] = useState(25);
  const [height, setHeight] = useState(25);
  const [lockRatio, setLockRatio] = useState(true);
  // v4 fidelity defaults: no blur by default, light simplify so close
  // shades survive, and 40 colours instead of 24 so small accent
  // colours (eyes, blush, a red dot) don't get merged away.
  const [denoise, setDenoise] = useState(false);
  const [simplify, setSimplify] = useState(20);
  const [maxColors, setMaxColors] = useState(40);
  const [baseGrid, setBaseGrid] = useState<Grid | null>(null);
  const [edits, setEdits] = useState<Record<string, string | null>>({});
  // Undo history: one entry = the whole edits map before one stroke.
  // A drag stroke pushes only once (on pointer-down), so one Undo
  // takes back a whole stroke, not just one cell.
  const [history, setHistory] = useState<Record<string, string | null>[]>([]);
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState(1.4);
  const [showGrid, setShowGrid] = useState(true);
  const [showCoords, setShowCoords] = useState(true);
  const [showCodes, setShowCodes] = useState(true);
  const [tool, setTool] = useState<Tool>("view");
  const [enlarged, setEnlarged] = useState(false);
  const [bigZoom, setBigZoom] = useState(2.4);
  const [paintCode, setPaintCode] = useState("H7");
  const [selected, setSelected] = useState<{ x: number; y: number } | null>(null);
  const [colorQuery, setColorQuery] = useState("");
  const [copied, setCopied] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const ratioRef = useRef(1);

  const runProcess = useCallback(
    async (
      img: HTMLImageElement,
      w: number,
      h: number,
      opts?: { denoise?: boolean; simplify?: number; maxColors?: number },
    ) => {
      setBusy(true);
      await new Promise((r) => setTimeout(r, 20));
      try {
        const next = processImage(img, {
          width: w,
          height: h,
          denoise: opts?.denoise ?? denoise,
          simplify: opts?.simplify ?? simplify,
          maxColors: opts?.maxColors ?? maxColors,
        });
        setBaseGrid(next);
        setEdits({});
        setHistory([]);
        setSelected(null);
      } finally {
        setBusy(false);
      }
    },
    [denoise, simplify, maxColors],
  );

  const grid = useMemo(() => {
    if (!baseGrid) return null;
    const next = cloneGrid(baseGrid);
    for (const [key, value] of Object.entries(edits)) {
      const [x, y] = key.split(",").map(Number);
      if (next[y] && x >= 0 && x < next[y].length) next[y][x] = value;
    }
    return next;
  }, [baseGrid, edits]);

  async function applyFile(file: File) {
    const img = await loadImageFile(file);
    ratioRef.current = img.naturalWidth / img.naturalHeight;
    setImage(img);
    setImageSrc(img.src);
    let w = width;
    let h = height;
    if (lockRatio) {
      h = clampSize(Math.round(w / ratioRef.current));
      setHeight(h);
    }
    await runProcess(img, w, h);
  }

  async function applySample() {
    const img = makeSampleImage();
    await waitForImage(img);
    ratioRef.current = 1;
    setImage(img);
    setImageSrc(img.src);
    setWidth(25);
    setHeight(25);
    await runProcess(img, 25, 25);
  }

  function changeWidth(next: number) {
    const w = clampSize(next);
    setWidth(w);
    if (lockRatio) {
      const h = clampSize(Math.round(w / ratioRef.current));
      setHeight(h);
      if (image) void runProcess(image, w, h);
    } else if (image) {
      void runProcess(image, w, height);
    }
  }

  function changeHeight(next: number) {
    const h = clampSize(next);
    setHeight(h);
    if (lockRatio) {
      const w = clampSize(Math.round(h * ratioRef.current));
      setWidth(w);
      if (image) void runProcess(image, w, h);
    } else if (image) {
      void runProcess(image, width, h);
    }
  }

  function applyPreset(size: number) {
    setWidth(size);
    setHeight(size);
    if (image) void runProcess(image, size, size);
  }

  // One edit = one cell change. dragging=false means a new stroke
  // just started, so save the edits map first; dragging=true means
  // the same stroke is continuing, so don't save again.
  function applyEdit(key: string, value: string | null, dragging: boolean) {
    if (!dragging) {
      setHistory((h) => [...h.slice(-49), edits]);
    }
    setEdits((prev) => ({ ...prev, [key]: value }));
  }

  function undo() {
    if (!history.length) return;
    const last = history[history.length - 1];
    setHistory(history.slice(0, -1));
    setEdits(last);
  }

  function onCell(x: number, y: number, dragging: boolean) {
    if (!grid) return;
    if (!dragging) setSelected({ x, y });
    // View mode is the default: tapping only selects a cell to show
    // its code, dragging does nothing, so scrolling on mobile can't
    // accidentally paint. Paint / Erase only work after tapping them.
    if (tool === "view") return;
    if (tool === "erase") {
      applyEdit(`${x},${y}`, null, dragging);
      return;
    }
    if (tool === "paint") {
      applyEdit(`${x},${y}`, paintCode, dragging);
    }
  }

  const usage = useMemo(() => {
    if (!grid) return [];
    const beads = filledCount(grid);
    return [...countBeads(grid).entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([code, n]) => ({
        code,
        n,
        pct: beads ? (n / beads) * 100 : 0,
        extra: Math.ceil(n * 1.1),
        color: getPrepared(code),
      }));
  }, [grid]);

  const beads = grid ? filledCount(grid) : 0;
  const capacity = width * height;
  const price = nearestPreset(width, height);
  const selectedCode = selected && grid ? grid[selected.y][selected.x] : null;
  const filteredColors = MARD_COLORS.filter((c) =>
    c.code.toLowerCase().includes(colorQuery.trim().toLowerCase()),
  );

  const listText = useMemo(() => {
    if (!grid) return "";
    const lines = usage.map(
      (u) => `${u.code}\t${u.n}\t${u.pct.toFixed(1)}%\tbuy ${u.extra}`,
    );
    lines.push(
      `TOTAL\t${usage.length} colors\t${beads} beads\t${formatMoney(price.price)}${price.exact ? "" : price.calculated ? " (calculated by area)" : " (closest size — confirm in store)"}`,
    );
    return lines.join("\n");
  }, [usage, beads, grid, price]);

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <p className="eyebrow">In-store tool · Halifax</p>
          <h1>PixelBead Studio</h1>
        </div>
        <div className="brand">
          <strong>YOLO</strong>
          <span>handmade beads</span>
        </div>
      </header>

      <section className="panel upload-panel">
        <div
          className={`dropzone ${dragOver ? "over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const file = e.dataTransfer.files[0];
            if (file) void applyFile(file);
          }}
          onClick={() => fileRef.current?.click()}
        >
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void applyFile(file);
              e.target.value = "";
            }}
          />
          <strong>Drop a photo here, or tap to upload</strong>
          <span>JPG, PNG, or WebP · processed only on this device</span>
        </div>
        <button className="ghost" type="button" onClick={() => void applySample()}>
          Try a sample picture
        </button>
      </section>

      <section className="layout">
        <aside className="controls">
          <h2>Bead size</h2>
          <p className="hint">
            These numbers are bead counts, not centimetres. One MARD bead is {BEAD_MM} mm.
          </p>
          <div className="presets">
            {PRESETS.map((p) => (
              <button
                key={p.size}
                type="button"
                className={width === p.size && height === p.size ? "preset on" : "preset"}
                onClick={() => applyPreset(p.size)}
              >
                <b>
                  {p.size}×{p.size}
                </b>
                <small>
                  {p.size * p.size} max beads · {formatCm(beadsToCm(p.size))}
                </small>
                <span>{formatMoney(p.price)}</span>
              </button>
            ))}
          </div>

          <label className="switch">
            <input
              type="checkbox"
              checked={lockRatio}
              onChange={(e) => setLockRatio(e.target.checked)}
            />
            Lock aspect ratio
          </label>

          <SizeField label="Width (beads)" value={width} onChange={changeWidth} />
          <SizeField label="Height (beads)" value={height} onChange={changeHeight} />

          <div className="stat-box">
            <div>
              <span>Canvas</span>
              <b>
                {width} × {height} beads
              </b>
            </div>
            <div>
              <span>Finished size</span>
              <b>
                {formatCm(beadsToCm(width))} × {formatCm(beadsToCm(height))}
              </b>
            </div>
            <div>
              <span>Max cells</span>
              <b>{capacity}</b>
            </div>
            <div>
              <span>Beads placed</span>
              <b>
                {beads} / {capacity}
              </b>
            </div>
            <div>
              <span>Price</span>
              <b>{formatMoney(price.price)}</b>
            </div>
            {!price.exact && (
              <p className="note">
                {price.calculated
                  ? "Bigger than 45×45 — priced by area at the 45×45 rate."
                  : "Closest kit price — confirm in store."}
              </p>
            )}
          </div>

          <h2>Photo simplify</h2>
          <label className="switch">
            <input
              type="checkbox"
              checked={denoise}
              onChange={(e) => {
                setDenoise(e.target.checked);
                if (image) void runProcess(image, width, height, { denoise: e.target.checked });
              }}
            />
            Denoise (blur + median)
          </label>
          <Range
            label={`Simplify ${simplify}`}
            min={0}
            max={100}
            value={simplify}
            onChange={(v) => setSimplify(v)}
            onCommit={(v) => image && void runProcess(image, width, height, { simplify: v })}
          />
          <Range
            label={`Max colors ${maxColors}`}
            min={10}
            max={50}
            value={maxColors}
            onChange={(v) => setMaxColors(v)}
            onCommit={(v) => image && void runProcess(image, width, height, { maxColors: v })}
          />

          <p className="hint">
            Empty cells are not beads. Total beads can be less than width × height.
          </p>

          <h2>Edit tools</h2>
          <div className="seg">
            {(["view", "paint", "erase"] as const).map((t) => (
              <button key={t} type="button" className={tool === t ? "on" : ""} onClick={() => setTool(t)}>
                {t === "view" ? "View" : t === "paint" ? "Paint" : "Erase"}
              </button>
            ))}
            <button type="button" disabled={history.length === 0} onClick={undo}>
              Undo
            </button>
          </div>
          <p className="hint">View is the default — tap a cell to see its code. Tap Paint to edit, so scrolling won&apos;t paint by accident. Undo takes back one stroke.</p>
          {selected && grid && (
            <p className="hint">
              Cell {selected.x + 1}, {selected.y + 1}: {selectedCode ?? "empty"}
            </p>
          )}
          <input
            className="search"
            placeholder="Find a MARD code"
            value={colorQuery}
            onChange={(e) => setColorQuery(e.target.value)}
          />
          <div className="swatches">
            {filteredColors.slice(0, 80).map((c) => (
              <button
                key={c.code}
                type="button"
                className={paintCode === c.code ? "swatch on" : "swatch"}
                style={{ background: c.hex, color: contrastText(c.hex) }}
                onClick={() => {
                  setPaintCode(c.code);
                  setTool("paint");
                  if (selected) {
                    applyEdit(`${selected.x},${selected.y}`, c.code, false);
                  }
                }}
                title={c.code}
              >
                {c.code}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="ghost"
            onClick={() => {
              if (!selected) return;
              applyEdit(`${selected.x},${selected.y}`, null, false);
            }}
          >
            Clear selected cell
          </button>

          <h2>View</h2>
          <label className="switch">
            <input type="checkbox" checked={showOriginal} onChange={(e) => setShowOriginal(e.target.checked)} />
            Show original (compare with pattern)
          </label>
          <label className="switch">
            <input type="checkbox" checked={showGrid} onChange={(e) => setShowGrid(e.target.checked)} />
            Grid lines
          </label>
          <label className="switch">
            <input type="checkbox" checked={showCoords} onChange={(e) => setShowCoords(e.target.checked)} />
            Row / column numbers
          </label>
          <label className="switch">
            <input type="checkbox" checked={showCodes} onChange={(e) => setShowCodes(e.target.checked)} />
            Color codes on cells
          </label>
          <Range label={`Zoom ${zoom.toFixed(1)}×`} min={8} max={28} value={Math.round(zoom * 10)} onChange={(v) => setZoom(v / 10)} />
        </aside>

        <main className="stage">
          <div className="price-banner">
            <span>
              {width}×{height} beads · {formatCm(beadsToCm(width))} × {formatCm(beadsToCm(height))}
            </span>
            <strong>
              {formatMoney(price.price)}
              {!price.exact && (
                <em>{price.calculated ? " calculated by area" : " closest size — confirm in store"}</em>
              )}
            </strong>
            {busy && <span className="busy">Converting…</span>}
          </div>

          <div className={showOriginal ? "compare" : "compare compare-single"}>
            {showOriginal && (
            <figure>
              <figcaption>Original</figcaption>
              {image ? (
                <div className="orig">
                  <img src={imageSrc ?? image.src} alt="Original upload" />
                </div>
              ) : (
                <div className="empty">Upload a photo to start</div>
              )}
            </figure>
            )}
            <figure>
              <div className="figure-head">
                <figcaption>Bead pattern</figcaption>
                <button
                  type="button"
                  className="ghost enlarge-btn"
                  disabled={!grid}
                  onClick={() => {
                    setBigZoom(2.4);
                    setEnlarged(true);
                  }}
                >
                  Enlarge
                </button>
              </div>
              {grid ? (
                <PixelGrid
                  grid={grid}
                  zoom={zoom}
                  showGrid={showGrid}
                  showCoords={showCoords}
                  showCodes={showCodes}
                  selected={selected}
                  tool={tool}
                  onCell={onCell}
                />
              ) : (
                <div className="empty">Pattern appears here</div>
              )}
            </figure>
          </div>

          <div className="export-row">
            <button
              type="button"
              disabled={!grid}
              onClick={() =>
                grid &&
                downloadPng(grid, { showGrid: true, showCoords: true, showCodes: true }, "pixelbead-pattern.png")
              }
            >
              Download PNG (grid + codes)
            </button>
            <button
              type="button"
              className="ghost"
              disabled={!grid}
              onClick={() =>
                grid &&
                downloadPng(grid, { showGrid: false, showCoords: false, showCodes: false }, "pixelbead-preview.png")
              }
            >
              Download PNG (no grid)
            </button>
            <button
              type="button"
              disabled={!grid}
              onClick={() => grid && void downloadPdf(grid, "pixelbead-chart.pdf")}
            >
              Download PDF chart
            </button>

          </div>

          <section className="list">
            <div className="list-head">
              <h2>Bead shopping list</h2>
              <button
                type="button"
                className="ghost"
                disabled={!grid}
                onClick={async () => {
                  await navigator.clipboard.writeText(listText);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }}
              >
                {copied ? "Copied" : "Copy list"}
              </button>
            </div>
            <p className="hint">
              Counts only filled cells. Extra 10% column is for breakage. Palette: {MARD_COLORS.length} MARD
              standard colors (A–H, M).
            </p>
            {usage.length === 0 ? (
              <p className="hint">No beads yet.</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Color</th>
                      <th>Code</th>
                      <th>Beads</th>
                      <th>%</th>
                      <th>+10%</th>
                    </tr>
                  </thead>
                  <tbody>
                    {usage.map((u) => (
                      <tr key={u.code}>
                        <td>
                          <i className="chip" style={{ background: u.color?.hex }} />
                        </td>
                        <td>{u.code}</td>
                        <td>{u.n}</td>
                        <td>{u.pct.toFixed(1)}%</td>
                        <td>{u.extra}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td colSpan={2}>
                        {usage.length} colors
                      </td>
                      <td>{beads}</td>
                      <td colSpan={2}>
                        {formatMoney(price.price)}
                        {!price.exact && (price.calculated ? " · calculated by area" : " · confirm in store")}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>

        </main>
      </section>


      {/* Full-screen enlarged pattern: codes stay big enough to read
          on a phone. It does NOT shrink to fit the screen — it scrolls
          in both directions, so zooming in actually makes cells bigger. */}
      {enlarged && grid && (
        <div className="enlarge-overlay" role="dialog" aria-label="Enlarged bead pattern">
          <div className="enlarge-bar">
            <span>Bead pattern · {width}×{height}</span>
            <div className="enlarge-zoom">
              <button type="button" onClick={() => setBigZoom((z) => Math.max(1.4, +(z - 0.4).toFixed(1)))}>−</button>
              <b>{bigZoom.toFixed(1)}×</b>
              <button type="button" onClick={() => setBigZoom((z) => Math.min(4, +(z + 0.4).toFixed(1)))}>+</button>
            </div>
            <button type="button" className="enlarge-close" onClick={() => setEnlarged(false)}>
              Close ×
            </button>
          </div>
          <div className="enlarge-scroll">
            <PixelGrid
              grid={grid}
              zoom={bigZoom}
              showGrid={showGrid}
              showCoords={showCoords}
              showCodes={showCodes}
              selected={selected}
              tool="view"
              fitWidth={false}
              onCell={(x, y, dragging) => {
                // Enlarged view never paints, even if Paint was
                // selected in the main view. Tap only selects a cell.
                if (!dragging) setSelected({ x, y });
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}

function SizeField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
}) {
  return (
    <label className="range">
      <span>{label}</span>
      <div className="range-row">
        <input
          type="range"
          min={MIN_SIZE}
          max={MAX_SIZE}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        <input
          type="number"
          min={MIN_SIZE}
          max={MAX_SIZE}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
        />
      </div>
    </label>
  );
}

function Range({
  label,
  min,
  max,
  value,
  onChange,
  onCommit,
}: {
  label: string;
  min: number;
  max: number;
  value: number;
  onChange: (n: number) => void;
  onCommit?: (n: number) => void;
}) {
  return (
    <label className="range">
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        onPointerUp={(e) => onCommit?.(Number((e.target as HTMLInputElement).value))}
      />
    </label>
  );
}
