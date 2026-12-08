/**
 * Gives a cut-out drawing a soft, rounded body with real joints.
 *
 * The silhouette becomes a fine grid, puffed up so that arms and legs turn into
 * round tubes and tummies into cushions. Rig points (see shared.ts) become bones;
 * every grid point follows the bones it is closest to *through the body*, so a
 * raised arm bends at the shoulder instead of tearing the picture. Blinking and
 * talking squash and stretch the child's own eyes and mouth.
 *
 * Skinning runs on the CPU and writes into the geometry's arrays in place; the
 * renderer picks the result up through `geometry.userData.live`.
 */
import * as THREE from "three";
import { components, dilate, distanceTo, erode, fillUnknown } from "./lift.ts";
import type { Facing, Rig, RigPoint } from "./shared.ts";

type Img = CanvasImageSource & { width: number; height: number };

/** Read by the Filament bridge: re-uploads these arrays whenever `version` changes. */
export interface LiveGeometry {
  version: number;
  positions: Float32Array;
  /** Packed tangent frames (one quaternion per vertex). */
  quats: Int16Array;
  /** xyz = normal, for the ink outline. */
  outline: Float32Array;
  /** How far moving parts can reach outside the resting shape. */
  pad: number;
}

export type BoneRole = "body" | "head" | "arm" | "leg" | "wing" | "tail" | "floppy";

export interface Bone {
  role: BoneRole;
  parent: number;
  /** Joint and tip, in body space (height 1, feet at y 0, centred on x). */
  x: number;
  y: number;
  dx: number;
  dy: number;
  length: number;
  /** 0 = glued along the body, 1 = free to swing. */
  freedom: number;
  /** -1 viewer's left, 1 viewer's right. */
  side: -1 | 1;
  /** Order among bones of the same role, left to right. */
  order: number;
  /** Pose for this frame: swing in the picture plane, and toward (+) / away (-) from the viewer. */
  turn: number;
  fold: number;
  /** Smoothed copies that are actually drawn. */
  _turn: number;
  _fold: number;
  m: Float32Array;
}

interface FaceWarp {
  /** Vertex, and how far it moves in y when the eye/mouth is fully shut. */
  index: Uint16Array | Uint32Array;
  shift: Float32Array;
}

export interface Puppet {
  geometry: THREE.BufferGeometry;
  live: LiveGeometry;
  texture: THREE.CanvasTexture;
  aspect: number;
  /** Deepest front half-thickness. */
  depth: number;
  bones: Bone[];
  rest: Float32Array;
  restNormal: Float32Array;
  boneA: Uint8Array;
  boneB: Uint8Array;
  weightA: Float32Array;
  eyes: FaceWarp | null;
  jaw: FaceWarp | null;
  /** Where a mouth can be shown when the drawn one is only a line. */
  mouth: { x: number; y: number; z: number; w: number; h: number; open: boolean } | null;
  /** A good spot for googly eyes if the drawing has none. */
  faceSpot: { x: number; y: number; z: number; r: number };
  dominant: [number, number, number];
  /** Pose inputs, set by the creature each frame. */
  blink: number;
  jawOpen: number;
  bend: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

const PAD = 3;
/** Sub-samples per grid cell when reading the silhouette. */
const SUB = 4;

export interface PuppetOptions {
  facing: Facing;
  /** Grid cells along the longest side. */
  resolution: number;
  textureSize: number;
  anisotropy: number;
}

// ---------------------------------------------------------------------------
// Silhouette

/** Reads the alpha mask at SUB samples per cell, trims stray hairs and fattens stick-thin limbs. */
function readMask(image: Img, gw: number, gh: number): { mask: Uint8Array; W: number; H: number } {
  const W = (gw + PAD * 2) * SUB, H = (gh + PAD * 2) * SUB;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, PAD * SUB, PAD * SUB, gw * SUB, gh * SUB);
  const data = ctx.getImageData(0, 0, W, H).data;
  const raw = new Uint8Array(W * H);
  for (let i = 0; i < raw.length; i++) raw[i] = data[i * 4 + 3]! > 110 ? 1 : 0;

  const core = dilate(erode(raw, W, H, SUB * 1.05), W, H, SUB * 1.35);
  const thin = new Uint8Array(W * H);
  for (let i = 0; i < raw.length; i++) thin[i] = raw[i] && !core[i] ? 1 : 0;
  const parts = components(thin, W, H);
  const span = Math.max(gw, gh) * SUB;
  const limb = new Uint8Array(W * H);
  const mask = new Uint8Array(W * H);
  for (let i = 0; i < raw.length; i++) {
    const id = parts.label[i]!;
    if (!raw[i]) continue;
    if (!id) {
      mask[i] = 1;
      continue;
    }
    const b = parts.blobs[id - 1]!;
    // Long thin bits are twig arms and antennae; short ones are stray crayon ends.
    if (Math.hypot(b.x1 - b.x0, b.y1 - b.y0) > span * 0.055) limb[i] = 1;
  }
  const fat = dilate(limb, W, H, SUB * 1.15);
  let any = false;
  for (let i = 0; i < raw.length; i++) {
    if (fat[i]) mask[i] = 1;
    any ||= mask[i] === 1;
  }
  return { mask: any ? mask : raw, W, H };
}

// ---------------------------------------------------------------------------
// Texture: the drawing on the left, the back of the character on the right

