/**
 * Share cards, drawn entirely in the browser:
 *  - a character card: the flat drawing on paper → its puffy 3D self, with its name
 *  - a village card: a snapshot of the live village with a big invitation
 *  - a short video clip of the character spinning and hopping (where MediaRecorder works)
 *
 * The 3D render uses its own small offscreen WebGL renderer, so it never disturbs the
 * main scene. It clones the live creature when there is one (so it looks exactly like
 * it does in the village), or rebuilds it from the cutout PNG.
 */
import * as THREE from "three";
import { cutoutTexture, inflate } from "./inflate.ts";
import { BRAND, SHARE_CARD_H, SHARE_CARD_W } from "./shareTypes.ts";

type Img = CanvasImageSource & { width: number; height: number };

export interface CardPalette {
  skyTop: string;
  skyBottom: string;
  ground: string;
}

const INK = "#2a2c48";
const INK_SOFT = "#5b5e82";
const CREAM = "#fffaf4";
const BERRY = "#e63946";
const PINE = "#2f7d5b";
const GOLD = "#ffd54a";
const FONT = `"Fredoka", ui-rounded, "SF Pro Rounded", system-ui, sans-serif`;

// ---------------------------------------------------------------------------
// Offscreen 3D stage

export interface Subject {
  group: THREE.Group;
  /** Inner object that animations move; its feet sit at y=0. */
  body: THREE.Group;
  height: number;
  width: number;
  dispose(): void;
}

let stage: { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera } | null = null;

function getStage(size: number) {
  if (!stage) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.3;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight("#eef3ff", "#d8c8e0", 1.5));
    const key = new THREE.DirectionalLight("#fff4e0", 2.2);
    key.position.set(2.5, 4, 5);
    scene.add(key);
    const rim = new THREE.DirectionalLight("#c9dcff", 1.2);
    rim.position.set(-4, 2, -3);
    scene.add(rim);
    const camera = new THREE.PerspectiveCamera(28, 1, 0.05, 100);
    stage = { renderer, scene, camera };
  }
  if (stage.renderer.domElement.width !== size) stage.renderer.setSize(size, size, false);
  return stage;
}

/**
 * Builds something to photograph. `live` is the creature's animated group in the
 * village (cloned, sharing geometry and materials); otherwise the cutout is inflated.
 */
export function makeSubject(drawing: Img, live?: THREE.Object3D | null): Subject {
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const owned: Array<{ dispose(): void }> = [];

  let model: THREE.Object3D;
  if (live) {
    model = live.clone(true);
    model.position.set(0, 0, 0);
    model.rotation.set(0, 0, 0);
    model.scale.setScalar(1);
    // Leave behind anything that isn't a WebGL object (e.g. CSS name tags).
    const drop: THREE.Object3D[] = [];
    model.traverse((o) => {
      if ((o as { isCSS2DObject?: boolean }).isCSS2DObject) drop.push(o);
    });
    drop.forEach((o) => o.removeFromParent());
  } else {
    const { geometry } = inflate(drawing);
    const tex = cutoutTexture(drawing);
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.75, emissive: "#ffffff", emissiveMap: tex, emissiveIntensity: 0.12 });
    model = new THREE.Mesh(geometry, mat);
    owned.push(geometry, tex, mat);
  }

  // Feet at y=0, centred on x/z. The clone still remembers where it stood in the village.
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  model.position.sub(new THREE.Vector3(center.x, box.min.y, center.z));
  body.add(model);
  return {
    group,
    body,
    height: Math.max(0.01, size.y),
    width: Math.max(0.01, size.x),
    dispose: () => owned.forEach((o) => o.dispose()),
  };
}

export interface Pose {
  yaw?: number;
  hop?: number;
  squash?: number;
  tilt?: number;
}

/** Renders the subject on a transparent square and returns the WebGL canvas (valid until the next render). */
export function renderSubject(subject: Subject, size: number, pose: Pose = {}): HTMLCanvasElement {
  const { renderer, scene, camera } = getStage(size);
  const h = subject.height, w = subject.width;
  const extent = Math.max(h * 1.25, w * 1.1);
  const s = 1 / extent;
  subject.group.scale.setScalar(s);
  subject.group.position.set(0, -0.5 * h * s - 0.04, 0);
  subject.group.rotation.y = pose.yaw ?? -0.4;
  subject.body.position.y = (pose.hop ?? 0) * h * 0.25;
  const sq = pose.squash ?? 0;
  subject.body.scale.set(1 + sq * 0.5, 1 - sq, 1 + sq * 0.5);
  subject.body.rotation.z = pose.tilt ?? 0;
  const dist = 0.62 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.position.set(0, 0.12, dist);
  camera.lookAt(0, 0.02, 0);
  scene.add(subject.group);
  renderer.render(scene, camera);
  scene.remove(subject.group);
  return renderer.domElement;
}

