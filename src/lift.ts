/**
 * Turns a "lifted" drawing (the character alone on flat gray, see worker/magic.ts)
 * into a clean transparent cutout, and moves its rig points along with it.
 */
import type { Cutout } from "./cutout.ts";
import { emptyRig, type Rig, type RigBone, type RigPoint } from "./shared.ts";

export type CutoutImage = Pick<Cutout, "canvas" | "preview" | "aspect">;
type Img = CanvasImageSource & { width: number; height: number };

const MAX_WORK = 896;
const MAX_CUTOUT = 768;

function readPixels(src: Img, max: number): ImageData {
  const s = Math.min(1, max / Math.max(src.width, src.height));
  const c = document.createElement("canvas");
  c.width = Math.max(8, Math.round(src.width * s));
  c.height = Math.max(8, Math.round(src.height * s));
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return ctx.getImageData(0, 0, c.width, c.height);
}

/** Two-pass 3-4 chamfer distance (in pixels) to the nearest pixel where `on` is 1. */
export function distanceTo(on: Uint8Array, w: number, h: number): Float32Array {
  const d = new Float32Array(w * h);
  const D = Math.SQRT2;
  for (let i = 0; i < d.length; i++) d[i] = on[i] ? 0 : 1e6;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let v = d[i]!;
      if (v === 0) continue;
      if (x > 0) v = Math.min(v, d[i - 1]! + 1);
      if (y > 0) {
        v = Math.min(v, d[i - w]! + 1);
        if (x > 0) v = Math.min(v, d[i - w - 1]! + D);
        if (x + 1 < w) v = Math.min(v, d[i - w + 1]! + D);
      }
      d[i] = v;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      let v = d[i]!;
      if (v === 0) continue;
      if (x + 1 < w) v = Math.min(v, d[i + 1]! + 1);
      if (y + 1 < h) {
        v = Math.min(v, d[i + w]! + 1);
        if (x > 0) v = Math.min(v, d[i + w - 1]! + D);
        if (x + 1 < w) v = Math.min(v, d[i + w + 1]! + D);
      }
      d[i] = v;
    }
  }
  return d;
}

const invert = (m: Uint8Array) => m.map((v) => (v ? 0 : 1));

/** Grows a mask by r pixels. */
export function dilate(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const d = distanceTo(m, w, h);
  return m.map((_, i) => (d[i]! <= r ? 1 : 0));
}
/** Shrinks a mask by r pixels; everything outside the picture counts as outside. */
export function erode(m: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const d = distanceTo(invert(m), w, h);
  return m.map((v, i) => {
    const x = i % w, y = (i / w) | 0;
    return v && d[i]! > r && x >= r && y >= r && x < w - r && y < h - r ? 1 : 0;
  });
}

export interface Blob2D {
  area: number;
  touchesEdge: boolean;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Labels 8-connected regions (1-based labels). */
export function components(m: Uint8Array, w: number, h: number): { label: Int32Array; blobs: Blob2D[] } {
  const label = new Int32Array(w * h);
  const blobs: Blob2D[] = [];
  const stack = new Int32Array(w * h);
  for (let s = 0; s < m.length; s++) {
    if (!m[s] || label[s]) continue;
    const id = blobs.length + 1;
    const b: Blob2D = { area: 0, touchesEdge: false, x0: w, y0: h, x1: 0, y1: 0 };
    let n = 0;
    stack[n++] = s;
    label[s] = id;
    while (n > 0) {
      const i = stack[--n]!;
      const x = i % w, y = (i / w) | 0;
      b.area++;
      if (x < b.x0) b.x0 = x;
      if (x > b.x1) b.x1 = x;
      if (y < b.y0) b.y0 = y;
      if (y > b.y1) b.y1 = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) b.touchesEdge = true;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const j = ny * w + nx;
          if (m[j] && !label[j]) {
            label[j] = id;
            stack[n++] = j;
          }
        }
      }
    }
    blobs.push(b);
  }
  return { label, blobs };
}

