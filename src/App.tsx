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

type Tool = "view" | "paint" | "erase";

// Subject framing for Photo mode: centre of the frame as fractions
// of the image, plus zoom (1 = largest frame that fits the photo
// at the grid's aspect ratio, the old centre cover-crop).
type CropState = { cx: number; cy: number; zoom: number };
const DEFAULT_CROP: CropState = { cx: 0.5, cy: 0.5, zoom: 1 };

function cropRectFor(
  img: HTMLImageElement,
  cols: number,
  rows: number,
  crop: CropState,
): { x: number; y: number; w: number; h: number } {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const baseW = Math.min(iw, (ih * cols) / rows);
  const baseH = (baseW * rows) / cols;
  const fw = baseW / crop.zoom;
  const fh = baseH / crop.zoom;
  const cx = Math.max(fw / 2 / iw, Math.min(1 - fw / 2 / iw, crop.cx));
  const cy = Math.max(fh / 2 / ih, Math.min(1 - fh / 2 / ih, crop.cy));
  return { x: cx - fw / 2 / iw, y: cy - fh / 2 / ih, w: fw / iw, h: fh / ih };
}

// Autosave: the work in progress (pattern, edits, settings, and
// the uploaded picture) is kept in this browser's localStorage so
// an accidental refresh doesn't lose a half-painted pattern.
// Nothing is sent anywhere — there is no server. On a shared shop
// device the next customer would see the last pattern, so there
// is a Start over button that clears the save completely.
const SAVE_KEY = "pixelbead-studio-save-v1";
const VALID_CODES = new Set(MARD_COLORS.map((c) => c.code));

function validGrid(value: unknown): Grid | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SIZE) return null;
  const cols = Array.isArray(value[0]) ? value[0].length : 0;
  if (cols === 0 || cols > MAX_SIZE) return null;
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== cols) return null;
    for (const cell of row) {
      if (cell !== null && (typeof cell !== "string" || !VALID_CODES.has(cell))) return null;
    }
  }
  return value as Grid;
}

