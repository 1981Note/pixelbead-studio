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

export function loadImageFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read that image"));
    };
    img.src = url;
  });
}

export function waitForImage(img: HTMLImageElement): Promise<HTMLImageElement> {
  if (img.complete && img.naturalWidth > 0) return Promise.resolve(img);
  return new Promise((resolve, reject) => {
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Image failed to load"));
  });
}
