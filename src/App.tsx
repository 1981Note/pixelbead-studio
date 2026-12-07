import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  detectGridSize,
  filledCount,
  processImage,
  processPixelImage,
  type Grid,
  type PixelBox,
} from "./lib/process";
import { loadImageFile, makePixelSampleImage, makeSampleImage, waitForImage } from "./lib/sample";

type Tool = "view" | "paint" | "erase" | "pick";

export default function App() {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);
  // photo = a normal photo, converted to beads.
  // pixel = a downloaded pixel picture (with grid lines or without):
  // each cell is read from its centre, so grid lines are ignored.
  const [mode, setMode] = useState<"photo" | "pixel">("photo");
  const [detectNote, setDetectNote] = useState("");
  // Which mode the current picture was actually loaded with.
  // Switching modes must NOT reprocess the same picture: a smooth
  // photo run through Pixel mode gives a different, worse result,
  // because there are no cells to read. The mode only applies to
  // the next upload (or the sample for that mode).
  const [loadedMode, setLoadedMode] = useState<"photo" | "pixel" | null>(null);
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

  // Pixel-image mode: no denoise / simplify / palette work, just
  // read each cell's centre colour and match it to a MARD code.
  // box is the detected grid area (it may start inside a border
  // frame, not at 0,0 — see process.ts). It is kept in a ref so
  // manual Width/Height tweaks keep the same alignment.
  const pixelBoxRef = useRef<PixelBox | null>(null);
  // Box version: bumped whenever the red grid box is dragged, so
  // the overlay redraws with the new box.
  const [, setBoxVersion] = useState(0);
  // Grid nudge: for blurry downloaded pictures the auto-detector
  // can be half a cell off, and no detector can be perfect on a
  // blurry image — the cell edges just aren't in the picture any
  // more. So the user lines the grid up by eye: the overlay below
  // draws the grid on the original, and these offsets shift it
  // left/right/up/down until the red lines sit on the picture's
  // own cell edges. Then the conversion reads the right cells.
  const [offsetX, setOffsetX] = useState(0);
  const [offsetY, setOffsetY] = useState(0);
  // Grid stretch: the red grid's spacing can be a hair off even
  // when its left edge lines up — each cell is a fraction of a
  // pixel too wide/narrow, and by the right side the lines are
  // several pixels out. Nudging the whole grid left/right can't
  // fix that: the left would be right and the right would be
  // wrong, or vice versa. Stretching the box does: it changes the
  // spacing itself, so the left stays put and the right comes in.
  const [stretchX, setStretchX] = useState(0);
  const [stretchY, setStretchY] = useState(0);
  const [showOverlay, setShowOverlay] = useState(true);
  const [overlayEnlarged, setOverlayEnlarged] = useState(false);
  const shiftedBox = useCallback((): PixelBox | null => {
    const b = pixelBoxRef.current;
    if (!b) return null;
    return { x0: b.x0 + offsetX, y0: b.y0 + offsetY, x1: b.x1 + offsetX + stretchX, y1: b.y1 + offsetY + stretchY };
  }, [offsetX, offsetY, stretchX, stretchY]);
  const runPixel = useCallback(async (img: HTMLImageElement, w: number, h: number, box?: PixelBox | null) => {
    setBusy(true);
    await new Promise((r) => setTimeout(r, 20));
    try {
      const next = processPixelImage(img, w, h, box ?? pixelBoxRef.current);
      setBaseGrid(next);
      setEdits({});
      setHistory([]);
      setSelected(null);
    } finally {
      setBusy(false);
    }
  }, []);

  function autoDetect(img: HTMLImageElement) {
    const found = detectGridSize(img);
    setOffsetX(0);
    setOffsetY(0);
    setStretchX(0);
    setStretchY(0);
    if (found) {
      pixelBoxRef.current = found.box;
      setWidth(found.cols);
      setHeight(found.rows);
      setDetectNote(`Detected ${found.cols}×${found.rows} — check it looks right, adjust below if it doesn't.`);
      return found;
    }
    // No clear period (no grid lines, flat background like the
    // sushi on blue): there is still a box to drag — the whole
    // picture. If we left it null, the red frame had nothing to
    // grab and couldn't be moved at all, which is exactly what
    // happened with the sushi. Count the cells across the top and
    // set Width / Height by hand, then drag the corners.
    pixelBoxRef.current = { x0: 0, y0: 0, x1: img.naturalWidth, y1: img.naturalHeight };
    setDetectNote("Couldn't detect the grid size — count the cells across the top and set Width / Height below, then drag the red corners.");
    return null;
  }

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
    setLoadedMode(mode);
    if (mode === "pixel") {
      // Pixel pictures: try to count the grid for the customer,
      // then read the cells. If detection is off by a cell or two,
      // the preview will look shifted and they can fix Width/Height.
      const found = autoDetect(img);
      const w = found ? found.cols : width;
      const h = found ? found.rows : height;
      await runPixel(img, w, h);
      return;
    }
    let w = width;
    let h = height;
    if (lockRatio) {
      h = clampSize(Math.round(w / ratioRef.current));
      setHeight(h);
    }
    await runProcess(img, w, h);
  }

  async function applySample() {
    if (mode === "pixel") {
      const { img, cols, rows } = makePixelSampleImage();
      await waitForImage(img);
      ratioRef.current = 1;
      setImage(img);
      setImageSrc(img.src);
      setLoadedMode("pixel");
      pixelBoxRef.current = null;
      setWidth(cols);
      setHeight(rows);
      setDetectNote(`Pixel sample is ${cols}×${rows}.`);
      await runPixel(img, cols, rows, null);
      return;
    }
    const img = makeSampleImage();
    await waitForImage(img);
    ratioRef.current = 1;
    setImage(img);
    setImageSrc(img.src);
    setLoadedMode("photo");
    setWidth(25);
    setHeight(25);
    await runProcess(img, 25, 25);
  }

  function reprocess(w: number, h: number) {
    if (!image) return;
    // Don't run Pixel mode on a picture that was loaded as a photo.
    if (mode === "pixel" && loadedMode !== "pixel") return;
    if (mode === "pixel") void runPixel(image, w, h, shiftedBox());
    else void runProcess(image, w, h);
  }

  function onBoxChange(box: PixelBox, commit: boolean) {
    pixelBoxRef.current = box;
    setOffsetX(0);
    setOffsetY(0);
    setStretchX(0);
    setStretchY(0);
    setBoxVersion((v) => v + 1);
    if (commit && image) void runPixel(image, width, height, box);
  }

  function nudge(dx: number, dy: number) {
    if (!image) return;
    const nx = offsetX + dx;
    const ny = offsetY + dy;
    setOffsetX(nx);
    setOffsetY(ny);
    const b = pixelBoxRef.current;
    if (!b) return;
    void runPixel(image, width, height, { x0: b.x0 + nx, y0: b.y0 + ny, x1: b.x1 + nx + stretchX, y1: b.y1 + ny + stretchY });
  }

  function stretch(dx: number, dy: number) {
    if (!image) return;
    const nx = stretchX + dx;
    const ny = stretchY + dy;
    setStretchX(nx);
    setStretchY(ny);
    const b = pixelBoxRef.current;
    if (!b) return;
    void runPixel(image, width, height, { x0: b.x0 + offsetX, y0: b.y0 + offsetY, x1: b.x1 + offsetX + nx, y1: b.y1 + offsetY + ny });
  }

  function changeWidth(next: number) {
    const w = clampSize(next);
    setWidth(w);
    if (lockRatio) {
      const h = clampSize(Math.round(w / ratioRef.current));
      setHeight(h);
      reprocess(w, h);
    } else if (image) {
      reprocess(w, height);
    }
  }

  function changeHeight(next: number) {
    const h = clampSize(next);
    setHeight(h);
    if (lockRatio) {
      const w = clampSize(Math.round(h * ratioRef.current));
      setWidth(w);
      reprocess(w, h);
    } else if (image) {
      reprocess(width, h);
    }
  }

  function applyPreset(size: number) {
    setWidth(size);
    setHeight(size);
    reprocess(size, size);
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
    // Pick: tap a cell to take its colour as the paint colour,
    // then it switches back to Paint so you can use it right away.
    // Empty cells have no colour to pick.
    if (tool === "pick") {
      const code = grid[y][x];
      if (code) {
        setPaintCode(code);
        setTool("paint");
      }
      return;
    }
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
          <strong>{mode === "pixel" ? "Drop a pixel picture here, or tap to upload" : "Drop a photo here, or tap to upload"}</strong>
          <span>JPG, PNG, or WebP · processed only on this device</span>
        </div>
        <button className="ghost" type="button" onClick={() => void applySample()}>
          {mode === "pixel" ? "Try a pixel sample" : "Try a sample picture"}
        </button>
      </section>

      <section className="layout">
        <aside className="controls">
          <h2>What are you uploading?</h2>
          <div className="seg">
            <button
              type="button"
              className={mode === "photo" ? "on" : ""}
              onClick={() => {
                setMode("photo");
                setDetectNote("");
              }}
            >
              Photo
            </button>
            <button
              type="button"
              className={mode === "pixel" ? "on" : ""}
              onClick={() => {
                setMode("pixel");
                setDetectNote("");
              }}
            >
              Pixel picture
            </button>
          </div>
          <p className="hint">
            {mode === "photo"
              ? "A normal photo — we turn it into beads."
              : "A downloaded pixel picture, with grid lines or without. We read the centre of each cell, so grid lines are ignored."}
          </p>
          {mode === "pixel" && image && loadedMode === "photo" && (
            <p className="hint">
              This picture was uploaded as a photo. Pixel mode only works on pixel pictures — upload one, or try the pixel sample below.
            </p>
          )}

          <h2>{mode === "pixel" ? "Grid size" : "Bead size"}</h2>
          {mode === "pixel" ? (
            <p className="hint">
              This is the picture&apos;s own grid, not a kit size — count
              the cells across the top of the picture and type that
              number. One MARD bead is {BEAD_MM} mm.
            </p>
          ) : (
            <p className="hint">
              These numbers are bead counts, not centimetres. One MARD bead is {BEAD_MM} mm.
            </p>
          )}
          {mode === "photo" && (
            <>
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
            </>
          )}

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

          {mode === "pixel" ? (
            <>
              <h2>Pixel picture</h2>
              <p className="hint">
                Grid size is counted when you upload. If the preview looks
                shifted or doubled, change Width / Height above until it lines up —
                count the cells across the top of the picture (this panda
                sheet prints 1–30 across and 1–37 down, so set 30 × 37),
                then drag the red corners in the preview below to the
                picture&apos;s own corners. Manual matching beats auto-detect
                on small-grid pictures like this one.
              </p>
              {detectNote && <p className="hint">{detectNote}</p>}
              <button
                type="button"
                className="ghost"
                disabled={!image}
                onClick={() => {
                  if (!image) return;
                  const found = autoDetect(image);
                  const w = found ? found.cols : width;
                  const h = found ? found.rows : height;
                  void runPixel(image, w, h);
                }}
              >
                Auto-detect grid size
              </button>
              <p className="hint">
                If the grid is half a cell off, the lines on the right side
                vanish. Nudge it until the red lines in the preview below
                sit on the picture&apos;s own cell edges.
              </p>
              <div className="seg">
                <button type="button" disabled={!image} onClick={() => nudge(-1, 0)}>←</button>
                <button type="button" disabled={!image} onClick={() => nudge(1, 0)}>→</button>
                <button type="button" disabled={!image} onClick={() => nudge(0, -1)}>↑</button>
                <button type="button" disabled={!image} onClick={() => nudge(0, 1)}>↓</button>
                <button
                  type="button"
                  disabled={!image || (offsetX === 0 && offsetY === 0 && stretchX === 0 && stretchY === 0)}
                  onClick={() => {
                    setOffsetX(0);
                    setOffsetY(0);
                    setStretchX(0);
                    setStretchY(0);
                    if (image) void runPixel(image, width, height, pixelBoxRef.current);
                  }}
                >
                  Reset
                </button>
              </div>
              <p className="hint">
                Offset {offsetX}, {offsetY} px — each tap moves the grid one pixel.
              </p>
              <p className="hint">
                Left lines up but right drifts further? That is the spacing,
                not the position: each cell is a fraction too wide/narrow,
                and it adds up across the picture. Stretch the grid until
                the right side lines up too — left stays where it was.
              </p>
              <div className="seg">
                <button type="button" disabled={!image} onClick={() => stretch(-3, 0)}>Narrower</button>
                <button type="button" disabled={!image} onClick={() => stretch(3, 0)}>Wider</button>
                <button type="button" disabled={!image} onClick={() => stretch(0, -3)}>Shorter</button>
                <button type="button" disabled={!image} onClick={() => stretch(0, 3)}>Taller</button>
              </div>
              <p className="hint">
                Stretch {stretchX}, {stretchY} px — each tap changes the grid size by 3 px.
              </p>
              <label className="switch">
                <input type="checkbox" checked={showOverlay} onChange={(e) => setShowOverlay(e.target.checked)} />
                Show grid on original
              </label>
            </>
          ) : (
            <>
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
            </>
          )}

          <p className="hint">
            Empty cells are not beads. Total beads can be less than width × height.
          </p>

          <h2>Edit tools</h2>
          <div className="seg">
            {(["view", "paint", "erase", "pick"] as const).map((t) => (
              <button key={t} type="button" className={tool === t ? "on" : ""} onClick={() => setTool(t)}>
                {t === "view" ? "View" : t === "paint" ? "Paint" : t === "erase" ? "Erase" : "Pick"}
              </button>
            ))}
            <button type="button" disabled={history.length === 0} onClick={undo}>
              Undo
            </button>
          </div>
          <p className="hint">View is the default — tap a cell to see its code. Tap Paint to edit, so scrolling won&apos;t paint by accident. Pick takes a colour from the pattern: tap Pick, then tap any cell, and that cell&apos;s colour becomes your paint colour. Undo takes back one stroke.</p>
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
            {filteredColors.map((c) => (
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

          {mode === "pixel" && image && showOverlay && (
            <figure>
              <div className="figure-head">
                <figcaption>Grid check — red lines should sit on the picture&apos;s cell edges</figcaption>
                <button
                  type="button"
                  className="ghost enlarge-btn"
                  onClick={() => setOverlayEnlarged(true)}
                >
                  Enlarge
                </button>
              </div>
              <GridOverlay
                image={image}
                cols={width}
                rows={height}
                box={shiftedBox()}
                onBoxChange={onBoxChange}
              />
              <p className="hint">
                Drag the red corners to the picture&apos;s own corners — like
                画像素. Count the cells across the top first and set Width /
                Height to that number, then drag the corners until the red
                lines sit on the picture&apos;s cell edges. The pattern below
                updates when you let go.
              </p>
            </figure>
          )}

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
      {overlayEnlarged && image && (
        <div className="enlarge-overlay" role="dialog" aria-label="Enlarged grid check">
          <div className="enlarge-bar">
            <span>Grid check · {width}×{height}</span>
            <button type="button" className="enlarge-close" onClick={() => setOverlayEnlarged(false)}>
              Close ×
            </button>
          </div>
          <div className="enlarge-scroll">
            <GridOverlay
              image={image}
              cols={width}
              rows={height}
              box={shiftedBox()}
              maxWidth={1100}
              onBoxChange={onBoxChange}
            />
          </div>
        </div>
      )}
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
      {/* Mobile paint bar: sticks to the bottom of the screen so
          the paint colour is always in reach while the pattern is
          up top — no more scrolling down to the swatches and back
          up to paint. Colours already in the pattern come first,
          then the rest of the MARD colours. Desktop keeps the
          side-by-side layout, so the bar is mobile-only. */}
      {grid && (
        <div className="paintbar">
          <div className="paintbar-top">
            <span
              className="paintbar-current"
              style={{
                background: MARD_COLORS.find((c) => c.code === paintCode)?.hex ?? "#fff",
                color: contrastText(MARD_COLORS.find((c) => c.code === paintCode)?.hex ?? "#fff"),
              }}
            >
              {paintCode}
            </span>
            <div className="seg paintbar-seg">
              {(["view", "paint", "erase", "pick"] as const).map((t) => (
                <button key={t} type="button" className={tool === t ? "on" : ""} onClick={() => setTool(t)}>
                  {t === "view" ? "View" : t === "paint" ? "Paint" : t === "erase" ? "Erase" : "Pick"}
                </button>
              ))}
            </div>
          </div>
          <div className="paintbar-strip">
            {usage.map((u) => (
              <button
                key={u.code}
                type="button"
                className={paintCode === u.code ? "swatch on" : "swatch"}
                style={{ background: u.color?.hex, color: contrastText(u.color?.hex ?? "#fff") }}
                onClick={() => {
                  setPaintCode(u.code);
                  setTool("paint");
                }}
                title={`${u.code} · ${u.n} beads`}
              >
                {u.code}
              </button>
            ))}
            <span className="paintbar-div" />
            {filteredColors
              .filter((c) => !usage.some((u) => u.code === c.code))
              .map((c) => (
                <button
                  key={c.code}
                  type="button"
                  className={paintCode === c.code ? "swatch on" : "swatch"}
                  style={{ background: c.hex, color: contrastText(c.hex) }}
                  onClick={() => {
                    setPaintCode(c.code);
                    setTool("paint");
                  }}
                  title={c.code}
                >
                  {c.code}
                </button>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}

// Grid check overlay: draws the original picture with the detected
// grid in red on top, so the user can see at a glance whether the
// grid lines sit on the picture's own cell edges. The four red
// corners are draggable — like 画像素, drag them to the picture's
// own corners and the grid snaps to the picture. Dragging inside
// the box moves the whole box. On release, the pattern below is
// re-converted from the new box.
function GridOverlay({
  image,
  cols,
  rows,
  box,
  maxWidth = 520,
  onBoxChange,
}: {
  image: HTMLImageElement;
  cols: number;
  rows: number;
  box: PixelBox | null;
  maxWidth?: number;
  onBoxChange?: (box: PixelBox, commit: boolean) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ mode: "tl" | "tr" | "bl" | "br" | "move" | "top" | "bottom" | "left" | "right"; startX: number; startY: number; box: PixelBox } | null>(null);
  const boxRef = useRef<PixelBox | null>(box);
  // No box yet (auto-detect found nothing, or the pixel sample):
  // the box is the whole picture, and it must still be draggable.
  // A null box used to make the frame ungrabbable — the sushi
  // picture has no grid lines, so detect fails, and the red frame
  // couldn't be moved at all.
  const effectiveBox: PixelBox = box ?? { x0: 0, y0: 0, x1: image.naturalWidth, y1: image.naturalHeight };
  boxRef.current = effectiveBox;

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const scale = Math.min(1, maxWidth / image.naturalWidth);
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const b = boxRef.current!;
    const bx0 = b.x0 * scale;
    const by0 = b.y0 * scale;
    const bx1 = b.x1 * scale;
    const by1 = b.y1 * scale;
    ctx.strokeStyle = "rgba(255, 43, 92, 0.85)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i <= cols; i++) {
      const x = bx0 + ((bx1 - bx0) * i) / cols;
      ctx.moveTo(x, by0);
      ctx.lineTo(x, by1);
    }
    for (let j = 0; j <= rows; j++) {
      const y = by0 + ((by1 - by0) * j) / rows;
      ctx.moveTo(bx0, y);
      ctx.lineTo(bx1, y);
    }
    ctx.stroke();
    ctx.strokeStyle = "rgba(255, 43, 92, 1)";
    ctx.lineWidth = 2;
    ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
    // Draggable corner handles — big enough for a finger on a
    // phone (12px on the canvas, not 7).
    for (const [cx, cy] of [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]]) {
      ctx.beginPath();
      ctx.arc(cx, cy, 12, 0, Math.PI * 2);
      ctx.fillStyle = "#ff2b5c";
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#fff";
      ctx.stroke();
    }
  }, [image, cols, rows, maxWidth]);

  useEffect(() => {
    draw();
  }, [draw, box]);

  function toImageCoords(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scale = image.naturalWidth / rect.width;
    return {
      x: (e.clientX - rect.left) * scale,
      y: (e.clientY - rect.top) * scale,
      screenScale: rect.width / canvas.width,
    };
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    const b = boxRef.current;
    if (!b || !onBoxChange) return;
    const p = toImageCoords(e);
    // Grab area is 28 screen pixels — a finger is ~40px wide, and
    // the old 14px target was nearly impossible to hit on a phone.
    const hit = 28 / p.screenScale;
    const near = (x: number, y: number) => Math.abs(p.x - x) < hit && Math.abs(p.y - y) < hit;
    const nearX = (x: number) => Math.abs(p.x - x) < hit;
    const nearY = (y: number) => Math.abs(p.y - y) < hit;
    const insideX = p.x > b.x0 + hit && p.x < b.x1 - hit;
    const insideY = p.y > b.y0 + hit && p.y < b.y1 - hit;
    let mode: "tl" | "tr" | "bl" | "br" | "move" | "top" | "bottom" | "left" | "right" | null = null;
    if (near(b.x0, b.y0)) mode = "tl";
    else if (near(b.x1, b.y0)) mode = "tr";
    else if (near(b.x0, b.y1)) mode = "bl";
    else if (near(b.x1, b.y1)) mode = "br";
    // Edges are grabbable too — much more area than four corners.
    else if (nearY(b.y0) && insideX) mode = "top";
    else if (nearY(b.y1) && insideX) mode = "bottom";
    else if (nearX(b.x0) && insideY) mode = "left";
    else if (nearX(b.x1) && insideY) mode = "right";
    else if (p.x > b.x0 && p.x < b.x1 && p.y > b.y0 && p.y < b.y1) mode = "move";
    if (!mode) return;
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { mode, startX: p.x, startY: p.y, box: { ...b } };
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    const drag = dragRef.current;
    if (!drag || !onBoxChange) return;
    const p = toImageCoords(e);
    const dx = p.x - drag.startX;
    const dy = p.y - drag.startY;
    const b = drag.box;
    let next: PixelBox;
    if (drag.mode === "move") {
      next = { x0: b.x0 + dx, y0: b.y0 + dy, x1: b.x1 + dx, y1: b.y1 + dy };
    } else {
      next = { ...b };
      if (drag.mode === "tl" || drag.mode === "bl" || drag.mode === "left") next.x0 = Math.min(b.x0 + dx, b.x1 - 10);
      if (drag.mode === "tr" || drag.mode === "br" || drag.mode === "right") next.x1 = Math.max(b.x1 + dx, b.x0 + 10);
      if (drag.mode === "tl" || drag.mode === "tr" || drag.mode === "top") next.y0 = Math.min(b.y0 + dy, b.y1 - 10);
      if (drag.mode === "bl" || drag.mode === "br" || drag.mode === "bottom") next.y1 = Math.max(b.y1 + dy, b.y0 + 10);
    }
    boxRef.current = next;
    draw();
    onBoxChange(next, false);
  }

  function onPointerUp() {
    const drag = dragRef.current;
    if (!drag || !onBoxChange) return;
    dragRef.current = null;
    const b = boxRef.current;
    if (b) onBoxChange(b, true);
  }

  return (
    <canvas
      ref={canvasRef}
      style={{ maxWidth: "100%", height: "auto", borderRadius: 12, touchAction: "none", cursor: onBoxChange ? "grab" : "default" }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    />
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