/** Per brightness (0-255): how much to dim a colour, and how much of its colourfulness to keep. */
const DIM = new Float32Array(256).map((_, v) => {
  const x = v / 255;
  return v === 0 ? 1 : 1 - (240 * Math.pow(x, 2.5) * (1 - x)) / v;
});
const KEEP = new Float32Array(256).map((_, v) => 1 - 0.56 * Math.sqrt((v / 255) * (1 - v / 255)));

/**
 * The village's warm light and colour grading brighten mid-tones and turn browns orange, which
 * would change the skin colour a child picked. This is the opposite, measured with a colour
 * chart, so a drawing looks the same in the snow as it does on paper.
 */
function undoVillageLight(r: number, g: number, b: number, out: Uint8ClampedArray, at: number) {
  const v = Math.max(0, Math.min(255, Math.max(r, g, b) | 0));
  const dim = DIM[v]!, keep = KEEP[v]!;
  const l = (0.299 * r + 0.587 * g + 0.114 * b) * (1 - keep);
  out[at] = (r * keep + l) * dim;
  out[at + 1] = (g * keep + l) * dim;
  out[at + 2] = (b * keep + l) * dim;
}

function puppetTexture(image: Img, rig: Rig, opts: PuppetOptions): { texture: THREE.CanvasTexture; hasBack: boolean; dominant: [number, number, number] } {
  const s = Math.min(1, opts.textureSize / Math.max(image.width, image.height));
  const w = Math.max(4, Math.round(image.width * s)), h = Math.max(4, Math.round(image.height * s));
  const hasBack = opts.facing === "front" && (rig.eyes.length > 0 || rig.mouth !== null);
  const canvas = document.createElement("canvas");
  canvas.width = hasBack ? w * 2 : w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const rgb = new Float32Array(w * h * 3);
  const known = new Float32Array(w * h);
  let sr = 0, sg = 0, sb = 0, sn = 1e-6;
  for (let i = 0; i < w * h; i++) {
    const r = d[i * 4]!, g = d[i * 4 + 1]!, b = d[i * 4 + 2]!, a = d[i * 4 + 3]! / 255;
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = g;
    rgb[i * 3 + 2] = b;
    known[i] = a > 0.95 ? 1 : a > 0.5 ? 0.15 : 0;
    const chroma = a * (Math.max(r, g, b) - Math.min(r, g, b));
    if (chroma > 30) {
      sr += r * chroma;
      sg += g * chroma;
      sb += b * chroma;
      sn += chroma;
    }
  }
  // The drawn outline sits right where the body curves away, and would smear into a thick
  // black seam down the sides. The renderer inks the silhouette anyway, so on chunky parts
  // let the colour inside run over the edge. Stick arms and legs are all ink: they stay.
  {
    // The masks only steer which pixels count, so a third of the resolution is plenty.
    const q = Math.max(1, Math.round(Math.max(w, h) / 210));
    const mw = Math.ceil(w / q) + 2, mh = Math.ceil(h / q) + 2, size = Math.max(mw, mh), band = size * 0.034;
    const solid = new Uint8Array(mw * mh);
    for (let y = 0; y < mh - 2; y++) {
      for (let x = 0; x < mw - 2; x++) solid[(y + 1) * mw + x + 1] = known[Math.min(h - 1, y * q + (q >> 1)) * w + Math.min(w - 1, x * q + (q >> 1))]! > 0 ? 1 : 0;
    }
    const depth = distanceTo(solid.map((v) => (v ? 0 : 1)), mw, mh);
    const chunky = dilate(erode(solid, mw, mh, size * 0.042), mw, mh, size * 0.047);
    for (let i = 0; i < w * h; i++) {
      if (known[i] === 0) continue;
      const j = (((i / w / q) | 0) + 1) * mw + (((i % w) / q) | 0) + 1;
      if (!chunky[j] || depth[j]! > band) continue;
      const r = rgb[i * 3]!, g = rgb[i * 3 + 1]!, b = rgb[i * 3 + 2]!;
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      if (l < 150 && Math.max(r, g, b) - Math.min(r, g, b) < 70) known[i] = l < 120 ? 0 : 0.03;
      // A paper-white sliver outside the line goes with it.
      else if (depth[j]! < band * 0.45) known[i] = Math.min(known[i]!, 0.12);
    }
  }
  const front = rgb.slice();
  fillUnknown(front, known, w, h);
  const write = (src: Float32Array) => {
    for (let i = 0; i < w * h; i++) {
      undoVillageLight(src[i * 3]!, src[i * 3 + 1]!, src[i * 3 + 2]!, d, i * 4);
      d[i * 4 + 3] = 255;
    }
  };
  write(front);
  ctx.putImageData(img, 0, 0);

  if (hasBack) {
    // Nobody has a face on the back of their head: melt it into the colours around it,
    // then scribble over with those same colours so it still looks like crayon.
    const spots = [...rig.eyes, ...(rig.mouth ? [rig.mouth] : [])].map((e) => ({
      x: (e.c[0] / 1000) * w,
      y: (e.c[1] / 1000) * h,
      rx: Math.max(5, (e.w / 2000) * w * 1.75),
      ry: Math.max(5, (e.h / 2000) * h * 1.75),
    }));
    const pts: Array<[number, number]> = [];
    for (const e of spots) for (let a = 0; a < 12; a++) pts.push([e.x + Math.cos((a / 6) * Math.PI) * e.rx, e.y + Math.sin((a / 6) * Math.PI) * e.ry]);
    const hull = convexHull(pts);
    const cx = hull.reduce((n, p) => n + p[0], 0) / hull.length, cy = hull.reduce((n, p) => n + p[1], 0) / hull.length;
    const trace = (grow: number) => {
      const path = new Path2D();
      hull.forEach(([x, y], i) => path[i ? "lineTo" : "moveTo"](cx + (x - cx) * grow, cy + (y - cy) * grow));
      path.closePath();
      return path;
    };
    const m = document.createElement("canvas");
    m.width = w;
    m.height = h;
    const mctx = m.getContext("2d", { willReadFrequently: true })!;
    mctx.fillStyle = "#0f0";
    mctx.fill(trace(1.36));
    mctx.fillStyle = "#f00";
    mctx.fill(trace(1));
    const zone = mctx.getImageData(0, 0, w, h).data;
    // From behind you see hair, hat or fur: take the colour that rules just above the face.
    const ys = hull.map((p) => p[1]), xs = hull.map((p) => p[0]);
    const top = Math.min(...ys), tall = Math.max(...ys) - top, left = Math.min(...xs), wide = Math.max(...xs) - left;
    const bins = new Map<number, number[]>();
    const collect = (inZone: (x: number, y: number, i: number) => boolean) => {
      for (let i = 0; i < w * h; i += 2) {
        if (known[i]! < 1) continue;
        const r = rgb[i * 3]!, g = rgb[i * 3 + 1]!, b = rgb[i * 3 + 2]!;
        if (r + g + b < 170 || !inZone(i % w, (i / w) | 0, i)) continue;
        const key = (r >> 6) * 16 + (g >> 6) * 4 + (b >> 6);
        (bins.get(key) ?? bins.set(key, []).get(key)!).push(i);
      }
    };
    collect((x, y, i) => zone[i * 4]! < 128 && y < top + tall * 0.25 && y > top - Math.max(tall * 0.8, h * 0.06) && x > left + wide * 0.12 && x < left + wide * 0.88);
    if ([...bins.values()].reduce((n, l) => n + l.length, 0) < 40) collect((_x, _y, i) => zone[i * 4]! < 128 && zone[i * 4 + 1]! > 128);
    // The forehead is skin, not hair. (A white face is usually just paper, so it doesn't count.)
    const skin = new Map<number, number>();
    for (let i = 0; i < w * h; i += 3) {
      if (zone[i * 4]! < 128 || known[i]! < 1) continue;
      const key = (rgb[i * 3]! >> 6) * 16 + (rgb[i * 3 + 1]! >> 6) * 4 + (rgb[i * 3 + 2]! >> 6);
      if (key > 5) skin.set(key, (skin.get(key) ?? 0) + 1);
    }
    const skinKey = [...skin].sort((p, q) => q[1] - p[1])[0]?.[0] ?? -1;
    const seen = [...bins.values()].reduce((n, l) => n + l.length, 0);
    // Crayon leaves paper showing through, so colour beats white unless white clearly wins.
    const weight = ([key, l]: [number, number[]]) =>
      l.length * (key === 63 ? 0.6 : key === skinKey && bins.size > 1 && [...bins].some(([k, o]) => k !== skinKey && k !== 63 && o.length > seen * 0.12) ? 0.1 : 1);
    const rule = [...bins].sort((p, q) => weight(q) - weight(p))[0]?.[1] ?? [];
    const back = rgb.slice();
    const backKnown = known.slice();
    if (rule.length > 0) {
      const c = [0, 0, 0];
      for (const i of rule) for (let k = 0; k < 3; k++) c[k]! += rgb[i * 3 + k]! / rule.length;
      for (let i = 0; i < w * h; i++) {
        const k = Math.min(1, zone[i * 4]! / 255 + zone[i * 4 + 1]! / 255);
        if (k < 0.5) continue;
        back.set(c, i * 3);
        backKnown[i] = 1;
      }
    }
    fillUnknown(back, backKnown, w, h);
    write(back);
    ctx.putImageData(img, w, 0);
    if (rule.length > 0) {
      const shades = [...bins.values()].sort((p, q) => q.length - p.length).slice(0, 2).flat();
      const rx = wide * 0.72, ry = tall * 0.72;
      ctx.save();
      ctx.translate(w, 0);
      ctx.clip(trace(1.36));
      ctx.lineWidth = Math.max(1.4, w / 150);
      ctx.lineCap = "round";
      let seed = 7;
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const ink = new Uint8ClampedArray(3);
      for (let k = 0; k < 520; k++) {
        const from = rnd() < 0.86 ? rule : shades;
        const i = from[Math.floor(rnd() * from.length)]!;
        ctx.globalAlpha = from === rule ? 0.75 : 0.4;
        undoVillageLight(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!, ink, 0);
        ctx.strokeStyle = `rgb(${ink.join()})`;
        const x = cx + (rnd() * 2 - 1) * rx, y = cy + (rnd() * 2 - 1) * ry;
        const len = w * (0.02 + rnd() * 0.04), a = -1.3 + rnd() * 0.45;
        ctx.beginPath();
        ctx.moveTo(x - Math.cos(a) * len, y - Math.sin(a) * len);
        ctx.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = opts.anisotropy;
  return { texture, hasBack, dominant: [sr / sn, sg / sn, sb / sn] };
}

function convexHull(points: Array<[number, number]>): Array<[number, number]> {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (pts: Array<[number, number]>) => {
    const out: Array<[number, number]> = [];
    for (const q of pts) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, q) <= 0) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  return [...half(p), ...half(p.reverse())];
}

// ---------------------------------------------------------------------------
// Build

export function buildPuppet(image: Img, rig: Rig, opts: PuppetOptions): Puppet {
  const scale = opts.resolution / Math.max(image.width, image.height);
  const gw = Math.max(6, Math.round(image.width * scale)), gh = Math.max(6, Math.round(image.height * scale));
  const fine = readMask(image, gw, gh);
  const W = gw + PAD * 2, H = gh + PAD * 2, N = W * H;

  // Coverage per grid point (a small soft box around it).
  const cover = new Float32Array(N);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let n = 0;
      for (let sy = 0; sy < SUB; sy++) for (let sx = 0; sx < SUB; sx++) n += fine.mask[(y * SUB + sy) * fine.W + x * SUB + sx]!;
      cover[y * W + x] = n / (SUB * SUB);
    }
  }
  const field = new Float32Array(N);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      field[i] =
        (cover[i]! * 4 + (cover[i - 1]! + cover[i + 1]! + cover[i - W]! + cover[i + W]!) * 2 + cover[i - W - 1]! + cover[i - W + 1]! + cover[i + W - 1]! + cover[i + W + 1]!) / 16;
    }
  }
  const inside = new Uint8Array(N);
  let count = 0;
  for (let i = 0; i < N; i++) {
    if (field[i]! > 0.46) {
      inside[i] = 1;
      count++;
    }
  }
  if (count < 9) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const i = ((H >> 1) + dy) * W + (W >> 1) + dx;
        if (!inside[i]) count++;
        inside[i] = 1;
      }
    }
  }
  const edge = new Uint8Array(N);
  const interior: number[] = [];
  const rim: number[] = [];
  for (let i = 0; i < N; i++) {
    if (!inside[i]) continue;
    if (inside[i - 1] && inside[i + 1] && inside[i - W] && inside[i + W]) interior.push(i);
    else {
      edge[i] = 1;
      rim.push(i);
    }
  }

  // Puff: solve a soap film over the silhouette; its square root makes tubes and balls.
  const film = new Float32Array(N);
  const sweeps = Math.round(opts.resolution * 1.4);
  for (let it = 0; it < sweeps; it++) {
    for (const i of interior) {
      const v = (film[i - 1]! + film[i + 1]! + film[i - W]! + film[i + W]! + 4) / 4;
      film[i]! += (v - film[i]!) * 1.86;
    }
  }
  const maxH = Math.max(gw, gh) * 0.2;
  const puff = new Float32Array(N);
  for (const i of interior) {
    const ball = Math.sqrt(Math.max(0, film[i]!)) * 0.92;
    puff[i] = maxH * (1 - Math.exp(-ball / maxH)) + 0.25;
  }
  for (let it = 0; it < 2; it++) {
    for (const i of interior) puff[i] = puff[i]! * 0.5 + (puff[i - 1]! + puff[i + 1]! + puff[i - W]! + puff[i + W]!) * 0.125;
  }

  // Slide the rim onto the true outline so the grid's staircase disappears.
  const px = new Float32Array(N), py = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    px[i] = i % W;
    py[i] = (i / W) | 0;
  }
  for (const i of rim) {
    const gx = (field[i + 1]! - field[i - 1]!) / 2, gy = (field[i + W]! - field[i - W]!) / 2;
    const k = (0.42 - field[i]!) / Math.max(0.03, gx * gx + gy * gy);
    px[i]! += clamp(gx * k, -0.75, 0.75);
    py[i]! += clamp(gy * k, -0.75, 0.75);
  }
  const relax = (weight: number) => {
    const nx = rim.map((i) => {
      let sx = 0, sy = 0, c = 0;
      for (const j of [i - W - 1, i - W, i - W + 1, i - 1, i + 1, i + W - 1, i + W, i + W + 1]) {
        if (!edge[j]) continue;
        sx += px[j]!;
        sy += py[j]!;
        c++;
      }
      return c < 2 ? ([px[i]!, py[i]!] as const) : ([px[i]! + (sx / c - px[i]!) * weight, py[i]! + (sy / c - py[i]!) * weight] as const);
    });
    rim.forEach((i, k) => {
      px[i] = nx[k]![0];
      py[i] = nx[k]![1];
    });
  };
  for (let it = 0; it < 3; it++) {
    relax(0.45);
    relax(-0.3);
  }

  // Grid -> body space.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, top = 0;
  for (let i = 0; i < N; i++) {
    if (!inside[i]) continue;
    minX = Math.min(minX, px[i]!);
    maxX = Math.max(maxX, px[i]!);
    minY = Math.min(minY, py[i]!);
    maxY = Math.max(maxY, py[i]!);
    top = Math.max(top, puff[i]!);
  }
  const unit = 1 / Math.max(1e-6, maxY - minY);
  const midX = (minX + maxX) / 2;
  const toX = (x: number) => (x - midX) * unit;
  const toY = (y: number) => (maxY - y) * unit;

  const { bones, owner } = buildBones(rig, { inside, W, H, N, gw, gh, toX, toY, unit });
  const { a, b, wa } = boneWeights(owner, bones.length, inside, W, N, opts.resolution);

  const tex = puppetTexture(image, rig, opts);
  const uScale = tex.hasBack ? 0.5 : 1;
  const total = count * 2;
  const rest = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);
  const boneA = new Uint8Array(total), boneB = new Uint8Array(total);
  const weightA = new Float32Array(total);
  const vert = new Int32Array(N).fill(-1);
  let n = 0;
  for (let i = 0; i < N; i++) {
    if (!inside[i]) continue;
    const k = n++;
    vert[i] = k;
    const x = toX(px[i]!), y = toY(py[i]!), z = puff[i]! * unit;
    rest.set([x, y, z], k * 3);
    rest.set([x, y, -z], (k + count) * 3);
    const u = clamp((px[i]! - PAD + 0.5) / gw, 0.002, 0.998), v = 1 - clamp((py[i]! - PAD + 0.5) / gh, 0.002, 0.998);
    uv.set([u * uScale, v], k * 2);
    uv.set([u * uScale + (tex.hasBack ? 0.5 : 0), v], (k + count) * 2);
    boneA[k] = boneA[k + count] = a[i]!;
    boneB[k] = boneB[k + count] = b[i]!;
    weightA[k] = weightA[k + count] = wa[i]!;
  }
  const idx: number[] = [];
  const tri = (p: number, q: number, r: number) => idx.push(p, q, r, r + count, q + count, p + count);
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const i = y * W + x;
      const A = vert[i]!, B = vert[i + 1]!, C = vert[i + W]!, D = vert[i + W + 1]!;
      if (A >= 0 && B >= 0 && C >= 0 && D >= 0) {
        tri(A, C, B);
        tri(B, C, D);
      } else if (A < 0 && B >= 0 && C >= 0 && D >= 0) tri(B, C, D);
      else if (B < 0 && A >= 0 && C >= 0 && D >= 0) tri(A, C, D);
      else if (C < 0 && A >= 0 && B >= 0 && D >= 0) tri(A, D, B);
      else if (D < 0 && A >= 0 && B >= 0 && C >= 0) tri(A, C, B);
    }
  }
  const geometry = new THREE.BufferGeometry();
  const position = rest.slice();
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geometry.setIndex(new THREE.BufferAttribute(total > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1));
  geometry.computeVertexNormals();
  const normal = (geometry.attributes.normal as THREE.BufferAttribute).array as Float32Array;
  // One shared normal around the rim, so the ink outline has no seam.
  for (const i of rim) {
    const f = vert[i]! * 3, k = f + count * 3;
    let x = normal[f]! + normal[k]!, y = normal[f + 1]! + normal[k + 1]!;
    const l = Math.hypot(x, y);
    if (l < 1e-4) continue;
    x /= l;
    y /= l;
    normal.set([x, y, 0], f);
    normal.set([x, y, 0], k);
  }
  geometry.computeBoundingSphere();
  const pad = bones.reduce((m, q) => Math.max(m, q.length * 0.8), 0.2);
  geometry.boundingSphere!.radius += pad;

  const depthAt = (gx: number, gy: number) => {
    const x = clamp(Math.round(gx), 1, W - 2), y = clamp(Math.round(gy), 1, H - 2);
    return puff[y * W + x]! * unit;
  };
  const gridX = (p: RigPoint) => (p[0] / 1000) * gw + PAD - 0.5;
  const gridY = (p: RigPoint) => (p[1] / 1000) * gh + PAD - 0.5;

  /** Vertices around face spots, with how far each moves when the spot is squeezed shut. */
  const warp = (spots: Array<{ c: RigPoint; w: number; h: number }>, amount: number): FaceWarp | null => {
    const index: number[] = [], shift: number[] = [];
    for (const e of spots) {
      const cx = toX(gridX(e.c)), cy = toY(gridY(e.c));
      const rx = ((e.w / 2000) * gw) * unit, ry = ((e.h / 2000) * gh) * unit;
      if (ry < unit * 0.8) continue;
      for (let k = 0; k < total; k++) {
        const x = rest[k * 3]! - cx, y = rest[k * 3 + 1]! - cy;
        const r = Math.hypot(x / (rx * 1.05), y / (ry * 1.05));
        if (r >= 1.9) continue;
        index.push(k);
        shift.push(-y * amount * (1 - smooth(0.95, 1.9, r)));
      }
    }
    return index.length ? { index: total > 65535 ? new Uint32Array(index) : new Uint16Array(index), shift: new Float32Array(shift) } : null;
  };

  // Googly eyes go on the widest part of the upper body.
  let spotI = interior[0] ?? 0, spotV = -1;
  for (const i of interior) {
    const y = toY(py[i]!);
    const v = puff[i]! * (y > 0.45 && y < 0.88 ? 1 : 0.55);
    if (v > spotV) {
      spotV = v;
      spotI = i;
    }
  }
  const mouth = rig.mouth && rig.mouth.w > 18 ? rig.mouth : null;
  const live: LiveGeometry = {
    version: 1,
    positions: position,
    quats: new Int16Array(total * 4),
    outline: new Float32Array(total * 4),
    pad,
  };
  geometry.userData.live = live;
  const puppet: Puppet = {
    geometry,
    live,
    texture: tex.texture,
    aspect: (maxX - minX) * unit,
    depth: top * unit,
    bones,
    rest,
    restNormal: normal.slice(),
    boneA,
    boneB,
    weightA,
    eyes: warp(rig.eyes, 0.9),
    jaw: mouth?.open ? warp([mouth], 0.6) : null,
    mouth: mouth && {
      x: toX(gridX(mouth.c)),
      y: toY(gridY(mouth.c)),
      z: depthAt(gridX(mouth.c), gridY(mouth.c)),
      w: (mouth.w / 1000) * gw * unit,
      h: (mouth.h / 1000) * gh * unit,
      open: mouth.open,
    },
    faceSpot: { x: toX(px[spotI]!), y: toY(py[spotI]!), z: puff[spotI]! * unit, r: clamp(Math.sqrt(film[spotI] ?? 1) * unit * 0.3, 0.045, 0.1) },
    dominant: tex.dominant,
    blink: 0,
    jawOpen: 0,
    bend: 0,
  };
  skin(puppet);
  return puppet;
}

