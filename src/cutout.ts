/**
 * Turns a photo of a drawing on paper into a clean cutout:
 *  1. model the paper's lighting from the photo border (quadratic fit per channel)
 *  2. divide it out so paper becomes white and crayon colours pop
 *  3. score every pixel's "inkiness" (darkness or colourfulness vs. paper)
 *  4. threshold, close gaps, fill enclosed regions, keep the main shapes
 *  5. feather the edge and crop
 */

export interface Analysis {
  w: number;
  h: number;
  /** Paper-normalized RGB, 0..1, 3 floats per pixel. */
  norm: Float32Array;
  /** Inkiness 0..1 per pixel. */
  ink: Float32Array;
  autoThreshold: number;
}

export interface Cutout {
  /** Transparent PNG source, cropped to the drawing (max 512px). */
  canvas: HTMLCanvasElement;
  /** Drawing composited on white for the AI (max 384px). */
  preview: HTMLCanvasElement;
  aspect: number;
  /** Fraction of the photo the drawing covers. */
  coverage: number;
  /** Where the cutout sits in the analysed photo, in analysis pixels. */
  crop: { x: number; y: number; w: number; h: number };
}

const MAX_ANALYSIS = 560;

/** Draws any image source into an ImageData no larger than MAX_ANALYSIS. */
export function toImageData(
  src: CanvasImageSource,
  sw: number,
  sh: number,
  crop?: { x: number; y: number; w: number; h: number },
): ImageData {
  const c = crop ?? { x: 0, y: 0, w: sw, h: sh };
  const scale = Math.min(1, MAX_ANALYSIS / Math.max(c.w, c.h));
  const w = Math.max(1, Math.round(c.w * scale));
  const h = Math.max(1, Math.round(c.h * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, c.x, c.y, c.w, c.h, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

// ---------------------------------------------------------------------------
// Background (paper) model

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[pivot]![col]!)) pivot = r;
    [M[col], M[pivot]] = [M[pivot]!, M[col]!];
    const p = M[col]![col]! || 1e-9;
    for (let k = col; k <= n; k++) M[col]![k]! /= p;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r]![col]!;
      if (!f) continue;
      for (let k = col; k <= n; k++) M[r]![k]! -= f * M[col]![k]!;
    }
  }
  return M.map((row) => row[n]!);
}

const features = (u: number, v: number) => [1, u, v, u * u, v * v, u * v];

function fitSurface(samples: Array<{ u: number; v: number; val: number }>): number[] {
  const A = Array.from({ length: 6 }, () => new Array(6).fill(0));
  const b = new Array(6).fill(0);
  for (const s of samples) {
    const f = features(s.u, s.v);
    for (let i = 0; i < 6; i++) {
      b[i] += f[i]! * s.val;
      for (let j = 0; j < 6; j++) A[i]![j] += f[i]! * f[j]!;
    }
  }
  for (let i = 0; i < 6; i++) A[i]![i] += 1e-4; // ridge for stability
  return solve(A, b);
}

const evalSurface = (c: number[], u: number, v: number) =>
  c[0]! + c[1]! * u + c[2]! * v + c[3]! * u * u + c[4]! * v * v + c[5]! * u * v;

/** Bright-percentile colour of each border cell; these are almost always paper. */
function borderSamples(img: ImageData) {
  const { width: w, height: h, data } = img;
  const band = Math.max(4, Math.round(Math.min(w, h) * 0.07));
  const cells: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  const nx = Math.max(4, Math.round(w / band));
  const ny = Math.max(4, Math.round(h / band));
  for (let i = 0; i < nx; i++) {
    const x0 = Math.floor((i * w) / nx);
    const x1 = Math.floor(((i + 1) * w) / nx);
    cells.push({ x0, x1, y0: 0, y1: band }, { x0, x1, y0: h - band, y1: h });
  }
  for (let j = 1; j < ny - 1; j++) {
    const y0 = Math.floor((j * h) / ny);
    const y1 = Math.floor(((j + 1) * h) / ny);
    cells.push({ x0: 0, x1: band, y0, y1 }, { x0: w - band, x1: w, y0, y1 });
  }
  const out: Array<{ u: number; v: number; r: number; g: number; b: number }> = [];
  for (const c of cells) {
    const px: Array<[number, number, number, number]> = [];
    for (let y = c.y0; y < c.y1; y++)
      for (let x = c.x0; x < c.x1; x++) {
        const k = (y * w + x) * 4;
        const r = data[k]! / 255, g = data[k + 1]! / 255, b = data[k + 2]! / 255;
        px.push([0.299 * r + 0.587 * g + 0.114 * b, r, g, b]);
      }
    if (px.length < 4) continue;
    px.sort((a, b) => a[0] - b[0]);
    const lo = Math.floor(px.length * 0.6), hi = Math.max(lo + 1, Math.floor(px.length * 0.92));
    let r = 0, g = 0, b = 0;
    for (let i = lo; i < hi; i++) {
      r += px[i]![1]; g += px[i]![2]; b += px[i]![3];
    }
    const n = hi - lo;
    out.push({
      u: (((c.x0 + c.x1) / 2) / w) * 2 - 1,
      v: (((c.y0 + c.y1) / 2) / h) * 2 - 1,
      r: r / n, g: g / n, b: b / n,
    });
  }
  return out;
}