function validEdits(value: unknown, cols: number, rows: number): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  if (!value || typeof value !== "object") return out;
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    const m = /^(\d+),(\d+)$/.exec(key);
    if (!m) continue;
    if (Number(m[1]) >= cols || Number(m[2]) >= rows) continue;
    if (v !== null && (typeof v !== "string" || !VALID_CODES.has(v))) continue;
    out[key] = v as string | null;
  }
  return out;
}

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
  const [crop, setCrop] = useState<CropState>(DEFAULT_CROP);
  const cropRef = useRef<CropState>(DEFAULT_CROP);
  const updateCrop = useCallback((next: CropState) => {
    cropRef.current = next;
    setCrop(next);
  }, []);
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
  const [showPrice, setShowPrice] = useState(true);
  const [tool, setTool] = useState<Tool>("view");
  const [enlarged, setEnlarged] = useState(false);
  const [bigZoom, setBigZoom] = useState(2.4);
  // Pinch-to-zoom + two-finger pan inside the Enlarge overlay, in
  // every tool mode: one finger paints (or pans in View), a second
  // finger turns the gesture into pinch/pan. Handlers run in the
  // capture phase so the second finger never reaches the canvas
  // and paints a stray cell; if it lands within 300ms of the
  // first, the partial stroke the first finger just started is
  // undone, because that was a pinch, not painting. The anchor
  // keeps the pattern point under the fingers in place while the
  // cell size changes.
  const enlargeScrollRef = useRef<HTMLDivElement>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ dist: number; zoom: number; midX: number; midY: number } | null>(null);
  const panRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const anchorRef = useRef<{ ratio: number; midX: number; midY: number; left: number; top: number } | null>(null);
  const firstDownRef = useRef<{ time: number; historyLen: number } | null>(null);
  const patternWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const anchor = anchorRef.current;
    const el = enlargeScrollRef.current;
    if (!anchor || !el) return;
    anchorRef.current = null;
    el.scrollLeft = (anchor.left + anchor.midX) * anchor.ratio - anchor.midX;
    el.scrollTop = (anchor.top + anchor.midY) * anchor.ratio - anchor.midY;
  }, [bigZoom]);

  // Mouse-wheel zoom. In the overlay plain wheel zooms (drag /
  // pinch still move around). On the main page pattern it is
  // Ctrl/Cmd + wheel (trackpad pinch sends that too), so plain
  // wheel keeps scrolling the page. Listeners are non-passive so
  // preventDefault actually stops the browser zooming the page.
  useEffect(() => {
    const el = enlargeScrollRef.current;
    if (!enlarged || !el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0015);
      setBigZoom((z) => {
        const next = Math.max(1.4, Math.min(4, z * factor));
        if (next !== z) {
          const rect = el.getBoundingClientRect();
          anchorRef.current = {
            ratio: next / z,
            midX: e.clientX - rect.left,
            midY: e.clientY - rect.top,
            left: el.scrollLeft,
            top: el.scrollTop,
          };
        }
        return next;
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [enlarged]);

  useEffect(() => {
    const el = patternWrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0015);
      setZoom((z) => Math.max(0.8, Math.min(4, z * factor)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  function enlargePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const el = enlargeScrollRef.current;
    if (!el) return;
    const isSecond = pointersRef.current.size >= 1 && !pointersRef.current.has(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (isSecond) {
      // Second finger: this is a pinch/pan gesture, not painting.
      e.stopPropagation();
      e.preventDefault();
      const first = firstDownRef.current;
      if (first && performance.now() - first.time < 300 && history.length > first.historyLen) {
        undo();
      }
      const [a, b] = [...pointersRef.current.values()];
      pinchRef.current = {
        dist: Math.hypot(a.x - b.x, a.y - b.y),
        zoom: bigZoom,
        midX: (a.x + b.x) / 2,
        midY: (a.y + b.y) / 2,
      };
      panRef.current = null;
    } else {
      firstDownRef.current = { time: performance.now(), historyLen: history.length };
      if (tool === "view") {
        panRef.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
      }
    }
  }

  function enlargePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const el = enlargeScrollRef.current;
    if (!el) return;
    if (pinchRef.current && pointersRef.current.size >= 2) {
      e.stopPropagation();
      e.preventDefault();
      const [a, b] = [...pointersRef.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      // Two-finger pan: scroll by the midpoint's movement.
      el.scrollLeft -= midX - pinchRef.current.midX;
      el.scrollTop -= midY - pinchRef.current.midY;
      pinchRef.current.midX = midX;
      pinchRef.current.midY = midY;
      if (pinchRef.current.dist <= 0) return;
      const next = Math.max(1.4, Math.min(4, pinchRef.current.zoom * (dist / pinchRef.current.dist)));
      if (Math.abs(next - bigZoom) < 0.02) return;
      const rect = el.getBoundingClientRect();
      anchorRef.current = {
        ratio: next / bigZoom,
        midX: midX - rect.left,
        midY: midY - rect.top,
        left: el.scrollLeft,
        top: el.scrollTop,
      };
      setBigZoom(next);
    } else if (panRef.current && pointersRef.current.size === 1 && tool === "view") {
      el.scrollLeft = panRef.current.left - (e.clientX - panRef.current.x);
      el.scrollTop = panRef.current.top - (e.clientY - panRef.current.y);
    }
  }

  // Subject-framing gestures: one finger drags the frame, two
  // fingers pinch its size. The pattern reconverts on release.
  const cropPointersRef = useRef(new Map<number, { x: number; y: number }>());
  const cropPinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const cropWrapRef = useRef<HTMLDivElement>(null);

  function commitCrop() {
    if (image && loadedMode === "photo") {
      void runProcess(image, width, height, { crop: cropRef.current });
    }
  }

  function cropPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    cropPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture(e.pointerId);
    if (cropPointersRef.current.size === 2) {
      const [a, b] = [...cropPointersRef.current.values()];
      cropPinchRef.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: cropRef.current.zoom };
    }
  }

  function cropPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const prev = cropPointersRef.current.get(e.pointerId);
    if (!prev) return;
    cropPointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const wrap = cropWrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    if (cropPinchRef.current && cropPointersRef.current.size === 2) {
      const [a, b] = [...cropPointersRef.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (cropPinchRef.current.dist > 0) {
        const zoom = Math.max(1, Math.min(4, cropPinchRef.current.zoom * (dist / cropPinchRef.current.dist)));
        updateCrop({ ...cropRef.current, zoom });
      }
    } else if (cropPointersRef.current.size === 1) {
      // Dragging the frame over the photo: centre follows the finger.
      updateCrop({
        ...cropRef.current,
        cx: cropRef.current.cx + (e.clientX - prev.x) / rect.width,
        cy: cropRef.current.cy + (e.clientY - prev.y) / rect.height,
      });
    }
  }

  function cropPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    cropPointersRef.current.delete(e.pointerId);
    if (cropPointersRef.current.size < 2) cropPinchRef.current = null;
    if (cropPointersRef.current.size === 0) commitCrop();
  }

  // Corner handles, like screenshot cropping: drag a corner to
  // resize the frame. The aspect ratio stays locked to the grid
  // (beads are square), so a corner drag is really a zoom anchored
  // at the opposite corner. This is the desktop-friendly version
  // of pinch — no slider hunting.
  const cornerDragRef = useRef<{
    corner: "tl" | "tr" | "bl" | "br";
    anchorX: number;
    anchorY: number;
    pointerId: number;
  } | null>(null);

  function cornerPointerDown(
    corner: "tl" | "tr" | "bl" | "br",
    e: React.PointerEvent<HTMLDivElement>,
  ) {
    e.stopPropagation();
    if (!image) return;
    const r = cropRectFor(image, width, height, cropRef.current);
    cornerDragRef.current = {
      corner,
      anchorX: corner === "tl" || corner === "bl" ? r.x + r.w : r.x,
      anchorY: corner === "tl" || corner === "tr" ? r.y + r.h : r.y,
      pointerId: e.pointerId,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function cornerPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const drag = cornerDragRef.current;
    const wrap = cropWrapRef.current;
    if (!drag || !wrap || !image || e.pointerId !== drag.pointerId) return;
    const rect = wrap.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;
    const iw = image.naturalWidth || image.width;
    const ih = image.naturalHeight || image.height;
    const baseW = Math.min(iw, (ih * width) / height) / iw;
    const baseH = (Math.min(iw, (ih * width) / height) * height) / width / ih;
    const wantW = Math.max(0.02, Math.abs(px - drag.anchorX));
    const wantH = Math.max(0.02, Math.abs(py - drag.anchorY));
    const zoom = Math.max(1, Math.min(4, Math.min(baseW / wantW, baseH / wantH)));
    const fw = baseW / zoom;
    const fh = baseH / zoom;
    const dirX = drag.corner === "tr" || drag.corner === "br" ? 1 : -1;
    const dirY = drag.corner === "bl" || drag.corner === "br" ? 1 : -1;
    updateCrop({
      cx: drag.anchorX + (dirX * fw) / 2,
      cy: drag.anchorY + (dirY * fh) / 2,
      zoom,
    });
  }

  function cornerPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (cornerDragRef.current?.pointerId === e.pointerId) {
      cornerDragRef.current = null;
      commitCrop();
    }
  }

  function enlargePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const wasPinch = pinchRef.current !== null;
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (wasPinch) e.stopPropagation();
    const el = enlargeScrollRef.current;
    if (pointersRef.current.size === 1 && el && tool === "view") {
      const [p] = [...pointersRef.current.values()];
      panRef.current = { x: p.x, y: p.y, left: el.scrollLeft, top: el.scrollTop };
    } else if (pointersRef.current.size === 0) {
      panRef.current = null;
      firstDownRef.current = null;
    }
  }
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
      opts?: { denoise?: boolean; simplify?: number; maxColors?: number; crop?: CropState },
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
          crop: cropRectFor(img, w, h, opts?.crop ?? cropRef.current),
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

  // --- Autosave / restore (see SAVE_KEY note at the top) ---
  const [saveReady, setSaveReady] = useState(false);
  const [restoredNote, setRestoredNote] = useState(false);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (raw) {
        const s = JSON.parse(raw) as Record<string, unknown>;
        const savedGrid = validGrid(s.baseGrid);
        if (savedGrid) {
          const rows = savedGrid.length;
          const cols = savedGrid[0].length;
          setBaseGrid(savedGrid);
          setEdits(validEdits(s.edits, cols, rows));
          setWidth(cols);
          setHeight(rows);
          if (s.mode === "photo" || s.mode === "pixel") setMode(s.mode);
          if (s.loadedMode === "photo" || s.loadedMode === "pixel") setLoadedMode(s.loadedMode);
          if (typeof s.lockRatio === "boolean") setLockRatio(s.lockRatio);
          if (typeof s.denoise === "boolean") setDenoise(s.denoise);
          if (typeof s.simplify === "number") setSimplify(Math.max(0, Math.min(100, s.simplify)));
          if (typeof s.maxColors === "number") setMaxColors(Math.max(2, Math.min(80, s.maxColors)));
          if (typeof s.paintCode === "string" && VALID_CODES.has(s.paintCode)) setPaintCode(s.paintCode);
          if (typeof s.showGrid === "boolean") setShowGrid(s.showGrid);
          if (typeof s.showCoords === "boolean") setShowCoords(s.showCoords);
          if (typeof s.showCodes === "boolean") setShowCodes(s.showCodes);
          if (typeof s.showPrice === "boolean") setShowPrice(s.showPrice);
          if (typeof s.offsetX === "number") setOffsetX(s.offsetX);
          if (typeof s.offsetY === "number") setOffsetY(s.offsetY);
          if (typeof s.stretchX === "number") setStretchX(s.stretchX);
          if (typeof s.stretchY === "number") setStretchY(s.stretchY);
          const box = s.pixelBox as PixelBox | null;
          if (
            box &&
            [box.x0, box.y0, box.x1, box.y1].every((n) => typeof n === "number" && Number.isFinite(n))
          ) {
            pixelBoxRef.current = box;
          }
          if (typeof s.imageSrc === "string" && s.imageSrc.startsWith("data:image/")) {
            const src = s.imageSrc;
            const img = new Image();
            img.onload = () => {
              ratioRef.current = img.naturalWidth / img.naturalHeight;
              setImage(img);
              setImageSrc(src);
            };
            img.src = src;
          }
          const savedCrop = s.crop as CropState | undefined;
          if (
            savedCrop &&
            [savedCrop.cx, savedCrop.cy, savedCrop.zoom].every(
              (n) => typeof n === "number" && Number.isFinite(n),
            )
          ) {
            updateCrop({
              cx: Math.max(0, Math.min(1, savedCrop.cx)),
              cy: Math.max(0, Math.min(1, savedCrop.cy)),
              zoom: Math.max(1, Math.min(4, savedCrop.zoom)),
            });
          }
          setRestoredNote(true);
        }
      }
    } catch {
      // Corrupt or unavailable storage: start fresh, never crash.
    }
    setSaveReady(true);
    // Restore runs once on mount; setters are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!saveReady || !baseGrid) return;
    const timer = setTimeout(() => {
      const payload: Record<string, unknown> = {
        v: 1,
        savedAt: Date.now(),
        imageSrc,
        mode,
        loadedMode,
        lockRatio,
        denoise,
        simplify,
        maxColors,
        baseGrid,
        edits,
        paintCode,
        showGrid,
        showCoords,
        showCodes,
        showPrice,
        offsetX,
        offsetY,
        stretchX,
        stretchY,
        pixelBox: pixelBoxRef.current,
        crop: cropRef.current,
      };
      try {
        localStorage.setItem(SAVE_KEY, JSON.stringify(payload));
      } catch {
        // A big phone photo can exceed the ~5MB storage quota.
        // The pattern itself is small and is the actual work, so
        // save again without the picture rather than not at all.
        try {
          localStorage.setItem(SAVE_KEY, JSON.stringify({ ...payload, imageSrc: null }));
        } catch {
          // Storage full or blocked (private mode): autosave is
          // best-effort, the tool still works without it.
        }
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [
    saveReady, baseGrid, edits, imageSrc, mode, loadedMode, lockRatio, denoise,
    simplify, maxColors, paintCode, showGrid, showCoords,
    showCodes, showPrice, offsetX, offsetY, stretchX, stretchY, crop,
  ]);

  function startOver() {
    if (!window.confirm("Start over? This clears the current pattern and the saved copy on this device.")) return;
    try {
      localStorage.removeItem(SAVE_KEY);
    } catch {
      // ignore: clearing state below is what the customer sees
    }
    setImage(null);
    setImageSrc(null);
    setBaseGrid(null);
    setEdits({});
    setHistory([]);
    setSelected(null);
    setLoadedMode(null);
    setDetectNote("");
    setRestoredNote(false);
    setOffsetX(0);
    setOffsetY(0);
    setStretchX(0);
    setStretchY(0);
    pixelBoxRef.current = null;
    updateCrop(DEFAULT_CROP);
  }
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
    let img: HTMLImageElement;
    try {
      img = await loadImageFile(file);
    } catch {
      // Dropped files bypass the picker's type filter, so a
      // non-image or corrupt file lands here. Say so instead of
      // failing silently.
      window.alert("Could not read that file. Please use a JPG, PNG, or WebP image.");
      return;
    }
    setRestoredNote(false);
    updateCrop(DEFAULT_CROP);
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
    await runProcess(img, w, h, { crop: DEFAULT_CROP });
  }

  async function applySample() {
    setRestoredNote(false);
    updateCrop(DEFAULT_CROP);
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
    await runProcess(img, 25, 25, { crop: DEFAULT_CROP });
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

  // Clear many cells as one undoable step.
  function clearCells(keys: string[]) {
    if (keys.length === 0) return;
    setHistory((h) => [...h.slice(-49), edits]);
    setEdits((prev) => {
      const next = { ...prev };
      for (const k of keys) next[k] = null;
      return next;
    });
    setSelected(null);
  }

  // Remove the background: flood-fill from the border through the
  // most common border colour, like Pixel mode does automatically.
  // A white H2 background then stops counting as beads.
  function eraseBackground() {
    if (!grid) return;
    const rows = grid.length;
    const cols = grid[0]?.length ?? 0;
    const borderCounts = new Map<string, number>();
    const countBorder = (code: string | null) => {
      if (code) borderCounts.set(code, (borderCounts.get(code) ?? 0) + 1);
    };
    for (let x = 0; x < cols; x++) {
      countBorder(grid[0][x]);
      countBorder(grid[rows - 1][x]);
    }
    for (let y = 0; y < rows; y++) {
      countBorder(grid[y][0]);
      countBorder(grid[y][cols - 1]);
    }
    const bg = [...borderCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!bg) return;
    const seen = new Set<string>();
    const stack: [number, number][] = [];
    for (let x = 0; x < cols; x++) stack.push([x, 0], [x, rows - 1]);
    for (let y = 0; y < rows; y++) stack.push([0, y], [cols - 1, y]);
    while (stack.length > 0) {
      const [x, y] = stack.pop()!;
      const key = `${x},${y}`;
      if (seen.has(key) || grid[y][x] !== bg) continue;
      seen.add(key);
      if (x > 0) stack.push([x - 1, y]);
      if (x < cols - 1) stack.push([x + 1, y]);
      if (y > 0) stack.push([x, y - 1]);
      if (y < rows - 1) stack.push([x, y + 1]);
    }
    clearCells([...seen]);
  }

  // Clear every cell of one colour, wherever it is.
  function clearColour(codeToClear: string) {
    if (!grid) return;
    const keys: string[] = [];
    grid.forEach((row, y) =>
      row.forEach((code, x) => {
        if (code === codeToClear) keys.push(`${x},${y}`);
      }),
    );
    clearCells(keys);
  }

  function undo() {
    if (!history.length) return;
    const last = history[history.length - 1];
    setHistory(history.slice(0, -1));
    setEdits(last);
  }

  // Picking a colour in a paint bar: switch to Paint, drop any
  // selection so the next tap paints instead of recolouring.
  function pickPaint(code: string) {
    setPaintCode(code);
    setTool("paint");
    setSelected(null);
  }

  function onCell(x: number, y: number, dragging: boolean) {
    if (!grid) return;
    // Only View selects a cell. While painting, the black
    // selection box on the last painted cell is just in the way —
    // you chose a colour, now you paint, nothing stays selected.
    if (!dragging && tool === "view") setSelected({ x, y });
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
    const priceText = !showPrice
      ? ""
      : `\t${price.inStore ? "price confirmed in store" : formatMoney(price.price)}${price.calculated ? " (calculated by area)" : !price.inStore && !price.exact ? ` (fits ${price.preset.label} frame)` : ""}`;
    lines.push(`TOTAL\t${usage.length} colors\t${beads} beads${priceText}`);
    return lines.join("\n");
  }, [usage, beads, grid, price, showPrice]);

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
        {baseGrid && (
          <button type="button" className="start-over-btn" onClick={startOver}>
            Start over
          </button>
        )}
      </header>
      {restoredNote && baseGrid && (
        <p className="hint">
          Restored your last pattern from this device — it saves automatically as you work. Tap Start over to clear it.
        </p>
      )}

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
              <b>{price.inStore ? "In store" : formatMoney(price.price)}</b>
            </div>
            {!price.exact && (
              <p className="note">
                {price.inStore
                  ? "Bigger than the 45×45 frame — actual price confirmed in store."
                  : price.calculated
                    ? "Both sides over 45 — priced by area at the 45×45 rate."
                    : `Fits the ${price.preset.label} frame.`}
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
                Denoise (remove speckles)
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
          <ToolSeg tool={tool} setTool={setTool} canUndo={history.length > 0} undo={undo} />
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
            {filteredColors.map((c) => (
              <Swatch
                key={c.code}
                code={c.code}
                hex={c.hex}
                active={paintCode === c.code}
                title={swatchTitle(c.code)}
                onPick={(code) => {
                  setPaintCode(code);
                  setTool("paint");
                  if (selected) {
                    applyEdit(`${selected.x},${selected.y}`, code, false);
                    setSelected(null);
                  }
                }}
              />
            ))}
          </div>
          <CleanupBox
            paintCode={paintCode}
            usage={usage}
            canClearSelected={!!selected}
            onClearSelected={() => {
              if (!selected) return;
              applyEdit(`${selected.x},${selected.y}`, null, false);
            }}
            onEraseBackground={eraseBackground}
            onClearColour={clearColour}
            defaultOpen
            showHint
          />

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
          <Range label={`Zoom ${zoom.toFixed(1)}×`} min={8} max={40} value={Math.round(zoom * 10)} onChange={(v) => setZoom(v / 10)} />
        </aside>

        <main className="stage">
          <div className="price-banner">
            <span>
              {width}×{height} beads · {formatCm(beadsToCm(width))} × {formatCm(beadsToCm(height))}
            </span>
            <strong>
              {price.inStore ? "Price confirmed in store" : formatMoney(price.price)}
              {price.calculated ? <em> calculated by area</em> : !price.inStore && !price.exact && <em> fits {price.preset.label} frame</em>}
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

          {mode === "photo" && image && loadedMode === "photo" && (
            <figure>
              <div className="figure-head">
                <figcaption>Frame your subject — drag to move, drag a corner to resize</figcaption>
                <button
                  type="button"
                  className="ghost enlarge-btn"
                  onClick={() => {
                    updateCrop(DEFAULT_CROP);
                    void runProcess(image, width, height, { crop: DEFAULT_CROP });
                  }}
                >
                  Reset frame
                </button>
              </div>
              <div
                className="crop-wrap"
                ref={cropWrapRef}
                onPointerDown={cropPointerDown}
                onPointerMove={cropPointerMove}
                onPointerUp={cropPointerUp}
                onPointerCancel={cropPointerUp}
              >
                <img src={imageSrc ?? image.src} alt="Photo to frame" draggable={false} />
                {(() => {
                  const r = cropRectFor(image, width, height, crop);
                  return (
                    <div
                      className="crop-frame"
                      style={{
                        left: `${r.x * 100}%`,
                        top: `${r.y * 100}%`,
                        width: `${r.w * 100}%`,
                        height: `${r.h * 100}%`,
                      }}
                    >
                      {(["tl", "tr", "bl", "br"] as const).map((corner) => (
                        <div
                          key={corner}
                          className={`crop-handle crop-handle-${corner}`}
                          onPointerDown={(e) => cornerPointerDown(corner, e)}
                          onPointerMove={cornerPointerMove}
                          onPointerUp={cornerPointerUp}
                          onPointerCancel={cornerPointerUp}
                        />
                      ))}
                    </div>
                  );
                })()}
              </div>
              <Range
                label={`Frame zoom ${crop.zoom.toFixed(1)}×`}
                min={10}
                max={40}
                value={Math.round(crop.zoom * 10)}
                onChange={(v) => updateCrop({ ...cropRef.current, zoom: v / 10 })}
                onCommit={() => commitCrop()}
              />
              <p className="hint">
                Only what is inside the frame becomes beads. Frame the
                subject tight so it gets all {width}×{height} beads instead
                of sharing them with background.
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
                <div ref={patternWrapRef}>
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
                </div>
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
                downloadPng(grid, { showGrid: true, showCoords: true, showCodes: true, legend: true }, "pixelbead-pattern.png")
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
              onClick={() => grid && void downloadPdf(grid, "pixelbead-chart.pdf", showPrice)}
            >
              Download PDF chart
            </button>
            <label className="switch">
              <input
                type="checkbox"
                checked={showPrice}
                onChange={(e) => setShowPrice(e.target.checked)}
              />
              Price in PDF
            </label>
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
                        {price.inStore ? "Price confirmed in store" : formatMoney(price.price)}
                        {price.calculated ? " · calculated by area" : !price.inStore && !price.exact && ` · fits ${price.preset.label} frame`}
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
          <div className="enlarge-body">
          <div
            className="enlarge-scroll pinchable"
            ref={enlargeScrollRef}
            onPointerDownCapture={enlargePointerDown}
            onPointerMoveCapture={enlargePointerMove}
            onPointerUpCapture={enlargePointerUp}
            onPointerCancelCapture={enlargePointerUp}
          >
            <PixelGrid
              grid={grid}
              zoom={bigZoom}
              showGrid={showGrid}
              showCoords={showCoords}
              showCodes={showCodes}
              selected={selected}
              tool={tool}
              fitWidth={false}
              onCell={onCell}
            />
          </div>
          {/* Same paint tools as the main view, inside the overlay:
              big patterns are only readable enlarged, so painting,
              erasing and undo all work in here. In Paint /
              Erase a drag paints instead of scrolling — switch to
              View to scroll around. */}
          <div className="enlarge-tools">
            <input
              className="enlarge-search"
              type="search"
              placeholder="Find a MARD code, e.g. F13"
              value={colorQuery}
              onChange={(e) => setColorQuery(e.target.value)}
            />
            <PaintTools
              paintCode={paintCode}
              tool={tool}
              setTool={setTool}
              canUndo={history.length > 0}
              undo={undo}
              usage={usage}
              filteredColors={filteredColors}
              onPick={pickPaint}
              cleanup={{
                canClearSelected: !!selected,
                onClearSelected: () => {
                  if (!selected) return;
                  applyEdit(`${selected.x},${selected.y}`, null, false);
                },
                onEraseBackground: eraseBackground,
                onClearColour: clearColour,
              }}
            />
          </div>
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
          <PaintTools
            paintCode={paintCode}
            tool={tool}
            setTool={setTool}
            canUndo={history.length > 0}
            undo={undo}
            usage={usage}
            filteredColors={filteredColors}
            onPick={pickPaint}
          />
        </div>
      )}
    </div>
  );
}


// ---- Shared paint tools ----
// The same View/Paint/Erase/Undo control and colour strip appear
// in three places (side panel, mobile bottom bar, enlarged view).
// They are defined once here so a fix lands everywhere at once.

type UsageEntry = {
  code: string;
  n: number;
  pct: number;
  extra: number;
  color: ReturnType<typeof getPrepared>;
};

function Swatch({
  code,
  hex,
  active,
  title,
  onPick,
}: {
  code: string;
  hex: string | undefined;
  active: boolean;
  title: string;
  onPick: (code: string) => void;
}) {
  return (
    <button
      type="button"
      className={active ? "swatch on" : "swatch"}
      style={{ background: hex, color: contrastText(hex ?? "#fff") }}
      onClick={() => onPick(code)}
      title={title}
    >
      {code}
    </button>
  );
}

function swatchTitle(code: string): string {
  return code === "H1" ? "H1 · transparent" : code;
}

function ToolSeg({
  tool,
  setTool,
  canUndo,
  undo,
  className = "seg",
}: {
  tool: Tool;
  setTool: (t: Tool) => void;
  canUndo: boolean;
  undo: () => void;
  className?: string;
}) {
  return (
    <div className={className}>
      {(["view", "paint", "erase"] as const).map((t) => (
        <button key={t} type="button" className={tool === t ? "on" : ""} onClick={() => setTool(t)}>
          {t === "view" ? "View" : t === "paint" ? "Paint" : "Erase"}
        </button>
      ))}
      <button type="button" disabled={!canUndo} onClick={undo}>
        Undo
      </button>
    </div>
  );
}

// Current colour chip + tool control + colour strip (colours in
// the pattern first, then the rest). Used by the mobile bottom
// bar and inside the enlarged view.
function PaintTools({
  paintCode,
  tool,
  setTool,
  canUndo,
  undo,
  usage,
  filteredColors,
  onPick,
  cleanup,
}: {
  paintCode: string;
  tool: Tool;
  setTool: (t: Tool) => void;
  canUndo: boolean;
  undo: () => void;
  usage: UsageEntry[];
  filteredColors: typeof MARD_COLORS;
  onPick: (code: string) => void;
  // Background/cleanup actions, shown boxed under the colour
  // strip. Only the enlarged view passes this — the mobile bottom
  // bar has no room for it.
  cleanup?: {
    canClearSelected: boolean;
    onClearSelected: () => void;
    onEraseBackground: () => void;
    onClearColour: (code: string) => void;
  };
}) {
  const paintHex = getPrepared(paintCode)?.hex ?? "#fff";
  return (
    <>
      <div className="paintbar-top">
        <span
          className="paintbar-current"
          style={{ background: paintHex, color: contrastText(paintHex) }}
        >
          {paintCode}
        </span>
        <ToolSeg
          tool={tool}
          setTool={setTool}
          canUndo={canUndo}
          undo={undo}
          className="seg paintbar-seg"
        />
      </div>
      <div className="paintbar-strip">
        {usage.map((u) => (
          <Swatch
            key={u.code}
            code={u.code}
            hex={u.color?.hex}
            active={paintCode === u.code}
            title={`${u.code} · ${u.n} beads`}
            onPick={onPick}
          />
        ))}
        <span className="paintbar-div" />
        {filteredColors
          .filter((c) => !usage.some((u) => u.code === c.code))
          .map((c) => (
            <Swatch
              key={c.code}
              code={c.code}
              hex={c.hex}
              active={paintCode === c.code}
              title={swatchTitle(c.code)}
              onPick={onPick}
            />
          ))}
      </div>
      {cleanup && <CleanupBox paintCode={paintCode} usage={usage} {...cleanup} />}
    </>
  );
}

// The three background/cleanup actions, boxed and labelled so
// they read as "change the background", separate from painting.
// Used in the side panel and inside the enlarged view.
function CleanupBox({
  paintCode,
  usage,
  canClearSelected,
  onClearSelected,
  onEraseBackground,
  onClearColour,
  defaultOpen = false,
  showHint = false,
}: {
  paintCode: string;
  usage: UsageEntry[];
  canClearSelected: boolean;
  onClearSelected: () => void;
  onEraseBackground: () => void;
  onClearColour: (code: string) => void;
  // Collapsed by default in the enlarged view: on a phone the open
  // box eats half the screen and squeezes the pattern. Tap the
  // title to open it. The side panel starts open.
  defaultOpen?: boolean;
  showHint?: boolean;
}) {
  // Which colour "Clear all" removes. Starts on the paint colour,
  // but the select lists every colour in the pattern with its
  // count, so a background colour is easy to find and pick.
  const [clearCode, setClearCode] = useState(paintCode);
  const effectiveCode = usage.some((u) => u.code === clearCode)
    ? clearCode
    : (usage[0]?.code ?? paintCode);
  return (
    <details className="cleanup-box" open={defaultOpen}>
      <summary>Background &amp; cleanup</summary>
      <button type="button" className="ghost" disabled={!canClearSelected} onClick={onClearSelected}>
        Clear selected cell
      </button>
      <button type="button" className="ghost" onClick={onEraseBackground}>
        Erase background
      </button>
      <label className="cleanup-select">
        Colour to clear
        <select
          value={effectiveCode}
          onChange={(e) => setClearCode(e.target.value)}
          disabled={usage.length === 0}
        >
          {usage.map((u) => (
            <option key={u.code} value={u.code}>
              {u.code} · {u.n} beads
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="ghost"
        disabled={usage.length === 0}
        onClick={() => onClearColour(effectiveCode)}
      >
        Clear all {effectiveCode} cells
      </button>
      {showHint && (
        <p className="hint">
          Erase background removes the border colour (like a white H2
          background) so it stops counting as beads. Undo brings it back.
        </p>
      )}
    </details>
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