// ---------------------------------------------------------------------------
// 2D drawing helpers

let fontsPromise: Promise<void> | null = null;
function fontsReady(): Promise<void> {
  if (!fontsPromise) {
    fontsPromise = Promise.all([
      document.fonts.load(`700 64px ${FONT}`),
      document.fonts.load(`500 28px ${FONT}`),
      document.fonts.load(`600 28px ${FONT}`),
    ])
      .then(() => undefined)
      .catch(() => undefined);
  }
  return fontsPromise;
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** Sets a font that makes `text` fit in `maxW`, starting at `size` px. Returns the size used. */
function fitFont(ctx: CanvasRenderingContext2D, text: string, weight: number, size: number, maxW: number, min = 14): number {
  let s = size;
  for (; s > min; s -= 2) {
    ctx.font = `${weight} ${s}px ${FONT}`;
    if (ctx.measureText(text).width <= maxW) break;
  }
  ctx.font = `${weight} ${s}px ${FONT}`;
  return s;
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(t + "…").width > maxW) t = t.slice(0, -1);
  return t + "…";
}

let starPath: Path2D | null = null;
function star(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, fill = GOLD, stroke = "#ffffff") {
  // Same five-point star as the app's logo (40×40 viewBox).
  starPath ??= new Path2D("M20 3l4.6 10.2L35 14.6l-7.9 7.2 2.3 11L20 27.3 10.6 32.8l2.3-11L5 14.6l10.4-1.4z");
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 40, size / 40);
  ctx.fillStyle = fill;
  ctx.fill(starPath);
  ctx.lineWidth = 2.5;
  ctx.lineJoin = "round";
  ctx.strokeStyle = stroke;
  ctx.stroke(starPath);
  ctx.restore();
}

function twinkle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color = GOLD) {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, -r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.quadraticCurveTo(0, 0, 0, r);
  ctx.quadraticCurveTo(0, 0, -r, 0);
  ctx.quadraticCurveTo(0, 0, 0, -r);
  ctx.fill();
  ctx.restore();
}

function wordmark(ctx: CanvasRenderingContext2D, x: number, y: number, size = 40) {
  star(ctx, x, y - size * 0.95, size * 1.35, GOLD, BERRY);
  ctx.font = `700 ${size}px ${FONT}`;
  ctx.fillStyle = INK;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(BRAND, x + size * 1.5, y);
}

function paperBackground(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.fillStyle = CREAM;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "rgba(42,44,72,0.07)";
  for (let y = 18; y < h; y += 30) for (let x = 18; x < w; x += 30) ctx.fillRect(x, y, 3, 3);
}

/** The flat drawing taped onto a slightly crooked sheet of paper. */
function paper(ctx: CanvasRenderingContext2D, drawing: Img, cx: number, cy: number, w: number, h: number, angle: number) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  ctx.shadowColor = "rgba(42,44,72,0.22)";
  ctx.shadowBlur = 24;
  ctx.shadowOffsetY = 10;
  ctx.fillStyle = "#ffffff";
  rr(ctx, -w / 2, -h / 2, w, h, 10);
  ctx.fill();
  ctx.shadowColor = "transparent";
  const pad = Math.min(w, h) * 0.1;
  const k = Math.min((w - pad * 2) / drawing.width, (h - pad * 2) / drawing.height);
  const dw = drawing.width * k, dh = drawing.height * k;
  ctx.drawImage(drawing, -dw / 2, -dh / 2, dw, dh);
  // Tape.
  ctx.fillStyle = "rgba(255, 213, 74, 0.72)";
  for (const sx of [-1, 1]) {
    ctx.save();
    ctx.translate(sx * w * 0.36, -h / 2);
    ctx.rotate(sx * 0.5);
    ctx.fillRect(-34, -12, 68, 24);
    ctx.restore();
  }
  ctx.restore();
}

function arrow(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number) {
  ctx.save();
  ctx.strokeStyle = BERRY;
  ctx.lineWidth = 7;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const mx = (x0 + x1) / 2, my = Math.min(y0, y1) - 60;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.quadraticCurveTo(mx, my, x1, y1);
  ctx.stroke();
  const a = Math.atan2(y1 - my, x1 - mx);
  ctx.beginPath();
  ctx.moveTo(x1 + Math.cos(a + 2.5) * 22, y1 + Math.sin(a + 2.5) * 22);
  ctx.lineTo(x1, y1);
  ctx.lineTo(x1 + Math.cos(a - 2.5) * 22, y1 + Math.sin(a - 2.5) * 22);
  ctx.stroke();
  ctx.restore();
}