// ---------------------------------------------------------------------------
// Skeleton

interface Grid {
  inside: Uint8Array;
  W: number;
  H: number;
  N: number;
  gw: number;
  gh: number;
  toX: (x: number) => number;
  toY: (y: number) => number;
  unit: number;
}

function buildBones(rig: Rig, g: Grid): { bones: Bone[]; owner: Uint8Array } {
  const { inside, W, H, N } = g;
  const radius = distanceTo(inside.map((v) => (v ? 0 : 1)), W, H);
  const gx = (p: RigPoint) => clamp((p[0] / 1000) * g.gw + PAD - 0.5, 1, W - 2);
  const gy = (p: RigPoint) => clamp((p[1] / 1000) * g.gh + PAD - 0.5, 1, H - 2);
  type P = [number, number];
  const at = (p: RigPoint): P => [gx(p), gy(p)];
  /** Nearest grid point inside the body. */
  const snap = (p: P): number => {
    let best = -1, bd = Infinity;
    for (let i = 0; i < N; i++) {
      if (!inside[i]) continue;
      const d = (i % W - p[0]) ** 2 + (((i / W) | 0) - p[1]) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return best;
  };
  const line = (a: P, b: P, t0 = 0, t1 = 1): number[] => {
    const out = new Set<number>();
    const steps = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 1.5));
    for (let s = 0; s <= steps; s++) {
      const t = t0 + ((t1 - t0) * s) / steps;
      const i = Math.round(a[1] + (b[1] - a[1]) * t) * W + Math.round(a[0] + (b[0] - a[0]) * t);
      if (inside[i]) out.add(i);
    }
    return [...out];
  };

  /** Who owns each grid point: nearest seed measured through the body, thick parts reaching further. */
  const claim = (seeds: number[][]): Uint8Array => {
    const own = new Uint8Array(N).fill(255);
    const dist = new Float32Array(N).fill(Infinity);
    const buckets: number[][] = [];
    const OFFSET = 60, RES = 4;
    const put = (i: number, d: number, who: number) => {
      if (d >= dist[i]!) return;
      dist[i] = d;
      own[i] = who;
      (buckets[Math.max(0, Math.round((d + OFFSET) * RES))] ??= []).push(i);
    };
    seeds.forEach((list, who) => list.forEach((i) => put(i, -Math.min(OFFSET - 1, radius[i]! * 0.9), who)));
    for (let q = 0; q < buckets.length; q++) {
      const bucket = buckets[q];
      if (!bucket) continue;
      for (let k = 0; k < bucket.length; k++) {
        const i = bucket[k]!;
        const d = dist[i]!;
        if (Math.max(0, Math.round((d + OFFSET) * RES)) !== q) continue;
        for (const [j, step] of [[i - 1, 1], [i + 1, 1], [i - W, 1], [i + W, 1], [i - W - 1, 1.414], [i - W + 1, 1.414], [i + W - 1, 1.414], [i + W + 1, 1.414]] as const) {
          if (inside[j]) put(j, d + step, own[i]!);
        }
      }
    }
    // Pieces that float free of the body just ride along with it.
    for (let i = 0; i < N; i++) if (inside[i] && own[i] === 255) own[i] = 0;
    return own;
  };

  // Body: from the neck through every shoulder and hip.
  const joints = [...rig.arms, ...rig.legs, ...rig.wings, ...rig.tails].map((b) => at(b.from));
  const eyes = rig.eyes.map((e) => at(e.c));
  const mean = (ps: P[]): P => [ps.reduce((n, p) => n + p[0], 0) / ps.length, ps.reduce((n, p) => n + p[1], 0) / ps.length];
  const face: P | null = eyes.length ? mean(eyes) : rig.mouth ? at(rig.mouth.c) : null;
  let neck = rig.neck && face ? at(rig.neck) : null;
  if (neck && face && Math.hypot(neck[0] - face[0], neck[1] - face[1]) < 3) neck = null;
  let thickest = 0;
  for (let i = 0; i < N; i++) if (inside[i] && radius[i]! > radius[thickest]!) thickest = i;
  const core: P = [thickest % W, (thickest / W) | 0];

  const bodySeeds: number[] = [];
  const headSeeds: number[] = [];
  if (neck && face) {
    const ux = neck[0] - face[0], uy = neck[1] - face[1];
    const ul = Math.hypot(ux, uy);
    // Middle of everything below the neck.
    let sx = 0, sy = 0, sn = 0;
    for (let i = 0; i < N; i++) {
      if (!inside[i]) continue;
      const x = i % W - neck[0], y = ((i / W) | 0) - neck[1];
      if ((x * ux + y * uy) / ul > 1) {
        sx += i % W;
        sy += (i / W) | 0;
        sn++;
      }
    }
    if (sn < 12) neck = null;
    else {
      const trunk: P = [sx / sn, sy / sn];
      const from: P = [neck[0] + (ux / ul) * 1.5, neck[1] + (uy / ul) * 1.5];
      bodySeeds.push(...line(from, trunk), snap(trunk));
      for (const j of joints) {
        // Joints drawn up on the head side belong to the head.
        if (((j[0] - neck[0]) * ux + (j[1] - neck[1]) * uy) / ul > -2) bodySeeds.push(...line(trunk, j));
      }
      const crown: P = [face[0] - ux * 0.5, face[1] - uy * 0.5];
      headSeeds.push(...line([neck[0] - (ux / ul) * 2, neck[1] - (uy / ul) * 2], crown), ...eyes.map(snap));
    }
  }
  if (!neck) {
    bodySeeds.push(thickest);
    for (const j of joints) bodySeeds.push(...line(core, j));
    for (const e of eyes) bodySeeds.push(snap(e));
  }
  const makeBone = (role: BoneRole, from: P, to: P, parent: number): Bone => {
    const dx = (to[0] - from[0]) * g.unit, dy = -(to[1] - from[1]) * g.unit;
    const length = Math.hypot(dx, dy) || 1e-3;
    return {
      role, parent, x: g.toX(from[0]), y: g.toY(from[1]), dx: dx / length, dy: dy / length, length,
      freedom: 1, side: to[0] < from[0] ? -1 : 1, order: 0, turn: 0, fold: 0, _turn: 0, _fold: 0, m: new Float32Array(12),
    };
  };
  const bones: Bone[] = [makeBone("body", core, [core[0], core[1] - 1], 0)];
  const seeds: number[][] = [bodySeeds.length ? bodySeeds : [thickest]];
  if (neck && face) {
    bones.push(makeBone("head", neck, face, 0));
    seeds.push(headSeeds.filter((i) => i >= 0));
  }
  const trunkOwner = claim(seeds);

  const add = (role: BoneRole, list: Rig["arms"], start: number) => {
    for (const b of list) {
      let from = at(b.from), to = at(b.to);
      const tip = snap(to);
      if (tip < 0 || bones.length >= 24) continue;
      to = [tip % W, (tip / W) | 0];
      if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 3) continue;
      const cells = line(from, to, start, 1);
      cells.push(tip);
      const base = snap(from);
      if (role === "floppy" && Math.hypot(to[0] - from[0], to[1] - from[1]) < 4) from = [base % W, (base / W) | 0];
      bones.push(makeBone(role, from, to, trunkOwner[base]!));
      seeds.push(cells);
    }
  };
  add("arm", rig.arms, 0.3);
  add("leg", rig.legs, 0.3);
  add("wing", rig.wings, 0.3);
  add("tail", rig.tails, 0.3);
  add("floppy", rig.floppy, 0.35);
  for (const role of ["arm", "leg", "wing", "tail", "floppy"] as const) {
    bones.filter((b) => b.role === role).sort((p, q) => p.x + p.dx * p.length * 0.5 - q.x - q.dx * q.length * 0.5).forEach((b, i) => (b.order = i));
  }
  const owner = claim(seeds);

  // A limb drawn pressed against the body can only wiggle; one with air around it can swing.
  bones.forEach((b, k) => {
    if (k === 0 || b.role === "head") return;
    const jx = b.x, jy = b.y;
    let touch = 0;
    for (let i = 0; i < N; i++) {
      if (owner[i] !== k || !inside[i]) continue;
      const x = g.toX(i % W) - jx, y = g.toY((i / W) | 0) - jy;
      if (x * b.dx + y * b.dy < b.length * 0.38) continue;
      for (const j of [i - 1, i + 1, i - W, i + W]) {
        if (inside[j] && owner[j] !== k) {
          touch += g.unit;
          break;
        }
      }
    }
    b.freedom = clamp(1 - (touch / Math.max(0.02, b.length * 0.62)) * 0.7, 0.12, 1);
  });
  return { bones, owner };
}