function fitPaper(img: ImageData) {
  let samples = borderSamples(img);
  let coeffs: number[][] = [];
  // Two passes: fit, drop the worst outliers (ink touching the border), refit.
  for (let pass = 0; pass < 2; pass++) {
    coeffs = (["r", "g", "b"] as const).map((ch) =>
      fitSurface(samples.map((s) => ({ u: s.u, v: s.v, val: s[ch] }))),
    );
    if (pass === 0 && samples.length > 12) {
      const resid = samples.map((s) => {
        const pr = evalSurface(coeffs[0]!, s.u, s.v);
        const pg = evalSurface(coeffs[1]!, s.u, s.v);
        const pb = evalSurface(coeffs[2]!, s.u, s.v);
        return Math.abs(s.r - pr) + Math.abs(s.g - pg) + Math.abs(s.b - pb);
      });
      const sorted = [...resid].sort((a, b) => a - b);
      const cut = Math.max(0.03, sorted[Math.floor(sorted.length * 0.5)]! * 2.5);
      const kept = samples.filter((_, i) => resid[i]! <= cut);
      if (kept.length >= 8) samples = kept;
    }
  }
  return coeffs;
}

// ---------------------------------------------------------------------------

function otsu(values: Float32Array): number {
  const bins = 128;
  const hist = new Float64Array(bins);
  for (const v of values) hist[Math.min(bins - 1, Math.max(0, Math.floor(v * bins)))]!++;
  const total = values.length;
  let sum = 0;
  for (let i = 0; i < bins; i++) sum += i * hist[i]!;
  let sumB = 0, wB = 0, best = 0, bestT = 0;
  for (let t = 0; t < bins; t++) {
    wB += hist[t]!;
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t]!;
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; bestT = t; }
  }
  return (bestT + 0.5) / bins;
}

export function analyze(img: ImageData): Analysis {
  const { width: w, height: h, data } = img;
  const paper = fitPaper(img);
  const n = w * h;
  const norm = new Float32Array(n * 3);
  const raw = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const v = (y / h) * 2 - 1;
    for (let x = 0; x < w; x++) {
      const u = (x / w) * 2 - 1;
      const i = y * w + x;
      let mx = 0, mn = 1, lum = 0;
      for (let ch = 0; ch < 3; ch++) {
        const bg = Math.max(0.08, evalSurface(paper[ch]!, u, v));
        const val = Math.min(1, data[i * 4 + ch]! / 255 / bg);
        norm[i * 3 + ch] = val;
        mx = Math.max(mx, val);
        mn = Math.min(mn, val);
        lum += val * (ch === 0 ? 0.299 : ch === 1 ? 0.587 : 0.114);
      }
      raw[i] = Math.max(1 - lum, (mx - mn) * 1.3);
    }
  }
  // Light 3x3 blur to tame sensor noise and paper texture.
  const ink = new Float32Array(n);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          s += raw[yy * w + xx]!;
          c++;
        }
      }
      ink[y * w + x] = Math.min(1, s / c);
    }
  const autoThreshold = Math.min(0.38, Math.max(0.13, otsu(ink) * 0.85));
  return { w, h, norm, ink, autoThreshold };
}

// ---------------------------------------------------------------------------
// Morphology helpers on Uint8 masks (separable square structuring element)

function morph(mask: Uint8Array, w: number, h: number, r: number, dilate: boolean): Uint8Array<ArrayBuffer> {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  const hit = dilate ? 1 : 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let d = -r; d <= r; d++) {
        const xx = x + d;
        const m = xx < 0 || xx >= w ? (dilate ? 0 : 1) : mask[y * w + xx]!;
        if (m === hit) { v = hit; break; }
      }
      tmp[y * w + x] = v;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let d = -r; d <= r; d++) {
        const yy = y + d;
        const m = yy < 0 || yy >= h ? (dilate ? 0 : 1) : tmp[yy * w + x]!;
        if (m === hit) { v = hit; break; }
      }
      out[y * w + x] = v;
    }
  return out;
}

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0, c = 0;
      for (let d = -r; d <= r; d++) {
        const xx = x + d;
        if (xx >= 0 && xx < w) { s += src[y * w + xx]!; c++; }
      }
      tmp[y * w + x] = s / c;
    }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0, c = 0;
      for (let d = -r; d <= r; d++) {
        const yy = y + d;
        if (yy >= 0 && yy < h) { s += tmp[yy * w + x]!; c++; }
      }
      out[y * w + x] = s / c;
    }
  return out;
}

