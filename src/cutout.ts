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

const MAX_ANALYSIS = 640;

/** Draws any image source into an ImageData no larger than maxSize (default MAX_ANALYSIS). */
export function toImageData(
  src: CanvasImageSource,
  sw: number,
  sh: number,
  crop?: { x: number; y: number; w: number; h: number },
  maxSize = MAX_ANALYSIS,
): ImageData {
  const c = crop ?? { x: 0, y: 0, w: sw, h: sh };
  const scale = Math.min(1, maxSize / Math.max(c.w, c.h));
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

/**
 * Decodes an image file/blob and immediately downscales it for analysis,
 * releasing the full-resolution decoded bitmap right away so phones don't
 * run out of memory on multi-photo batches.
 */
export async function loadImageForAnalysis(file: Blob, maxSize = MAX_ANALYSIS): Promise<ImageData> {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
      try {
        return toImageData(bmp, bmp.width, bmp.height, undefined, maxSize);
      } finally {
        bmp.close();
      }
    } catch {
      // Fall back to HTMLImageElement below (e.g. formats createImageBitmap rejects).
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image"));
      el.src = url;
    });
    return toImageData(img, img.naturalWidth || img.width, img.naturalHeight || img.height, undefined, maxSize);
  } finally {
    URL.revokeObjectURL(url);
  }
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

function keepMainComponents(obj: Uint8Array, w: number, h: number, minRelative = 0.08): { mask: Uint8Array; largest: number } {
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
  const minKeep = Math.max(largest * minRelative, w * h * 0.002);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (label[i]! >= 0 && sizes[label[i]!]! >= minKeep) mask[i] = 1;
  return { mask, largest };
}

/** Builds the closed, speck-filtered, enclosed-filled binary drawing mask. */
export function buildFilledMask(
  a: Analysis,
  threshold: number,
  erased?: Uint8Array,
  excluded?: Uint8Array,
): Uint8Array {
  const { w, h, ink } = a;
  const n = w * h;
  let mask: Uint8Array = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = ink[i]! > threshold && !erased?.[i] && !excluded?.[i] ? 1 : 0;

  const r = Math.max(1, Math.round(Math.min(w, h) / 180));
  mask = morph(morph(mask, w, h, r, true), w, h, r, false); // close small gaps in outlines
  mask = morph(morph(mask, w, h, 1, false), w, h, 1, true); // open: drop specks
  if (erased || excluded) {
    for (let i = 0; i < n; i++) if (erased?.[i] || excluded?.[i]) mask[i] = 0;
  }
  const filled = fillEnclosed(mask, w, h);
  // Erasing or excluding inside a closed outline should still remove it.
  if (erased || excluded) {
    for (let i = 0; i < n; i++) if (erased?.[i] || excluded?.[i]) filled[i] = 0;
  }
  return filled;
}

// ---------------------------------------------------------------------------
// Multi-drawing component detection & splitting

export interface MaskComponent {
  /** Tight bounding box in source mask coordinates. */
  bbox: { x: number; y: number; w: number; h: number };
  /** Padded crop box clamped to [0, w) x [0, h). */
  crop: { x: number; y: number; w: number; h: number };
  /** Number of foreground pixels belonging to this component. */
  area: number;
  /** Binary mask (1 = this component) of size crop.w * crop.h. */
  mask: Uint8Array;
  /** Binary mask (1 = sibling drawings/specks inside this crop, dilated slightly). */
  excluded: Uint8Array;
}

export interface SplitOptions {
  /** Minimum area as a fraction of total pixels (default 0.003). */
  minAreaFrac?: number;
  /** Minimum area as a fraction of the largest detected component (default 0.05). */
  minRelativeFrac?: number;
  /** Max Chebyshev pixel gap to merge any two components (default ~2.5% of shorter side). */
  mergeDist?: number;
  /** Max Chebyshev pixel gap to attach a small detached part to its closest drawing (default ~4.8% of shorter side). */
  smallAttachDist?: number;
  /** Maximum drawings to return from one page (default 16). */
  maxComponents?: number;
}