/** Blurs ownership inside the body so joints bend softly, then keeps the two strongest bones. */
function boneWeights(owner: Uint8Array, count: number, inside: Uint8Array, W: number, N: number, resolution: number) {
  const a = new Uint8Array(N), b = new Uint8Array(N), wa = new Float32Array(N).fill(1);
  if (count < 2) return { a, b, wa };
  const cells: number[] = [];
  for (let i = 0; i < N; i++) if (inside[i]) cells.push(i);
  const best = new Float32Array(N).fill(-1), second = new Float32Array(N).fill(-1);
  let cur = new Float32Array(N), next = new Float32Array(N);
  const passes = Math.round(resolution / 9);
  for (let k = 0; k < count; k++) {
    for (const i of cells) cur[i] = owner[i] === k ? 1 : 0;
    for (let it = 0; it < passes; it++) {
      for (const i of cells) {
        let s = cur[i]! * 2, n = 2;
        for (const j of [i - 1, i + 1, i - W, i + W]) {
          if (inside[j]) {
            s += cur[j]!;
            n++;
          }
        }
        next[i] = s / n;
      }
      [cur, next] = [next, cur];
    }
    for (const i of cells) {
      const v = cur[i]!;
      if (v > best[i]!) {
        second[i] = best[i]!;
        b[i] = a[i]!;
        best[i] = v;
        a[i] = k;
      } else if (v > second[i]!) {
        second[i] = v;
        b[i] = k;
      }
    }
  }
  for (const i of cells) wa[i] = second[i]! <= 0.002 ? 1 : best[i]! / (best[i]! + second[i]!);
  return { a, b, wa };
}