/** Marks pixels reachable from the border through non-ink: everything else is the drawing. */
function fillEnclosed(mask: Uint8Array, w: number, h: number): Uint8Array {
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  const push = (i: number) => {
    if (!outside[i] && !mask[i]) { outside[i] = 1; stack.push(i); }
  };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop()!;
    const x = i % w, y = (i - x) / w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w);
    if (y < h - 1) push(i + w);
  }
  const obj = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) obj[i] = outside[i] ? 0 : 1;
  return obj;
}

function keepMainComponents(obj: Uint8Array, w: number, h: number): { mask: Uint8Array; largest: number } {
  const label = new Int32Array(w * h).fill(-1);
  const sizes: number[] = [];
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (!obj[start] || label[start] !== -1) continue;
    const id = sizes.length;
    let size = 0;
    label[start] = id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      size++;
      const x = i % w, y = (i - x) / w;
      const visit = (j: number) => {
        if (obj[j] && label[j] === -1) { label[j] = id; stack.push(j); }
      };
      if (x > 0) visit(i - 1);
      if (x < w - 1) visit(i + 1);
      if (y > 0) visit(i - w);
      if (y < h - 1) visit(i + w);
    }
    sizes.push(size);
  }
  const largest = sizes.length ? Math.max(...sizes) : 0;
  const minKeep = Math.max(largest * 0.08, w * h * 0.002);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (label[i]! >= 0 && sizes[label[i]!]! >= minKeep) mask[i] = 1;
  return { mask, largest };
}

// ---------------------------------------------------------------------------

/**
 * @param erased optional per-pixel mask (1 = rubbed out by the eraser), same
 * size as the analysis. Erased pixels never count as drawing.
 */
export function makeCutout(a: Analysis, threshold: number, erased?: Uint8Array): Cutout | null {
  const { w, h, ink, norm } = a;
  const n = w * h;
  let mask: Uint8Array = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = ink[i]! > threshold && !erased?.[i] ? 1 : 0;

  const r = Math.max(1, Math.round(Math.min(w, h) / 180));
  mask = morph(morph(mask, w, h, r, true), w, h, r, false); // close small gaps in outlines
  mask = morph(morph(mask, w, h, 1, false), w, h, 1, true); // open: drop specks
  if (erased) for (let i = 0; i < n; i++) if (erased[i]) mask[i] = 0;
  const filled = fillEnclosed(mask, w, h);
  // Erasing inside a closed outline should still remove it.
  if (erased) for (let i = 0; i < n; i++) if (erased[i]) filled[i] = 0;
  const { mask: main, largest } = keepMainComponents(filled, w, h);
  if (largest < n * 0.004) return null;

  // Feather: blur the hard mask and re-sharpen into a soft, rounded edge.
  const f = new Float32Array(n);
  for (let i = 0; i < n; i++) f[i] = main[i]!;
  const blurred = boxBlur(boxBlur(f, w, h, 2), w, h, 1);
  const alpha = new Float32Array(n);
  let coverageCount = 0;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const t = Math.min(1, Math.max(0, (blurred[i]! - 0.3) / 0.4));
      const s = t * t * (3 - 2 * t);
      alpha[i] = s;
      if (s > 0.5) coverageCount++;
      if (s > 0.02) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  if (maxX < 0) return null;
  const pad = 3;
  minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
  maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
  const cw = maxX - minX + 1, ch = maxY - minY + 1;

  const full = document.createElement("canvas");
  full.width = cw;
  full.height = ch;
  const fctx = full.getContext("2d")!;
  const out = fctx.createImageData(cw, ch);
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const i = (y + minY) * w + (x + minX);
      const o = (y * cw + x) * 4;
      let rr = norm[i * 3]!, gg = norm[i * 3 + 1]!, bb = norm[i * 3 + 2]!;
      // Deepen crayon colours a touch and boost saturation.
      rr = Math.pow(rr, 1.15); gg = Math.pow(gg, 1.15); bb = Math.pow(bb, 1.15);
      const l = 0.299 * rr + 0.587 * gg + 0.114 * bb;
      const sat = 1.3;
      rr = l + (rr - l) * sat; gg = l + (gg - l) * sat; bb = l + (bb - l) * sat;
      // Bare paper inside the shape reads as soft warm white.
      out.data[o] = Math.round(Math.min(1, Math.max(0, rr)) * 255);
      out.data[o + 1] = Math.round(Math.min(1, Math.max(0, gg)) * 252);
      out.data[o + 2] = Math.round(Math.min(1, Math.max(0, bb)) * 246);
      out.data[o + 3] = Math.round(alpha[i]! * 255);
    }
  fctx.putImageData(out, 0, 0);

  const canvas = scaleCanvas(full, 512);
  const preview = scaleCanvas(full, 384, "#ffffff");
  return { canvas, preview, aspect: cw / ch, coverage: coverageCount / n, crop: { x: minX, y: minY, w: cw, h: ch } };
}

function scaleCanvas(src: HTMLCanvasElement, max: number, background?: string): HTMLCanvasElement {
  const s = Math.min(1, max / Math.max(src.width, src.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(src.width * s));
  c.height = Math.max(1, Math.round(src.height * s));
  const ctx = c.getContext("2d")!;
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, c.width, c.height);
  }
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}