/** Round "snow globe" window onto the village's sky, for the 3D character to stand in. */
function bubble(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, pal: CardPalette) {
  ctx.save();
  ctx.shadowColor = "rgba(42,44,72,0.25)";
  ctx.shadowBlur = 30;
  ctx.shadowOffsetY = 12;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  const g = ctx.createLinearGradient(0, cy - r, 0, cy + r);
  g.addColorStop(0, pal.skyTop);
  g.addColorStop(1, pal.skyBottom);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.clip();
  ctx.fillStyle = pal.ground;
  ctx.beginPath();
  ctx.ellipse(cx, cy + r * 0.95, r * 1.25, r * 0.42, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(42,44,72,0.16)";
  ctx.beginPath();
  ctx.ellipse(cx, cy + r * 0.6, r * 0.42, r * 0.08, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.lineWidth = 10;
  ctx.strokeStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

function ctaPill(ctx: CanvasRenderingContext2D, x: number, y: number, maxW: number, host: string, label = "✏️ Draw your own!") {
  ctx.font = `600 30px ${FONT}`;
  const w = Math.min(maxW, ctx.measureText(label).width + 56);
  ctx.fillStyle = "#1d5a40";
  rr(ctx, x, y + 6, w, 62, 31);
  ctx.fill();
  ctx.fillStyle = PINE;
  rr(ctx, x, y, w, 62, 31);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + 28, y + 32);
  ctx.textBaseline = "alphabetic";
  fitFont(ctx, host, 500, 24, maxW, 12);
  ctx.fillStyle = INK_SOFT;
  ctx.fillText(host, x + 4, y + 104);
}

const toBlob = (c: HTMLCanvasElement, type = "image/png", q?: number) =>
  new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("encode failed"))), type, q));

// ---------------------------------------------------------------------------
// Character card

export interface CharacterCardInput {
  drawing: Img;
  subject: Subject;
  name: string;
  kind: string;
  village: string;
  /** Only when the sharer opted in. */
  artist?: string;
  host: string;
  palette: CardPalette;
}

const article = (w: string) => (/^[aeiou]/i.test(w) ? "an" : "a");

export async function renderCharacterCard(o: CharacterCardInput): Promise<{ canvas: HTMLCanvasElement; blob: Blob }> {
  await fontsReady();
  const canvas = document.createElement("canvas");
  canvas.width = SHARE_CARD_W;
  canvas.height = SHARE_CARD_H;
  const ctx = canvas.getContext("2d")!;
  paperBackground(ctx, SHARE_CARD_W, SHARE_CARD_H);

  // Soft blob behind the "before → after".
  ctx.fillStyle = "#ffe8f0";
  ctx.beginPath();
  ctx.ellipse(380, 330, 380, 270, -0.06, 0, Math.PI * 2);
  ctx.fill();

  // Before: the drawing on paper.
  const pw = 250, ph = 290;
  paper(ctx, o.drawing, 175, 320, pw, ph, -0.07);
  ctx.font = `500 24px ${FONT}`;
  ctx.fillStyle = INK_SOFT;
  ctx.textAlign = "center";
  ctx.fillText("drawn on paper…", 175, 512);

  // Arrow + "came to life!"
  arrow(ctx, 300, 250, 405, 262);
  ctx.save();
  ctx.translate(352, 178);
  ctx.rotate(-0.08);
  ctx.font = `700 30px ${FONT}`;
  ctx.fillStyle = BERRY;
  ctx.fillText("came to life!", 0, 0);
  ctx.restore();

  // After: the 3D character in a sky bubble.
  const bx = 580, by = 318, br = 175;
  bubble(ctx, bx, by, br, o.palette);
  const r3d = renderSubject(o.subject, 720, { yaw: -0.42 });
  ctx.drawImage(r3d, bx - 235, by - 250, 470, 470);
  twinkle(ctx, bx + br - 6, by - br + 30, 18);
  twinkle(ctx, bx - br + 12, by - br + 70, 12, "#ffffff");
  twinkle(ctx, bx + br + 16, by + 40, 10, "#ff8fab");
  ctx.textAlign = "left";

  // Text column.
  const tx = 810, tw = SHARE_CARD_W - tx - 50;
  wordmark(ctx, tx, 92, 34);
  ctx.fillStyle = INK_SOFT;
  ctx.font = `500 32px ${FONT}`;
  ctx.fillText("Meet", tx, 186);
  const nameSize = fitFont(ctx, `${o.name}!`, 700, 72, tw, 34);
  ctx.fillStyle = BERRY;
  ctx.fillText(ellipsize(ctx, `${o.name}!`, tw), tx, 186 + nameSize + 2);
  let y = 186 + nameSize + 48;
  ctx.fillStyle = INK;
  fitFont(ctx, `${article(o.kind)} ${o.kind}`, 500, 30, tw, 18);
  ctx.fillText(ellipsize(ctx, `${article(o.kind)} ${o.kind}`, tw), tx, y);
  y += 40;
  ctx.fillStyle = PINE;
  fitFont(ctx, `from ${o.village}`, 600, 26, tw, 16);
  ctx.fillText(ellipsize(ctx, `from ${o.village}`, tw), tx, y);
  if (o.artist) {
    y += 36;
    ctx.fillStyle = INK_SOFT;
    ctx.font = `500 24px ${FONT}`;
    ctx.fillText(ellipsize(ctx, `drawn by ${o.artist}`, tw), tx, y);
  }
  ctaPill(ctx, tx, 470, tw, o.host);

  return { canvas, blob: await toBlob(canvas) };
}