// ---------------------------------------------------------------------------
// Skinning

const _local = new Float32Array(12);

/** out = p * l for 3x4 row-major matrices. */
function multiply(p: Float32Array, l: Float32Array, out: Float32Array) {
  for (let r = 0; r < 3; r++) {
    const a = p[r * 4]!, b = p[r * 4 + 1]!, c = p[r * 4 + 2]!, t = p[r * 4 + 3]!;
    out[r * 4] = a * l[0]! + b * l[4]! + c * l[8]!;
    out[r * 4 + 1] = a * l[1]! + b * l[5]! + c * l[9]!;
    out[r * 4 + 2] = a * l[2]! + b * l[6]! + c * l[10]!;
    out[r * 4 + 3] = a * l[3]! + b * l[7]! + c * l[11]! + t;
  }
}

function boneMatrix(b: Bone, parent: Float32Array | null) {
  // Fold around the in-plane axis across the bone (tip toward +z), then turn in the picture plane.
  const cf = Math.cos(b._fold), sf = Math.sin(b._fold), ct = Math.cos(b._turn), st = Math.sin(b._turn);
  const ax = b.dy, ay = -b.dx, k = 1 - cf;
  const f00 = cf + ax * ax * k, f01 = ax * ay * k, f02 = ay * sf;
  const f10 = f01, f11 = cf + ay * ay * k, f12 = -ax * sf;
  const f20 = -ay * sf, f21 = ax * sf, f22 = cf;
  const m = parent ? _local : b.m;
  m[0] = ct * f00 - st * f10; m[1] = ct * f01 - st * f11; m[2] = ct * f02 - st * f12;
  m[4] = st * f00 + ct * f10; m[5] = st * f01 + ct * f11; m[6] = st * f02 + ct * f12;
  m[8] = f20; m[9] = f21; m[10] = f22;
  m[3] = b.x - (m[0]! * b.x + m[1]! * b.y);
  m[7] = b.y - (m[4]! * b.x + m[5]! * b.y);
  m[11] = -(m[8]! * b.x + m[9]! * b.y);
  if (parent) multiply(parent, _local, b.m);
}