/** Pixels reachable from the picture's edge through `open` pixels. */
function floodFromEdge(open: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let n = 0;
  const push = (i: number) => {
    if (open[i] && !out[i]) {
      out[i] = 1;
      stack[n++] = i;
    }
  };
  for (let x = 0; x < w; x++) {
    push(x);
    push((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    push(y * w);
    push(y * w + w - 1);
  }
  while (n > 0) {
    const i = stack[--n]!;
    const x = i % w;
    if (x > 0) push(i - 1);
    if (x + 1 < w) push(i + 1);
    if (i >= w) push(i - w);
    if (i + w < open.length) push(i + w);
  }
  return out;
}

const median = (xs: number[]) => xs.sort((a, b) => a - b)[xs.length >> 1] ?? 128;

/**
 * Fills pixels with low `known` from their surroundings, smoothly, at any distance
 * (push-pull pyramid). Edits `rgb` (0-255, 3 per pixel) in place.
 */
export function fillUnknown(rgb: Float32Array, known: Float32Array, w: number, h: number): void {
  if (w < 2 && h < 2) return;
  const w2 = Math.max(1, w >> 1), h2 = Math.max(1, h >> 1);
  if (w2 === w && h2 === h) return;
  const small = new Float32Array(w2 * h2 * 3);
  const smallKnown = new Float32Array(w2 * h2);
  for (let y = 0; y < h; y++) {
    const ty = Math.min(h2 - 1, y >> 1);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const k = known[i]!;
      if (k <= 0) continue;
      const j = ty * w2 + Math.min(w2 - 1, x >> 1);
      small[j * 3]! += rgb[i * 3]! * k;
      small[j * 3 + 1]! += rgb[i * 3 + 1]! * k;
      small[j * 3 + 2]! += rgb[i * 3 + 2]! * k;
      smallKnown[j]! += k;
    }
  }
  for (let j = 0; j < smallKnown.length; j++) {
    const k = smallKnown[j]!;
    if (k <= 0) continue;
    small[j * 3]! /= k;
    small[j * 3 + 1]! /= k;
    small[j * 3 + 2]! /= k;
    smallKnown[j] = Math.min(1, k);
  }
  fillUnknown(small, smallKnown, w2, h2);
  for (let y = 0; y < h; y++) {
    const fy = Math.max(0, Math.min(h2 - 1, (y + 0.5) / 2 - 0.5));
    const y0 = fy | 0, y1 = Math.min(h2 - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const k = known[i]!;
      if (k >= 1) continue;
      const fx = Math.max(0, Math.min(w2 - 1, (x + 0.5) / 2 - 0.5));
      const x0 = fx | 0, x1 = Math.min(w2 - 1, x0 + 1), tx = fx - x0;
      for (let c = 0; c < 3; c++) {
        const a = small[(y0 * w2 + x0) * 3 + c]! * (1 - tx) + small[(y0 * w2 + x1) * 3 + c]! * tx;
        const b = small[(y1 * w2 + x0) * 3 + c]! * (1 - tx) + small[(y1 * w2 + x1) * 3 + c]! * tx;
        rgb[i * 3 + c] = rgb[i * 3 + c]! * k + (a * (1 - ty) + b * ty) * (1 - k);
      }
    }
  }
}

/** Crops to the mask, softens its edge, and packs it as a Cutout with the rig moved along. */
function pack(rgb: Float32Array, mask: Uint8Array, w: number, h: number, rig: Rig | null): { cutout: CutoutImage; rig: Rig | null } | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % w, y = (i / w) | 0;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 - x0 < 8 || y1 - y0 < 8) return null;
  const m = 3;
  x0 -= m; y0 -= m; x1 += m; y1 += m;
  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  const out = new ImageData(cw, ch);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const sx = x + x0, sy = y + y0;
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const px = sx + dx, py = sy + dy;
          if (px >= 0 && py >= 0 && px < w && py < h && mask[py * w + px]) sum += dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
        }
      }
      const i = Math.max(0, Math.min(h - 1, sy)) * w + Math.max(0, Math.min(w - 1, sx));
      const o = (y * cw + x) * 4;
      out.data[o] = rgb[i * 3]!;
      out.data[o + 1] = rgb[i * 3 + 1]!;
      out.data[o + 2] = rgb[i * 3 + 2]!;
      out.data[o + 3] = (sum / 16) * 255;
    }
  }
  const full = document.createElement("canvas");
  full.width = cw;
  full.height = ch;
  full.getContext("2d")!.putImageData(out, 0, 0);
  const s = Math.min(1, MAX_CUTOUT / Math.max(cw, ch));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(cw * s);
  canvas.height = Math.round(ch * s);
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(full, 0, 0, canvas.width, canvas.height);
  const preview = document.createElement("canvas");
  preview.width = canvas.width;
  preview.height = canvas.height;
  const pctx = preview.getContext("2d")!;
  pctx.fillStyle = "#fff";
  pctx.fillRect(0, 0, preview.width, preview.height);
  pctx.drawImage(canvas, 0, 0);

  const px = (p: RigPoint): RigPoint => [
    Math.round((((p[0] / 1000) * w - x0) / cw) * 1000),
    Math.round((((p[1] / 1000) * h - y0) / ch) * 1000),
  ];
  const bones = (l: RigBone[]) => l.map((b) => ({ from: px(b.from), to: px(b.to) }));
  const spot = <T extends { c: RigPoint; w: number; h: number }>(e: T): T => ({ ...e, c: px(e.c), w: (e.w * w) / cw, h: (e.h * h) / ch });
  return {
    cutout: { canvas, preview, aspect: cw / ch },
    rig: rig && {
      eyes: rig.eyes.map(spot),
      mouth: rig.mouth && spot(rig.mouth),
      neck: rig.neck && px(rig.neck),
      arms: bones(rig.arms),
      legs: bones(rig.legs),
      wings: bones(rig.wings),
      tails: bones(rig.tails),
      floppy: bones(rig.floppy),
    },
  };
}

