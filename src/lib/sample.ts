export function makeSampleImage(): HTMLImageElement {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 640;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unsupported");

  const sky = ctx.createLinearGradient(0, 0, 0, 640);
  sky.addColorStop(0, "#7ec8e8");
  sky.addColorStop(1, "#d7f0ff");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 640, 640);

  ctx.fillStyle = "#6fbf63";
  ctx.beginPath();
  ctx.ellipse(320, 620, 380, 140, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#4d8f3f";
  ctx.fillRect(300, 390, 28, 180);
  ctx.beginPath();
  ctx.ellipse(250, 430, 70, 28, -0.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(390, 430, 70, 28, 0.5, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#f2b33d";
  ctx.beginPath();
  ctx.arc(314, 250, 118, 0, Math.PI * 2);
  ctx.fill();

  const petals = 12;
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * Math.PI * 2;
    ctx.fillStyle = i % 2 === 0 ? "#f45c45" : "#fc6b3f";
    ctx.beginPath();
    ctx.ellipse(
      314 + Math.cos(a) * 128,
      250 + Math.sin(a) * 128,
      42,
      78,
      a,
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }

  ctx.fillStyle = "#7a4a1a";
  ctx.beginPath();
  ctx.arc(314, 250, 58, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#c9892c";
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(314 + Math.cos(a) * 28, 250 + Math.sin(a) * 28, 6, 0, Math.PI * 2);
    ctx.fill();
  }

  const img = new Image();
  img.src = canvas.toDataURL("image/png");
  return img;
}

// A real pixel picture to test Pixel mode with: a 25x25 flower,
// each cell a solid colour, thin grey grid lines on top.
// The sample sunflower is a smooth photo, not pixel art — running
// Pixel mode on it gives a different, worse result, because there
// are no cells to read. So Pixel mode gets its own sample.
export function makePixelSampleImage(): { img: HTMLImageElement; cols: number; rows: number } {
  const cols = 25;
  const rows = 25;
  const cell = 32;
  const canvas = document.createElement("canvas");
  canvas.width = cols * cell;
  canvas.height = rows * cell;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unsupported");
  // . = white, P = pink petal, Y = yellow centre, G = green stem/leaf
  const map = [
    ".........................",
    ".........................",
    ".........................",
    ".........PPPPP............",
    "........PPPPPPP...........",
    "........PPYYPPP...........",
    "........PPYYPPP...........",
    "........PPPPPPP...........",
    ".........PPPPP............",
    "..........PPP.............",
    "...........G..............",
    "...........G..............",
    "...........G..............",
    "........GGGG..............",
    ".......GGGGGG.............",
    "........GGGGGG............",
    "..........GGG.............",
    "...........G..............",
    "...........G..............",
    "...........G..............",
    ".........................",
    ".........................",
    ".........................",
    ".........................",
    ".........................",
  ];
  const colors: Record<string, string> = {
    ".": "#ffffff",
    P: "#ff8fb0",
    Y: "#f2b33d",
    G: "#6fbf63",
  };
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      ctx.fillStyle = colors[map[y][x]] ?? "#ffffff";
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  ctx.strokeStyle = "#dddddd";
  ctx.lineWidth = 1;
  for (let i = 0; i <= cols; i++) {
    ctx.beginPath();
    ctx.moveTo(i * cell + 0.5, 0);
    ctx.lineTo(i * cell + 0.5, canvas.height);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i * cell + 0.5);
    ctx.lineTo(canvas.width, i * cell + 0.5);
    ctx.stroke();
  }
  const img = new Image();
  img.src = canvas.toDataURL("image/png");
  return { img, cols, rows };
}

export function loadImageFile(file: File): Promise<HTMLImageElement> {
  // Fix for the broken ORIGINAL preview:
  // The old version used URL.createObjectURL() and then called
  // URL.revokeObjectURL() in onload. After that, image.src is a
  // revoked blob: URL. React re-renders later (busy / grid changes),
  // the browser tries to load that revoked URL again and shows a
  // broken-image icon. A data: URL never gets revoked, so the
  // <img src={image.src}> in App.tsx keeps working on every render.
  // The image element itself is still used for canvas processing.
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not read that image"));
      img.src = String(reader.result);
    };
    reader.onerror = () => reject(new Error("Could not read that image"));
    reader.readAsDataURL(file);
  });
}

export function waitForImage(img: HTMLImageElement): Promise<HTMLImageElement> {
  if (img.complete && img.naturalWidth > 0) return Promise.resolve(img);
  return new Promise((resolve, reject) => {
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image failed to load"));
  });
}