/** Applies the current pose to the mesh. */
export function skin(p: Puppet): void {
  const { rest, restNormal, boneA, boneB, weightA, bones, live } = p;
  const pos = live.positions, quats = live.quats, outline = live.outline;
  for (let i = 0; i < bones.length; i++) boneMatrix(bones[i]!, i === 0 ? null : bones[bones[i]!.parent]!.m);

  let src = rest;
  if ((p.blink > 0.01 && p.eyes) || (Math.abs(p.jawOpen) > 0.01 && p.jaw)) {
    // `positions` doubles as scratch space: warp there, then skin in place.
    pos.set(rest);
    src = pos;
    if (p.eyes && p.blink > 0.01) for (let k = 0; k < p.eyes.index.length; k++) pos[p.eyes.index[k]! * 3 + 1]! += p.eyes.shift[k]! * p.blink;
    if (p.jaw) for (let k = 0; k < p.jaw.index.length; k++) pos[p.jaw.index[k]! * 3 + 1]! -= p.jaw.shift[k]! * p.jawOpen;
  }
  const bend = p.bend;
  const n = weightA.length;
  for (let i = 0; i < n; i++) {
    const i3 = i * 3, i4 = i * 4;
    const x = src[i3]!, y = src[i3 + 1]!, z = src[i3 + 2]!;
    const nx = restNormal[i3]!, ny = restNormal[i3 + 1]!, nz = restNormal[i3 + 2]!;
    const A = bones[boneA[i]!]!.m, w = weightA[i]!;
    let X = A[0]! * x + A[1]! * y + A[2]! * z + A[3]!;
    let Y = A[4]! * x + A[5]! * y + A[6]! * z + A[7]!;
    let Z = A[8]! * x + A[9]! * y + A[10]! * z + A[11]!;
    let U = A[0]! * nx + A[1]! * ny + A[2]! * nz;
    let V = A[4]! * nx + A[5]! * ny + A[6]! * nz;
    let T = A[8]! * nx + A[9]! * ny + A[10]! * nz;
    if (w < 0.998) {
      const B = bones[boneB[i]!]!.m, q = 1 - w;
      X = X * w + (B[0]! * x + B[1]! * y + B[2]! * z + B[3]!) * q;
      Y = Y * w + (B[4]! * x + B[5]! * y + B[6]! * z + B[7]!) * q;
      Z = Z * w + (B[8]! * x + B[9]! * y + B[10]! * z + B[11]!) * q;
      U = U * w + (B[0]! * nx + B[1]! * ny + B[2]! * nz) * q;
      V = V * w + (B[4]! * nx + B[5]! * ny + B[6]! * nz) * q;
      T = T * w + (B[8]! * nx + B[9]! * ny + B[10]! * nz) * q;
      const l = Math.sqrt(U * U + V * V + T * T) || 1;
      U /= l;
      V /= l;
      T /= l;
    }
    if (bend !== 0) X += bend * Y * Y;
    pos[i3] = X;
    pos[i3 + 1] = Y;
    pos[i3 + 2] = Z;
    outline[i4] = U;
    outline[i4 + 1] = V;
    outline[i4 + 2] = T;
    // Tangent frame: the rotation that carries +z onto the normal.
    let qw = 1 + T, qx = -V, qy = U;
    if (qw < 1e-3) {
      qw = 1e-3;
      qx = 1;
      qy = 0;
    }
    const s = 32767 / Math.sqrt(qx * qx + qy * qy + qw * qw);
    quats[i4] = qx * s;
    quats[i4 + 1] = qy * s;
    quats[i4 + 2] = 0;
    quats[i4 + 3] = Math.max(1, qw * s);
  }
  live.version++;
}