/** Gray-backed picture -> transparent cutout. Null when there is nothing (or everything) left. */
export function cutoutFromLifted(src: Img, rig: Rig | null, alive = true): { cutout: CutoutImage; rig: Rig | null } | null {
  const img = readPixels(src, MAX_WORK);
  const { width: w, height: h, data: d } = img;
  const total = w * h, size = Math.max(w, h);

  // The backdrop's gray, measured along the border.
  const ring: [number[], number[], number[]] = [[], [], []];
  const sampleAt = (x: number, y: number) => {
    const p = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) ring[c as 0 | 1 | 2].push(d[p + c]!);
  };
  for (let x = 0; x < w; x += 2) for (const y of [1, 4, h - 5, h - 2]) sampleAt(x, y);
  for (let y = 0; y < h; y += 2) for (const x of [1, 4, w - 5, w - 2]) sampleAt(x, y);
  const bg = [median(ring[0]), median(ring[1]), median(ring[2])] as const;

  const rgb = new Float32Array(total * 3);
  const grayish = new Uint8Array(total);
  const backdrop = new Uint8Array(total);
  const white = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const r = d[i * 4]!, g = d[i * 4 + 1]!, b = d[i * 4 + 2]!;
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = g;
    rgb[i * 3 + 2] = b;
    const off = Math.max(Math.abs(r - bg[0]), Math.abs(g - bg[1]), Math.abs(b - bg[2]));
    if (off < 22) grayish[i] = 1;
    if (off < 11) backdrop[i] = 1;
    const mn = Math.min(r, g, b), mx = Math.max(r, g, b);
    // White, or the gray-to-white blend around it.
    if (mn > Math.max(bg[0], bg[1], bg[2]) + 12 && mx - mn < 26) white[i] = 1;
  }
  const outside = floodFromEdge(grayish, w, h);

  // A thin white rim is the paper the drawing was "cut" from: peel it off. White areas
  // wider than the rim (fur trims, beards, snow) are part of the drawing and stay.
  const rim = Math.max(5, size * 0.026);
  const wide = dilate(erode(white, w, h, rim / 2), w, h, rim / 2 + 1.5);
  const peelable = new Uint8Array(total);
  for (let i = 0; i < total; i++) if (outside[i] || (white[i] && !wide[i]) || (grayish[i] && !wide[i])) peelable[i] = 1;
  const peeled = floodFromEdge(peelable, w, h);
  const fromGray = distanceTo(outside, w, h);
  let solid = new Uint8Array(total);
  for (let i = 0; i < total; i++) solid[i] = peeled[i] && fromGray[i]! <= rim * 1.3 ? 0 : 1;

  // Gray areas closed in by the drawing are real holes (a wreath, the gap inside a bent arm)...
  const enclosed = new Uint8Array(total);
  for (let i = 0; i < total; i++) if (solid[i] && grayish[i] && !outside[i]) enclosed[i] = 1;
  const gaps = components(erode(enclosed, w, h, 1.5), w, h);
  const holes = new Uint8Array(total);
  let holeArea = 0, solidArea = 0;
  for (let i = 0; i < total; i++) {
    if (solid[i]) solidArea++;
    const id = gaps.label[i]!;
    if (id && gaps.blobs[id - 1]!.area > total * 0.0025) {
      holes[i] = 1;
      holeArea++;
    }
  }
  if (holeArea > 0) {
    const all = dilate(holes, w, h, 2.5);
    // ...unless almost nothing but outline is left: then it was drawn hollow, so it is paper-white inside.
    const lineDrawing = solidArea - holeArea < solidArea * 0.34;
    for (let i = 0; i < total; i++) {
      if (!all[i] || !enclosed[i]) continue;
      if (lineDrawing) {
        rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = 252;
        backdrop[i] = 0;
      } else solid[i] = 0;
    }
  }

  // Close hairline gaps between strokes along the edge, then drop crumbs.
  const close = size * 0.007;
  const closed = invert(dilate(invert(dilate(solid, w, h, close)), w, h, close));
  for (let i = 0; i < total; i++) if (closed[i] && !holes[i]) solid[i] = 1;
  const parts = components(solid, w, h);
  const largest = parts.blobs.reduce((m, b) => Math.max(m, b.area), 0);
  if (largest < total * 0.01 || largest > total * 0.97) return null;
  const keep = parts.blobs.map((b) => b.area === largest || (b.area > largest * 0.006 && !(b.touchesEdge && b.area < largest * 0.2)));
  solid = solid.map((v, i) => (v && keep[parts.label[i]! - 1] ? 1 : 0));

  // A house or box drawn with loose, open lines has no inside yet: give it paper-white walls.
  const hollow = new Uint8Array(total);
  if (!alive) {
    const reach = size * 0.1;
    const walls = invert(dilate(invert(dilate(solid, w, h, reach)), w, h, reach));
    const body = invert(floodFromEdge(invert(walls), w, h));
    const count = (m: Uint8Array) => m.reduce((n, v) => n + v, 0);
    if (count(solid) < count(body) * 0.55) {
      for (let i = 0; i < total; i++) {
        if (!body[i] || (solid[i] && !grayish[i])) continue;
        hollow[i] = solid[i] = 1;
        rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = 252;
      }
    }
  }

  // Pixels right at the edge are part gray: repaint them from just inside.
  const depth = distanceTo(invert(solid), w, h);
  const known = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    if (!solid[i]) continue;
    known[i] = depth[i]! > 2.2 ? 1 : depth[i]! > 1.2 ? 0.25 : 0.04;
    if (hollow[i]) known[i] = 1;
    // Leftover backdrop between strokes takes the colour around it.
    else if (outside[i] || backdrop[i] || (peeled[i] && grayish[i])) known[i] = 0;
  }
  fillUnknown(rgb, known, w, h);
  return pack(rgb, solid, w, h, rig);
}