export interface SplitDrawing {
  analysis: Analysis;
  excluded: Uint8Array;
  bbox: { x: number; y: number; w: number; h: number };
  crop: { x: number; y: number; w: number; h: number };
  area: number;
}

/**
 * Detects separate drawings in a binary foreground mask:
 *  - labels 8-connected components and drops micro-noise specks
 *  - merges components that are very close together (or enclosed inside another's bbox)
 *  - attaches small detached parts (e.g. a balloon string or floating hat) to their single closest drawing
 *  - filters out remaining tiny stray specks
 *  - sorts in reading order (top-to-bottom rows, left-to-right) and crops each with padding
 */
export function splitMaskComponents(
  filled: Uint8Array,
  w: number,
  h: number,
  opts?: SplitOptions,
): MaskComponent[] {
  const n = w * h;
  if (n === 0) return [];
  const label = new Int32Array(n).fill(-1);
  const compArea: number[] = [];
  const compMinX: number[] = [];
  const compMinY: number[] = [];
  const compMaxX: number[] = [];
  const compMaxY: number[] = [];
  const stack: number[] = [];

  // 1. 8-connected component labeling
  for (let start = 0; start < n; start++) {
    if (!filled[start] || label[start] !== -1) continue;
    const id = compArea.length;
    let area = 0;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    label[start] = id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      area++;
      const x = i % w, y = (i - x) / w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        const row = yy * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = row + xx;
          if (filled[j] && label[j] === -1) {
            label[j] = id;
            stack.push(j);
          }
        }
      }
    }
    compArea.push(area);
    compMinX.push(minX);
    compMinY.push(minY);
    compMaxX.push(maxX);
    compMaxY.push(maxY);
  }

  const K = compArea.length;
  if (K === 0) return [];

  // 2. Drop tiny micro-noise before distance propagation
  const microMin = Math.max(4, Math.round(n * 0.00008));
  const alive = new Uint8Array(K);
  let aliveCount = 0;
  for (let id = 0; id < K; id++) {
    if (compArea[id]! >= microMin) {
      alive[id] = 1;
      aliveCount++;
    }
  }
  if (aliveCount === 0) return [];

  // Union-Find over component ids 0..K-1
  const parent = new Int32Array(K);
  for (let i = 0; i < K; i++) parent[i] = i;
  const find = (x: number): number => {
    let r = x;
    while (parent[r]! !== r) r = parent[r]!;
    while (parent[x]! !== r) {
      const next = parent[x]!;
      parent[x] = r;
      x = next;
    }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  // 3. Multi-source BFS (8-connected / Chebyshev distance) to find nearby component pairs
  const dim = Math.min(w, h);
  const baseMergeDist = opts?.mergeDist ?? Math.max(4, Math.round(dim * 0.025));
  const smallAttachDist = opts?.smallAttachDist ?? Math.max(baseMergeDist + 4, Math.round(dim * 0.048));
  const maxExpand = Math.ceil(smallAttachDist / 2);

  if (aliveCount > 1 && maxExpand > 0) {
    const owner = new Int32Array(n).fill(-1);
    const dist = new Int16Array(n);
    const queue = new Int32Array(n);
    let qHead = 0, qTail = 0;
    for (let i = 0; i < n; i++) {
      const id = label[i]!;
      if (id >= 0 && alive[id]) {
        owner[i] = id;
        dist[i] = 0;
        queue[qTail++] = i;
      }
    }

    const pairDist = new Map<number, number>();
    const recordPair = (a: number, b: number, d: number) => {
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const key = lo * K + hi;
      const prev = pairDist.get(key);
      if (prev === undefined || d < prev) pairDist.set(key, d);
    };

    while (qHead < qTail) {
      const u = queue[qHead++]!;
      const oa = owner[u]!;
      const du = dist[u]!;
      const ux = u % w, uy = (u - ux) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = uy + dy;
        if (yy < 0 || yy >= h) continue;
        const row = yy * w;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const xx = ux + dx;
          if (xx < 0 || xx >= w) continue;
          const v = row + xx;
          const ob = owner[v]!;
          if (ob === -1) {
            if (du < maxExpand) {
              owner[v] = oa;
              dist[v] = du + 1;
              queue[qTail++] = v;
            }
          } else if (ob !== oa) {
            const d = du + dist[v]! + 1;
            if (d <= smallAttachDist) recordPair(oa, ob, d);
          }
        }
      }
    }

    // Rule A: Merge any two components within baseMergeDist
    for (const [key, d] of pairDist) {
      if (d <= baseMergeDist) {
        const a = Math.floor(key / K);
        const b = key % K;
        union(a, b);
      }
    }

    // Rule B: Merge components whose bbox is enclosed inside another's bbox (e.g. eyes inside an open face outline)
    const aliveIds: number[] = [];
    for (let id = 0; id < K; id++) if (alive[id]) aliveIds.push(id);
    if (aliveIds.length <= 500) {
      for (let i = 0; i < aliveIds.length; i++) {
        const a = aliveIds[i]!;
        for (let j = 0; j < aliveIds.length; j++) {
          if (i === j) continue;
          const b = aliveIds[j]!;
          if (
            compArea[a]! <= compArea[b]! &&
            compMinX[a]! >= compMinX[b]! - 2 &&
            compMaxX[a]! <= compMaxX[b]! + 2 &&
            compMinY[a]! >= compMinY[b]! - 2 &&
            compMaxY[a]! <= compMaxY[b]! + 2
          ) {
            union(a, b);
          }
        }
      }
    }

    // Rule C: Attach small detached parts (e.g. balloon string) to their single closest neighbor within smallAttachDist.
    // Using only the single closest neighbor prevents a small speck between two drawings from bridging them together.
    const groupArea = new Int32Array(K);
    let maxGroupArea = 0;
    for (let id = 0; id < K; id++) {
      if (!alive[id]) continue;
      const r = find(id);
      groupArea[r] = groupArea[r]! + compArea[id]!;
      if (groupArea[r]! > maxGroupArea) maxGroupArea = groupArea[r]!;
    }
    const smallLimit = Math.max(maxGroupArea * 0.07, n * 0.004);
    const bestNeighbor = new Map<number, { target: number; dist: number; targetArea: number }>();
    const consider = (src: number, dst: number, d: number) => {
      if (groupArea[src]! >= smallLimit) return;
      const prev = bestNeighbor.get(src);
      const dstArea = groupArea[dst]!;
      if (!prev || d < prev.dist || (d === prev.dist && dstArea > prev.targetArea)) {
        bestNeighbor.set(src, { target: dst, dist: d, targetArea: dstArea });
      }
    };
    for (const [key, d] of pairDist) {
      if (d > smallAttachDist) continue;
      const ra = find(Math.floor(key / K));
      const rb = find(key % K);
      if (ra === rb) continue;
      consider(ra, rb, d);
      consider(rb, ra, d);
    }
    for (const [src, best] of bestNeighbor) {
      union(src, best.target);
    }
  }

  // 4. Aggregate merged groups & filter to significant drawings
  interface Group {
    root: number;
    area: number;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }
  const groupMap = new Map<number, Group>();
  for (let id = 0; id < K; id++) {
    if (!alive[id]) continue;
    const r = find(id);
    const g = groupMap.get(r);
    if (!g) {
      groupMap.set(r, {
        root: r,
        area: compArea[id]!,
        minX: compMinX[id]!,
        minY: compMinY[id]!,
        maxX: compMaxX[id]!,
        maxY: compMaxY[id]!,
      });
    } else {
      g.area += compArea[id]!;
      if (compMinX[id]! < g.minX) g.minX = compMinX[id]!;
      if (compMinY[id]! < g.minY) g.minY = compMinY[id]!;
      if (compMaxX[id]! > g.maxX) g.maxX = compMaxX[id]!;
      if (compMaxY[id]! > g.maxY) g.maxY = compMaxY[id]!;
    }
  }

  const allGroups = [...groupMap.values()];
  const largestArea = allGroups.reduce((m, g) => Math.max(m, g.area), 0);
  if (largestArea === 0) return [];

  const minAreaFrac = opts?.minAreaFrac ?? 0.003;
  const minRelativeFrac = opts?.minRelativeFrac ?? 0.05;
  const minArea = Math.max(Math.max(40, Math.round(n * minAreaFrac)), Math.round(largestArea * minRelativeFrac));
  const minSpan = Math.max(6, Math.round(dim * 0.03));

  let kept = allGroups.filter((g) => {
    const bw = g.maxX - g.minX + 1;
    const bh = g.maxY - g.minY + 1;
    return g.area >= minArea && (bw >= minSpan || bh >= minSpan);
  });

  const maxComponents = opts?.maxComponents ?? 16;
  if (kept.length > maxComponents) {
    kept.sort((a, b) => b.area - a.area);
    kept = kept.slice(0, maxComponents);
  }
  if (kept.length === 0) return [];

  // 5. Sort in reading order: cluster into visual rows by center Y, then left-to-right
  const avgH = kept.reduce((s, g) => s + (g.maxY - g.minY + 1), 0) / kept.length;
  const rowTol = Math.max(16, avgH * 0.55);
  const byY = [...kept].sort((a, b) => (a.minY + a.maxY) / 2 - (b.minY + b.maxY) / 2);
  const rows: Group[][] = [];
  for (const g of byY) {
    const cy = (g.minY + g.maxY) / 2;
    const lastRow = rows[rows.length - 1];
    if (lastRow) {
      const refY = (lastRow[0]!.minY + lastRow[0]!.maxY) / 2;
      if (cy - refY <= rowTol) {
        lastRow.push(g);
        continue;
      }
    }
    rows.push([g]);
  }
  const ordered: Group[] = [];
  for (const row of rows) {
    row.sort((a, b) => (a.minX + a.maxX) / 2 - (b.minX + b.maxX) / 2);
    ordered.push(...row);
  }

  // Map every pixel's component id to its root id for quick lookup
  const compToRoot = new Int32Array(K).fill(-1);
  for (let id = 0; id < K; id++) if (alive[id]) compToRoot[id] = find(id);

  const exclDilateR = Math.max(2, Math.round(dim * 0.008));

  // 6. Crop each component with generous padding and build per-crop mask & sibling exclusion mask
  return ordered.map((g) => {
    const bw = g.maxX - g.minX + 1;
    const bh = g.maxY - g.minY + 1;
    const pad = Math.max(12, Math.round(Math.max(bw, bh) * 0.15));
    const cx0 = Math.max(0, g.minX - pad);
    const cy0 = Math.max(0, g.minY - pad);
    const cx1 = Math.min(w - 1, g.maxX + pad);
    const cy1 = Math.min(h - 1, g.maxY + pad);
    const cw = cx1 - cx0 + 1;
    const ch = cy1 - cy0 + 1;
    const cn = cw * ch;

    const mask = new Uint8Array(cn);
    const otherRaw = new Uint8Array(cn);
    let hasOther = false;
    for (let y = 0; y < ch; y++) {
      const sy = y + cy0;
      for (let x = 0; x < cw; x++) {
        const si = sy * w + (x + cx0);
        const ci = y * cw + x;
        const cid = label[si]!;
        if (cid >= 0 && compToRoot[cid] === g.root) {
          mask[ci] = 1;
        } else if (filled[si]) {
          otherRaw[ci] = 1;
          hasOther = true;
        }
      }
    }

    let excluded: Uint8Array;
    if (hasOther) {
      excluded = morph(otherRaw, cw, ch, exclDilateR, true);
      // Never mask out pixels belonging to (or directly bordering) our own component.
      const ownGuard = morph(mask, cw, ch, 1, true);
      for (let i = 0; i < cn; i++) if (ownGuard[i]) excluded[i] = 0;
    } else {
      excluded = new Uint8Array(cn);
    }

    return {
      bbox: { x: g.minX, y: g.minY, w: bw, h: bh },
      crop: { x: cx0, y: cy0, w: cw, h: ch },
      area: g.area,
      mask,
      excluded,
    };
  });
}