// ---------------------------------------------------------------------------
// Village card

export interface VillageCardInput {
  /** A frame of the live village (any size; cover-fitted). */
  snapshot: HTMLCanvasElement | null;
  /** A few drawings to pin up as polaroids. */
  drawings: Img[];
  village: string;
  count: number;
  host: string;
  palette: CardPalette;
}

export async function renderVillageCard(o: VillageCardInput): Promise<{ canvas: HTMLCanvasElement; blob: Blob }> {
  await fontsReady();
  const W = SHARE_CARD_W, H = SHARE_CARD_H;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d")!;
  if (o.snapshot && o.snapshot.width > 0) {
    const s = o.snapshot;
    const k = Math.max(W / s.width, H / s.height);
    ctx.drawImage(s, (W - s.width * k) / 2, (H - s.height * k) / 2, s.width * k, s.height * k);
  } else {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, o.palette.skyTop);
    g.addColorStop(1, o.palette.skyBottom);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  // Polaroids of a few drawings along the right.
  const pins = o.drawings.slice(0, 3);
  pins.forEach((d, i) => {
    const cx = W - 140 - i * 150, cy = 150 + (i % 2) * 40;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate([0.08, -0.06, 0.1][i]!);
    ctx.shadowColor = "rgba(42,44,72,0.3)";
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = "#fff";
    rr(ctx, -66, -70, 132, 152, 8);
    ctx.fill();
    ctx.shadowColor = "transparent";
    const k = Math.min(108 / d.width, 108 / d.height);
    ctx.drawImage(d, -d.width * k / 2, -12 - d.height * k / 2, d.width * k, d.height * k);
    ctx.restore();
  });

  // Invitation panel.
  const px = 48, py = 196, pw = 600, ph = 390;
  ctx.save();
  ctx.shadowColor = "rgba(42,44,72,0.3)";
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 14;
  ctx.fillStyle = "rgba(255,250,244,0.96)";
  rr(ctx, px, py, pw, ph, 34);
  ctx.fill();
  ctx.restore();
  ctx.lineWidth = 5;
  ctx.strokeStyle = "#fff";
  rr(ctx, px, py, pw, ph, 34);
  ctx.stroke();

  const tx = px + 36, tw = pw - 72;
  wordmark(ctx, tx, py + 66, 32);
  ctx.fillStyle = INK_SOFT;
  ctx.font = `500 28px ${FONT}`;
  ctx.fillText("Come see the village we drew!", tx, py + 120);
  const ns = fitFont(ctx, o.village, 700, 58, tw, 30);
  let y = py + 120 + ns + 6;
  ctx.fillStyle = BERRY;
  ctx.fillText(ellipsize(ctx, o.village, tw), tx, y);
  y += 40;
  ctx.fillStyle = INK;
  ctx.font = `500 24px ${FONT}`;
  const n = o.count;
  ctx.fillText(n > 0 ? `${n} drawing${n === 1 ? "" : "s"} came to life here` : "Every character here started on paper", tx, y);
  ctaPill(ctx, tx, py + ph - 136, tw, o.host, "✏️ Make your own Sketch Village");
  return { canvas, blob: await toBlob(canvas) };
}

// ---------------------------------------------------------------------------
// Video clip

export function clipSupported(): boolean {
  return typeof MediaRecorder !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function";
}