/**
 * For wild scribbles, where any redrawn copy would be a different picture: the child's real
 * strokes, cut out of the photo as one soft blob of paper (it gets googly eyes later).
 */
export function cutoutFromScribble(src: Img): { cutout: CutoutImage; rig: Rig } | null {
  const img = readPixels(src, 640);
  const { width: w, height: h, data: d } = img;
  const total = w * h, size = Math.max(w, h);
  // Even out the light: paper colour = local bright level.
  const cell = Math.max(8, Math.round(size / 24));
  const gw = Math.ceil(w / cell), gh = Math.ceil(h / cell);
  const paper = new Float32Array(total * 3);
  const paperKnown = new Float32Array(total);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const px: Array<[number, number, number, number]> = [];
      for (let y = gy * cell; y < Math.min(h, (gy + 1) * cell); y += 2) {
        for (let x = gx * cell; x < Math.min(w, (gx + 1) * cell); x += 2) {
          const p = (y * w + x) * 4;
          px.push([d[p]!, d[p + 1]!, d[p + 2]!, d[p]! + d[p + 1]! + d[p + 2]!]);
        }
      }
      px.sort((a, b) => b[3] - a[3]);
      const t = px[Math.floor(px.length * 0.12)];
      if (!t) continue;
      const i = Math.min(h - 1, gy * cell + (cell >> 1)) * w + Math.min(w - 1, gx * cell + (cell >> 1));
      paper.set([t[0], t[1], t[2]], i * 3);
      paperKnown[i] = 1;
    }
  }
  fillUnknown(paper, paperKnown, w, h);
  const rgb = new Float32Array(total * 3);
  const ink = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    let mx = 0, mn = 255;
    for (let c = 0; c < 3; c++) {
      const v = Math.min(255, (d[i * 4 + c]! / Math.max(40, paper[i * 3 + c]!)) * 250);
      // A little more contrast than the photo had, so crayon reads as crayon.
      const p = Math.max(0, Math.min(255, 252 - (252 - v) * 1.35));
      rgb[i * 3 + c] = p;
      mx = Math.max(mx, p);
      mn = Math.min(mn, p);
    }
    if (mx < 205 || mx - mn > 34) ink[i] = 1;
  }
  const grown = dilate(ink, w, h, size * 0.022);
  const blob = erode(grown, w, h, size * 0.012);
  const rounded = dilate(erode(blob, w, h, size * 0.05), w, h, size * 0.055);
  const filled = invert(floodFromEdge(invert(rounded), w, h));
  const parts = components(filled, w, h);
  if (parts.blobs.length === 0) return null;
  let best = 0;
  parts.blobs.forEach((b, i) => {
    if (b.area > parts.blobs[best]!.area) best = i;
  });
  if (parts.blobs[best]!.area < total * 0.03) return null;
  // The photo's crop is a rectangle: round its corners so it reads as a blob, not a card.
  const mask = filled.map((v, i) => {
    const x = ((i % w) / w) * 2 - 1, y = (((i / w) | 0) / h) * 2 - 1;
    return v && parts.label[i] === best + 1 && Math.abs(x) ** 3.2 + Math.abs(y) ** 3.2 < 0.97 ? 1 : 0;
  });
  const packed = pack(rgb, mask, w, h, null);
  return packed && { cutout: packed.cutout, rig: emptyRig() };
}