/**
 * Slices a cropped Analysis out of a parent Analysis so each split drawing keeps
 * the full-page paper lighting fit while holding only its own padded bounding box.
 */
function cropAnalysis(a: Analysis, crop: { x: number; y: number; w: number; h: number }): Analysis {
  const { w: cw, h: ch, x: cx0, y: cy0 } = crop;
  const norm = new Float32Array(cw * ch * 3);
  const ink = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++) {
    const sy = y + cy0;
    for (let x = 0; x < cw; x++) {
      const si = sy * a.w + (x + cx0);
      const di = y * cw + x;
      ink[di] = a.ink[si]!;
      norm[di * 3] = a.norm[si * 3]!;
      norm[di * 3 + 1] = a.norm[si * 3 + 1]!;
      norm[di * 3 + 2] = a.norm[si * 3 + 2]!;
    }
  }
  return { w: cw, h: ch, norm, ink, autoThreshold: a.autoThreshold };
}

/**
 * Analyses a page and returns individual cropped drawings when multiple separate
 * drawings are present (or 0–1 items when there is at most one drawing).
 */
export function splitAnalysis(a: Analysis, threshold = a.autoThreshold, opts?: SplitOptions): SplitDrawing[] {
  const filled = buildFilledMask(a, threshold);
  const comps = splitMaskComponents(filled, a.w, a.h, opts);
  return comps.map((c) => ({
    analysis: cropAnalysis(a, c.crop),
    excluded: c.excluded,
    bbox: c.bbox,
    crop: c.crop,
    area: c.area,
  }));
}