function clipMime(): { mime: string; ext: string } | null {
  for (const [mime, ext] of [
    ["video/mp4;codecs=avc1", "mp4"],
    ["video/mp4", "mp4"],
    ["video/webm;codecs=vp9", "webm"],
    ["video/webm;codecs=vp8", "webm"],
    ["video/webm", "webm"],
  ] as const) {
    if (MediaRecorder.isTypeSupported(mime)) return { mime, ext };
  }
  return null;
}

/** Records ~4 s of the character spinning and hopping, as a square clip. */
export async function recordCharacterClip(o: CharacterCardInput, seconds = 4, onProgress?: (k: number) => void): Promise<{ blob: Blob; ext: string; type: string } | null> {
  if (!clipSupported()) return null;
  const fmt = clipMime();
  if (!fmt) return null;
  await fontsReady();
  const S = 720;
  const canvas = document.createElement("canvas");
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext("2d")!;

  // Pre-render static background & foreground layers once instead of redrawing shadows/dots/text every frame.
  const bgCanvas = document.createElement("canvas");
  bgCanvas.width = S;
  bgCanvas.height = S;
  const bgCtx = bgCanvas.getContext("2d")!;
  paperBackground(bgCtx, S, S);
  bubble(bgCtx, S / 2, 360, 250, o.palette);

  const fgCanvas = document.createElement("canvas");
  fgCanvas.width = S;
  fgCanvas.height = S;
  const fgCtx = fgCanvas.getContext("2d")!;
  paper(fgCtx, o.drawing, 118, 130, 160, 180, -0.1);
  twinkle(fgCtx, 640, 200, 10, "#ffffff");
  fgCtx.fillStyle = "rgba(255,250,244,0.95)";
  rr(fgCtx, 40, 600, S - 80, 92, 26);
  fgCtx.fill();
  fgCtx.textAlign = "center";
  const line = `Meet ${o.name}!`;
  fitFont(fgCtx, line, 700, 40, S - 140, 20);
  fgCtx.fillStyle = BERRY;
  fgCtx.fillText(line, S / 2, 642);
  fitFont(fgCtx, `Draw your own at ${o.host}`, 500, 22, S - 140, 12);
  fgCtx.fillStyle = INK_SOFT;
  fgCtx.fillText(`Draw your own at ${o.host}`, S / 2, 676);
  fgCtx.textAlign = "left";
  fgCtx.font = `700 26px ${FONT}`;
  star(fgCtx, 470, 22, 34, GOLD, BERRY);
  fgCtx.fillStyle = INK;
  fgCtx.fillText(BRAND, 510, 50);

  const draw = (t: number) => {
    ctx.drawImage(bgCanvas, 0, 0);
    // Two hops, then a happy spin.
    const k = t / seconds;
    const hopPhase = (t * 1.6) % 1;
    const hop = k < 0.55 ? Math.sin(hopPhase * Math.PI) : 0;
    const squash = k < 0.55 ? (hopPhase < 0.12 || hopPhase > 0.9 ? 0.08 : -0.04) : 0;
    const spinK = Math.max(0, Math.min(1, (k - 0.55) / 0.35));
    const ease = spinK < 0.5 ? 2 * spinK * spinK : 1 - Math.pow(-2 * spinK + 2, 2) / 2;
    const yaw = -0.4 + Math.sin(t * 2.2) * 0.25 * (1 - spinK) + ease * Math.PI * 2;
    const r = renderSubject(o.subject, 720, { yaw, hop, squash, tilt: Math.sin(t * 5) * 0.05 * (1 - spinK) });
    ctx.drawImage(r, S / 2 - 310, 360 - 330, 620, 620);
    ctx.drawImage(fgCanvas, 0, 0);
    twinkle(ctx, 600, 110 + Math.sin(t * 3) * 6, 18);
  };

  draw(0);
  const stream = canvas.captureStream(30);
  const rec = new MediaRecorder(stream, { mimeType: fmt.mime, videoBitsPerSecond: 3_000_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise<void>((res) => (rec.onstop = () => res()));
  rec.start(250);
  const t0 = performance.now();
  let lastFrameAt = t0;
  await new Promise<void>((res) => {
    const tick = (now: number) => {
      const t = (now - t0) / 1000;
      if (t >= seconds) {
        draw(seconds);
        onProgress?.(1);
        return res();
      }
      // Match the 30fps capture stream instead of rendering 60–120fps on high-refresh displays.
      if (now - lastFrameAt >= 31) {
        lastFrameAt = now;
        draw(t);
        onProgress?.(Math.min(1, t / seconds));
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  rec.stop();
  await done;
  stream.getTracks().forEach((tr) => tr.stop());
  const type = fmt.mime.split(";")[0]!;
  return { blob: new Blob(chunks, { type }), ext: fmt.ext, type };
}