/**
 * The sketchpad is already perfectly white. Keep every mark, even detached
 * antennae, fill enclosed paper, and leave a small, soft die-cut border.
 * Padding before the flood lets us keep a stroke that ran right off the page.
 */
export function cutoutFromSketch(src: HTMLCanvasElement): CutoutImage | null {
  const pad = 12;
  const w = src.width + pad * 2, h = src.height + pad * 2;
  const d = src.getContext("2d")!.getImageData(0, 0, src.width, src.height).data;
  const ink = new Uint8Array(w * h);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let i = 0; i < d.length; i += 4) {
    if (Math.min(d[i]!, d[i + 1]!, d[i + 2]!) >= 235) continue;
    const x = (i / 4) % src.width, y = Math.floor(i / 4 / src.width);
    ink[(y + pad) * w + x + pad] = 1;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  if (x1 < 0) return null;
  const rgb = new Float32Array(w * h * 3).fill(255);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * src.width + x) * 4;
      const j = ((y + pad) * w + x + pad) * 3;
      rgb[j] = d[i]!;
      rgb[j + 1] = d[i + 1]!;
      rgb[j + 2] = d[i + 2]!;
    }
  }
  const rim = Math.max(4, Math.min(10, Math.max(x1 - x0, y1 - y0) * 0.015));
  const mask = invert(floodFromEdge(invert(dilate(ink, w, h, rim)), w, h));
  return pack(rgb, mask, w, h, null)?.cutout ?? null;
}