// ---------------------------------------------------------------------------

/**
 * @param erased optional per-pixel mask (1 = rubbed out by the eraser), same
 * size as the analysis. Erased pixels never count as drawing.
 * @param excluded optional per-pixel mask (1 = belongs to a sibling drawing
 * from a multi-drawing page). Kept separate from user eraser strokes.
 */
export function makeCutout(a: Analysis, threshold: number, erased?: Uint8Array, excluded?: Uint8Array): Cutout | null {
  const { w, h, norm } = a;
  const n = w * h;
  const filled = buildFilledMask(a, threshold, erased, excluded);
  const { mask: main, largest } = keepMainComponents(filled, w, h, excluded ? 0.02 : 0.08);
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

const canvasToBlob = (c: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("encode failed"))), type, quality));

/**
 * Encodes a cutout's PNG and JPEG preview, downscaling if needed to guarantee
 * both blobs fit under maxBytes (MAX_IMAGE_BYTES).
 */
export async function encodeCutoutBlobs(
  cut: Cutout,
  maxBytes: number,
): Promise<{ image: Blob; preview: Blob }> {
  let image = await canvasToBlob(cut.canvas, "image/png");
  for (const dim of [384, 288, 220]) {
    if (image.size <= maxBytes) break;
    image = await canvasToBlob(scaleCanvas(cut.canvas, dim), "image/png");
  }
  if (image.size > maxBytes) throw new Error("Drawing image is too large to upload.");

  let preview = await canvasToBlob(cut.preview, "image/jpeg", 0.85);
  if (preview.size > maxBytes) preview = await canvasToBlob(cut.preview, "image/jpeg", 0.65);
  if (preview.size > maxBytes) preview = await canvasToBlob(scaleCanvas(cut.preview, 256, "#ffffff"), "image/jpeg", 0.7);
  if (preview.size > maxBytes) throw new Error("Drawing preview is too large to upload.");

  return { image, preview };
}
