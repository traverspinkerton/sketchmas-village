/**
 * Turns a photo of a drawing on paper into a clean cutout:
 *  1. decode the photo at up to MAX_SOURCE px so thin pen lines survive
 *  2. model the paper's lighting from bright, uncoloured areas anywhere in the
 *     photo (not just the border), and divide it out so paper becomes white
 *  3. score "inkiness" per pixel: local darkness vs. the paper (max-pooled down
 *     to the analysis size so 1px outlines stay solid) or colourfulness
 *  4. threshold, close outline gaps at two scales, fill enclosed regions,
 *     drop clutter touching the photo edge, keep the main shapes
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

/** Size of the analysis grid (masks, eraser, cutout source). */
const MAX_ANALYSIS = 640;
/** Photos are decoded this large so thin pen outlines are still visible before pooling. */
export const MAX_SOURCE = 1440;

/** Draws any image source into an ImageData no larger than maxSize (default MAX_SOURCE). */
export function toImageData(
  src: CanvasImageSource,
  sw: number,
  sh: number,
  crop?: { x: number; y: number; w: number; h: number },
  maxSize = MAX_SOURCE,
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
export async function loadImageForAnalysis(file: Blob, maxSize = MAX_SOURCE): Promise<ImageData> {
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
// Paper (background) model

/** Precomputed LUT for Math.pow(x, 1.15) on [0, 1] (4096 entries -> max error < 5e-5, bit-exact 8-bit RGB). */
const POW_115_LEN = 4096;
const POW_115_LUT = new Float32Array(POW_115_LEN + 1);
for (let i = 0; i <= POW_115_LEN; i++) POW_115_LUT[i] = Math.pow(i / POW_115_LEN, 1.15);

/** Box blur with running sums: O(w * h) regardless of radius, row-major vertical pass for cache locality. */
function fastBlur(
  src: Float32Array,
  w: number,
  h: number,
  r: number,
  tmpBuf?: Float32Array,
  outBuf?: Float32Array,
): Float32Array {
  const n = w * h;
  const tmp = tmpBuf && tmpBuf.length === n ? tmpBuf : new Float32Array(n);
  const out = outBuf && outBuf.length === n ? outBuf : new Float32Array(n);
  if (r <= 0) {
    out.set(src);
    return out;
  }
  const winFull = 2 * r + 1;
  const invWinFull = 1 / winFull;
  const rClampedX = Math.min(r, w - 1);
  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let s = 0;
    let c = rClampedX + 1;
    for (let x = 0; x <= rClampedX; x++) s += src[row + x]!;
    if (w > winFull) {
      // Left border: window grows
      for (let x = 0; x < r; x++) {
        tmp[row + x] = s / c;
        s += src[row + x + r + 1]!;
        c++;
      }
      // Interior: fixed window width (branchless)
      const xEnd = w - r - 1;
      for (let x = r; x < xEnd; x++) {
        tmp[row + x] = s * invWinFull;
        s += src[row + x + r + 1]! - src[row + x - r]!;
      }
      // Last interior pixel (x === xEnd): window starts shrinking next
      tmp[row + xEnd] = s * invWinFull;
      s -= src[row + xEnd - r]!;
      c--;
      // Right border: window shrinks
      for (let x = xEnd + 1; x < w; x++) {
        tmp[row + x] = s / c;
        s -= src[row + x - r]!;
        c--;
      }
    } else {
      for (let x = 0; x < w; x++) {
        tmp[row + x] = s / c;
        const add = x + r + 1;
        const rem = x - r;
        if (add < w) { s += src[row + add]!; c++; }
        if (rem >= 0) { s -= src[row + rem]!; c--; }
      }
    }
  }
  // Vertical pass: sweep row-by-row with Float64 column accumulators (sequential memory access, exact float precision)
  const colSum = new Float64Array(w);
  const initRows = Math.min(h, r + 1);
  for (let y = 0; y < initRows; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) colSum[x]! += tmp[row + x]!;
  }
  let c = initRows;
  for (let y = 0; y < h; y++) {
    const invC = 1 / c;
    const outRow = y * w;
    for (let x = 0; x < w; x++) out[outRow + x] = colSum[x]! * invC;
    const addY = y + r + 1;
    const remY = y - r;
    if (addY < h && remY >= 0) {
      const addRow = addY * w;
      const remRow = remY * w;
      for (let x = 0; x < w; x++) colSum[x]! += tmp[addRow + x]! - tmp[remRow + x]!;
    } else if (addY < h) {
      const addRow = addY * w;
      for (let x = 0; x < w; x++) colSum[x]! += tmp[addRow + x]!;
      c++;
    } else if (remY >= 0) {
      const remRow = remY * w;
      for (let x = 0; x < w; x++) colSum[x]! -= tmp[remRow + x]!;
      c--;
    }
  }
  return out;
}

/** In-place O(n) quickselect for the k-th smallest float in `arr`. */
function quickselect(arr: Float32Array, k: number): number {
  let lo = 0, hi = arr.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const pivot = arr[mid]!;
    let i = lo, j = hi;
    while (i <= j) {
      while (arr[i]! < pivot) i++;
      while (arr[j]! > pivot) j--;
      if (i <= j) {
        const tmp = arr[i]!;
        arr[i] = arr[j]!;
        arr[j] = tmp;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else return arr[k]!;
  }
  return arr[k]!;
}

interface PaperModel {
  tw: number;
  th: number;
  /** Paper colour per thumbnail cell, 3 floats per cell, 0..1. */
  rgb: Float32Array;
  /** 1 = cell is on the sheet of paper (or a drawing on it); null when no clear sheet was found. */
  sheet: Uint8Array | null;
}

/**
 * The sheet is the biggest connected patch of paper-like cells with its holes
 * (the drawing) filled in. Anything outside it (table, wall, floor) is ignored.
 */
function findSheet(weight: Float32Array, tw: number, th: number): Uint8Array | null {
  const cells = tw * th;
  const label = new Int32Array(cells).fill(-1);
  let best = -1, bestSize = 0;
  const stack = new Int32Array(cells);
  for (let start = 0; start < cells; start++) {
    if (!weight[start] || label[start] !== -1) continue;
    let size = 0;
    let sp = 0;
    label[start] = start;
    stack[sp++] = start;
    while (sp > 0) {
      const t = stack[--sp]!;
      size++;
      const y = (t / tw) | 0;
      const x = t - y * tw;
      if (x > 0 && weight[t - 1] && label[t - 1] === -1) { label[t - 1] = start; stack[sp++] = t - 1; }
      if (x < tw - 1 && weight[t + 1] && label[t + 1] === -1) { label[t + 1] = start; stack[sp++] = t + 1; }
      if (y > 0 && weight[t - tw] && label[t - tw] === -1) { label[t - tw] = start; stack[sp++] = t - tw; }
      if (y < th - 1 && weight[t + tw] && label[t + tw] === -1) { label[t + tw] = start; stack[sp++] = t + tw; }
    }
    if (size > bestSize) { bestSize = size; best = start; }
  }
  if (best < 0 || bestSize < cells * 0.12) return null;
  const sheet = new Uint8Array(cells);
  for (let t = 0; t < cells; t++) if (label[t] === best) sheet[t] = 1;
  // Fill holes: cells not reachable from the border without crossing the sheet.
  const outside = new Uint8Array(cells);
  let sp = 0;
  for (let x = 0; x < tw; x++) {
    if (!outside[x] && !sheet[x]) { outside[x] = 1; stack[sp++] = x; }
    const b = (th - 1) * tw + x;
    if (!outside[b] && !sheet[b]) { outside[b] = 1; stack[sp++] = b; }
  }
  for (let y = 0; y < th; y++) {
    const l = y * tw;
    if (!outside[l] && !sheet[l]) { outside[l] = 1; stack[sp++] = l; }
    const r = l + tw - 1;
    if (!outside[r] && !sheet[r]) { outside[r] = 1; stack[sp++] = r; }
  }
  while (sp > 0) {
    const t = stack[--sp]!;
    const y = (t / tw) | 0;
    const x = t - y * tw;
    if (x > 0 && !outside[t - 1] && !sheet[t - 1]) { outside[t - 1] = 1; stack[sp++] = t - 1; }
    if (x < tw - 1 && !outside[t + 1] && !sheet[t + 1]) { outside[t + 1] = 1; stack[sp++] = t + 1; }
    if (y > 0 && !outside[t - tw] && !sheet[t - tw]) { outside[t - tw] = 1; stack[sp++] = t - tw; }
    if (y < th - 1 && !outside[t + tw] && !sheet[t + tw]) { outside[t + tw] = 1; stack[sp++] = t + tw; }
  }
  // Shrink by one cell: the paper's own edge (and its shadow) would otherwise
  // read as a dark frame around everything and get filled solid.
  const inner = new Uint8Array(cells);
  for (let y = 1; y < th - 1; y++) {
    const row = y * tw;
    for (let x = 1; x < tw - 1; x++) {
      const t = row + x;
      if (outside[t]) continue;
      if (outside[t - 1] || outside[t + 1] || outside[t - tw] || outside[t + tw]) continue;
      inner[t] = 1;
    }
  }
  return inner;
}

/**
 * Estimates the paper colour everywhere. Each ~1/200th cell takes its brightest
 * pixel (so pen lines vanish); cells that are bright and grey count as paper;
 * the rest (colouring-in, black fills, clutter) are filled in from nearby paper
 * by normalized blurs at growing radii.
 */
function fitPaper(img: ImageData): PaperModel {
  const { width: W, height: H, data } = img;
  const q = Math.max(1, Math.round(Math.max(W, H) / 200));
  const tw = Math.ceil(W / q), th = Math.ceil(H / q);
  const cells = tw * th;
  const cr = new Float32Array(cells), cg = new Float32Array(cells), cb = new Float32Array(cells), cl = new Float32Array(cells);
  cl.fill(-1);
  // Precompute x -> tx once instead of Math.floor(x / q) per full-res pixel.
  const txLut = new Int32Array(W);
  for (let x = 0; x < W; x++) txLut[x] = (x / q) | 0;
  let k = 0;
  for (let y = 0; y < H; y++) {
    const ty = ((y / q) | 0) * tw;
    for (let x = 0; x < W; x++) {
      const r = data[k]!, g = data[k + 1]!, b = data[k + 2]!;
      k += 4;
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      const t = ty + txLut[x]!;
      if (l > cl[t]!) { cl[t] = l; cr[t] = r; cg[t] = g; cb[t] = b; }
    }
  }
  const inv255 = 1 / 255;
  for (let t = 0; t < cells; t++) {
    cl[t]! *= inv255;
    cr[t]! *= inv255;
    cg[t]! *= inv255;
    cb[t]! *= inv255;
  }
  // Paper = bright relative to the photo and not saturated.
  const bright = quickselect(Float32Array.from(cl), Math.floor(cells * 0.9));
  const weight = new Float32Array(cells);
  const brightThresh = bright * 0.6;
  const wr = new Float32Array(cells), wg = new Float32Array(cells), wb = new Float32Array(cells);
  let totalW = 0, totalR = 0, totalG = 0, totalB = 0;
  for (let t = 0; t < cells; t++) {
    const r = cr[t]!, g = cg[t]!, b = cb[t]!;
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const sat = mx > 0 ? (mx - mn) / mx : 0;
    if (cl[t]! > brightThresh && sat < 0.22) {
      weight[t] = 1;
      wr[t] = r; wg[t] = g; wb[t] = b;
      totalW += 1; totalR += r; totalG += g; totalB += b;
    }
  }
  const rgb = new Float32Array(cells * 3);
  const filled = new Uint8Array(cells);
  let remaining = cells;
  const blurTmp = new Float32Array(cells);
  const blurW = new Float32Array(cells);
  const blurR = new Float32Array(cells);
  const blurG = new Float32Array(cells);
  const blurB = new Float32Array(cells);
  for (const radius of [Math.max(2, Math.round(Math.max(tw, th) * 0.03)), Math.round(Math.max(tw, th) * 0.12)]) {
    if (remaining === 0) break;
    fastBlur(weight, tw, th, radius, blurTmp, blurW);
    fastBlur(wr, tw, th, radius, blurTmp, blurR);
    fastBlur(wg, tw, th, radius, blurTmp, blurG);
    fastBlur(wb, tw, th, radius, blurTmp, blurB);
    for (let t = 0; t < cells; t++) {
      if (filled[t]) continue;
      const wv = blurW[t]!;
      if (wv < 0.05) continue;
      const invW = 1 / wv;
      const o = t * 3;
      rgb[o] = blurR[t]! * invW;
      rgb[o + 1] = blurG[t]! * invW;
      rgb[o + 2] = blurB[t]! * invW;
      filled[t] = 1;
      remaining--;
    }
  }
  // Third radius = max(tw, th): window covers the entire grid, so fastBlur equals the global mean.
  if (remaining > 0) {
    const meanW = totalW / cells;
    if (meanW >= 0.05) {
      const mr = totalR / totalW, mg = totalG / totalW, mb = totalB / totalW;
      for (let t = 0; t < cells; t++) {
        if (filled[t]) continue;
        const o = t * 3;
        rgb[o] = mr; rgb[o + 1] = mg; rgb[o + 2] = mb;
      }
    } else {
      const fb = Math.max(0.5, bright);
      for (let t = 0; t < cells; t++) {
        if (filled[t]) continue;
        const o = t * 3;
        rgb[o] = rgb[o + 1] = rgb[o + 2] = fb;
      }
    }
  }
  // Smooth the cell grid so the model has no blocky seams.
  for (let c = 0; c < 3; c++) {
    for (let t = 0; t < cells; t++) blurR[t] = rgb[t * 3 + c]!;
    fastBlur(blurR, tw, th, 2, blurTmp, blurG);
    for (let t = 0; t < cells; t++) {
      const v = blurG[t]!;
      rgb[t * 3 + c] = v > 0.12 ? v : 0.12;
    }
  }
  return { tw, th, rgb, sheet: findSheet(weight, tw, th) };
}

// ---------------------------------------------------------------------------

function otsu(values: Float32Array): number {
  const bins = 128;
  const hist = new Float64Array(bins);
  const total = values.length;
  for (let i = 0; i < total; i++) {
    const b = (values[i]! * bins) | 0;
    hist[b < 0 ? 0 : b >= bins ? bins - 1 : b]!++;
  }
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
  const { width: W, height: H, data } = img;
  const paper = fitPaper(img);
  const pTw = paper.tw, pTh = paper.th, pRgb = paper.rgb;
  const q = Math.max(W / pTw, H / pTh);
  const invQ = 1 / q;
  const scale = Math.min(1, MAX_ANALYSIS / Math.max(W, H));
  const w = Math.max(1, Math.round(W * scale)), h = Math.max(1, Math.round(H * scale));
  const n = w * h;

  // Precompute x-mappings once instead of Math.floor per full-res pixel.
  const axLut = new Int32Array(W);
  const cellLut = new Int32Array(W);
  for (let x = 0; x < W; x++) {
    const ax = ((x * w) / W) | 0;
    axLut[x] = ax < w ? ax : w - 1;
    cellLut[x] = (x * invQ) | 0;
  }

  // Pool the full-size photo into the analysis grid: average colour (stored in 0..255 sum),
  // and the *darkest* relative darkness, so a 1-2px pen line still fills its cell.
  const sum = new Float32Array(n * 3);
  const count = new Float32Array(n);
  const dark = new Float32Array(n);
  // Paper changes slowly, so sample it once per paper cell row segment with row-hoisted y interpolation.
  let k = 0;
  for (let y = 0; y < H; y++) {
    const ayRaw = ((y * h) / H) | 0;
    const ayRow = (ayRaw < h ? ayRaw : h - 1) * w;
    const py = Math.min(pTh - 1, Math.max(0, (y + 0.5) * invQ - 0.5));
    const y0 = py | 0;
    const y1 = y0 + 1 < pTh ? y0 + 1 : pTh - 1;
    const ayF = py - y0;
    const oneMinusAy = 1 - ayF;
    const row0 = y0 * pTw;
    const row1 = y1 * pTw;

    let lastCell = -1;
    let bgL255 = 255;
    let invBgL255 = 1 / 255;
    for (let x = 0; x < W; x++) {
      const cell = cellLut[x]!;
      if (cell !== lastCell) {
        const px = Math.min(pTw - 1, Math.max(0, (x + 0.5) * invQ - 0.5));
        const x0 = px | 0;
        const x1 = x0 + 1 < pTw ? x0 + 1 : pTw - 1;
        const axF = px - x0;
        const oneMinusAx = 1 - axF;
        const i00 = (row0 + x0) * 3, i10 = (row0 + x1) * 3;
        const i01 = (row1 + x0) * 3, i11 = (row1 + x1) * 3;
        const br = (pRgb[i00]! * oneMinusAx + pRgb[i10]! * axF) * oneMinusAy + (pRgb[i01]! * oneMinusAx + pRgb[i11]! * axF) * ayF;
        const bg = (pRgb[i00 + 1]! * oneMinusAx + pRgb[i10 + 1]! * axF) * oneMinusAy + (pRgb[i01 + 1]! * oneMinusAx + pRgb[i11 + 1]! * axF) * ayF;
        const bb = (pRgb[i00 + 2]! * oneMinusAx + pRgb[i10 + 2]! * axF) * oneMinusAy + (pRgb[i01 + 2]! * oneMinusAx + pRgb[i11 + 2]! * axF) * ayF;
        bgL255 = (0.299 * br + 0.587 * bg + 0.114 * bb) * 255;
        invBgL255 = 1 / bgL255;
        lastCell = cell;
      }
      const r = data[k]!, g = data[k + 1]!, b = data[k + 2]!;
      k += 4;
      const i = ayRow + axLut[x]!;
      const i3 = i * 3;
      sum[i3]! += r; sum[i3 + 1]! += g; sum[i3 + 2]! += b;
      count[i]!++;
      const l255 = 0.299 * r + 0.587 * g + 0.114 * b;
      const d = (bgL255 - l255) * invBgL255;
      if (d > dark[i]!) dark[i] = d;
    }
  }

  // Precompute analysis-grid x -> paper bilinear coords
  const px0Lut = new Int32Array(w);
  const px1Lut = new Int32Array(w);
  const paxLut = new Float32Array(w);
  const sheetTxLut = new Int32Array(w);
  const scaleXPaper = (W / w) * invQ;
  const scaleYPaper = (H / h) * invQ;
  for (let x = 0; x < w; x++) {
    const fx = (x + 0.5) * scaleXPaper;
    const clamped = fx - 0.5 < 0 ? 0 : fx - 0.5 > pTw - 1 ? pTw - 1 : fx - 0.5;
    const x0 = clamped | 0;
    px0Lut[x] = x0;
    px1Lut[x] = x0 + 1 < pTw ? x0 + 1 : pTw - 1;
    paxLut[x] = clamped - x0;
    const stx = fx | 0;
    sheetTxLut[x] = stx < pTw ? stx : pTw - 1;
  }

  const norm = new Float32Array(n * 3);
  const chroma = new Float32Array(n);
  const lumInk = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const fy = (y + 0.5) * scaleYPaper;
    const clampedY = fy - 0.5 < 0 ? 0 : fy - 0.5 > pTh - 1 ? pTh - 1 : fy - 0.5;
    const y0 = clampedY | 0;
    const y1 = y0 + 1 < pTh ? y0 + 1 : pTh - 1;
    const ayF = clampedY - y0;
    const oneMinusAy = 1 - ayF;
    const row0 = y0 * pTw;
    const row1 = y1 * pTw;
    const aRow = y * w;
    for (let x = 0; x < w; x++) {
      const i = aRow + x;
      const x0 = px0Lut[x]!, x1 = px1Lut[x]!;
      const axF = paxLut[x]!;
      const oneMinusAx = 1 - axF;
      const i00 = (row0 + x0) * 3, i10 = (row0 + x1) * 3;
      const i01 = (row1 + x0) * 3, i11 = (row1 + x1) * 3;
      const br = (pRgb[i00]! * oneMinusAx + pRgb[i10]! * axF) * oneMinusAy + (pRgb[i01]! * oneMinusAx + pRgb[i11]! * axF) * ayF;
      const bg = (pRgb[i00 + 1]! * oneMinusAx + pRgb[i10 + 1]! * axF) * oneMinusAy + (pRgb[i01 + 1]! * oneMinusAx + pRgb[i11 + 1]! * axF) * ayF;
      const bb = (pRgb[i00 + 2]! * oneMinusAx + pRgb[i10 + 2]! * axF) * oneMinusAy + (pRgb[i01 + 2]! * oneMinusAx + pRgb[i11 + 2]! * axF) * ayF;
      const cnt = count[i]!;
      const inv255Cnt = 1 / (255 * (cnt > 1 ? cnt : 1));
      const i3 = i * 3;
      let vr = (sum[i3]! * inv255Cnt) / br;
      let vg = (sum[i3 + 1]! * inv255Cnt) / bg;
      let vb = (sum[i3 + 2]! * inv255Cnt) / bb;
      if (vr > 1) vr = 1;
      if (vg > 1) vg = 1;
      if (vb > 1) vb = 1;
      norm[i3] = vr; norm[i3 + 1] = vg; norm[i3 + 2] = vb;
      const mx = vr > vg ? (vr > vb ? vr : vb) : (vg > vb ? vg : vb);
      const mn = vr < vg ? (vr < vb ? vr : vb) : (vg < vb ? vg : vb);
      chroma[i] = mx - mn;
      lumInk[i] = 1 - (0.299 * vr + 0.587 * vg + 0.114 * vb);
    }
  }
  // Colourfulness is smoothed (crayon texture is speckly); darkness is not (lines are thin).
  const chromaSm = fastBlur(chroma, w, h, 1);
  const ink = new Float32Array(n);
  const sheet = paper.sheet;
  if (sheet) {
    for (let y = 0; y < h; y++) {
      const styRaw = ((y + 0.5) * scaleYPaper) | 0;
      const sheetRow = (styRaw < pTh ? styRaw : pTh - 1) * pTw;
      const aRow = y * w;
      for (let x = 0; x < w; x++) {
        if (!sheet[sheetRow + sheetTxLut[x]!]) continue; // off the paper: table, wall, floor
        const i = aRow + x;
        const d0 = dark[i]! * 0.9;
        const l0 = lumInk[i]!;
        const c0 = chromaSm[i]! * 1.3;
        let v = d0 > l0 ? d0 : l0;
        if (c0 > v) v = c0;
        ink[i] = v > 1 ? 1 : v < 0 ? 0 : v;
      }
    }
  } else {
    for (let i = 0; i < n; i++) {
      const d0 = dark[i]! * 0.9;
      const l0 = lumInk[i]!;
      const c0 = chromaSm[i]! * 1.3;
      let v = d0 > l0 ? d0 : l0;
      if (c0 > v) v = c0;
      ink[i] = v > 1 ? 1 : v < 0 ? 0 : v;
    }
  }
  const autoThreshold = Math.min(0.32, Math.max(0.14, otsu(ink) * 0.8));
  return { w, h, norm, ink, autoThreshold };
}

// ---------------------------------------------------------------------------
// Morphology helpers on Uint8 masks (O(w*h) separable sliding hit-count)

function morph(
  mask: Uint8Array,
  w: number,
  h: number,
  r: number,
  dilate: boolean,
  tmpBuf?: Uint8Array<ArrayBuffer>,
  outBuf?: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> {
  const n = w * h;
  const tmp = tmpBuf && tmpBuf.length === n ? tmpBuf : new Uint8Array(n);
  const out = outBuf && outBuf.length === n ? outBuf : new Uint8Array(n);
  if (r <= 0) {
    out.set(mask);
    return out;
  }
  const hit = dilate ? 1 : 0;
  const miss = dilate ? 0 : 1;
  const winFull = 2 * r + 1;
  const rClampedX = Math.min(r, w - 1);

  // Horizontal pass: count `hit` pixels in sliding window [max(0, x-r), min(w-1, x+r)]
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let hits = 0;
    for (let x = 0; x <= rClampedX; x++) {
      if (mask[row + x] === hit) hits++;
    }
    if (w > winFull) {
      for (let x = 0; x < r; x++) {
        tmp[row + x] = hits > 0 ? hit : miss;
        if (mask[row + x + r + 1] === hit) hits++;
      }
      const xEnd = w - r - 1;
      for (let x = r; x < xEnd; x++) {
        tmp[row + x] = hits > 0 ? hit : miss;
        if (mask[row + x + r + 1] === hit) hits++;
        if (mask[row + x - r] === hit) hits--;
      }
      tmp[row + xEnd] = hits > 0 ? hit : miss;
      if (mask[row + xEnd - r] === hit) hits--;
      for (let x = xEnd + 1; x < w; x++) {
        tmp[row + x] = hits > 0 ? hit : miss;
        if (mask[row + x - r] === hit) hits--;
      }
    } else {
      for (let x = 0; x < w; x++) {
        tmp[row + x] = hits > 0 ? hit : miss;
        const add = x + r + 1;
        const rem = x - r;
        if (add < w && mask[row + add] === hit) hits++;
        if (rem >= 0 && mask[row + rem] === hit) hits--;
      }
    }
  }

  // Vertical pass: row-major sweep with Int32 column hit counters
  const colHits = new Int32Array(w);
  const initRows = Math.min(h, r + 1);
  for (let y = 0; y < initRows; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (tmp[row + x] === hit) colHits[x]!++;
    }
  }
  for (let y = 0; y < h; y++) {
    const outRow = y * w;
    for (let x = 0; x < w; x++) {
      out[outRow + x] = colHits[x]! > 0 ? hit : miss;
    }
    const addY = y + r + 1;
    const remY = y - r;
    if (addY < h && remY >= 0) {
      const addRow = addY * w;
      const remRow = remY * w;
      for (let x = 0; x < w; x++) {
        if (tmp[addRow + x] === hit) colHits[x]!++;
        if (tmp[remRow + x] === hit) colHits[x]!--;
      }
    } else if (addY < h) {
      const addRow = addY * w;
      for (let x = 0; x < w; x++) if (tmp[addRow + x] === hit) colHits[x]!++;
    } else if (remY >= 0) {
      const remRow = remY * w;
      for (let x = 0; x < w; x++) if (tmp[remRow + x] === hit) colHits[x]!--;
    }
  }
  return out;
}

/** Marks pixels reachable from the border through non-ink: everything else is the drawing. */
function fillEnclosed(mask: Uint8Array, w: number, h: number, stackBuf?: Int32Array): Uint8Array<ArrayBuffer> {
  const n = w * h;
  const outside = new Uint8Array(n);
  const stack = stackBuf && stackBuf.length >= n ? stackBuf : new Int32Array(n);
  let sp = 0;
  for (let x = 0; x < w; x++) {
    if (!outside[x] && !mask[x]) { outside[x] = 1; stack[sp++] = x; }
    const b = (h - 1) * w + x;
    if (!outside[b] && !mask[b]) { outside[b] = 1; stack[sp++] = b; }
  }
  for (let y = 0; y < h; y++) {
    const l = y * w;
    if (!outside[l] && !mask[l]) { outside[l] = 1; stack[sp++] = l; }
    const r = l + w - 1;
    if (!outside[r] && !mask[r]) { outside[r] = 1; stack[sp++] = r; }
  }
  while (sp > 0) {
    const i = stack[--sp]!;
    const y = (i / w) | 0;
    const x = i - y * w;
    if (x > 0 && !outside[i - 1] && !mask[i - 1]) { outside[i - 1] = 1; stack[sp++] = i - 1; }
    if (x < w - 1 && !outside[i + 1] && !mask[i + 1]) { outside[i + 1] = 1; stack[sp++] = i + 1; }
    if (y > 0 && !outside[i - w] && !mask[i - w]) { outside[i - w] = 1; stack[sp++] = i - w; }
    if (y < h - 1 && !outside[i + w] && !mask[i + w]) { outside[i + w] = 1; stack[sp++] = i + w; }
  }
  // Invert in-place: outside=1 -> 0, inside=0 -> 1.
  for (let i = 0; i < n; i++) outside[i] ^= 1;
  return outside;
}

function keepMainComponents(obj: Uint8Array, w: number, h: number, minRelative = 0.08): { mask: Uint8Array; largest: number } {
  const n = w * h;
  const label = new Int32Array(n).fill(-1);
  const sizes: number[] = [];
  const stack = new Int32Array(n);
  let largest = 0;
  for (let start = 0; start < n; start++) {
    if (!obj[start] || label[start] !== -1) continue;
    const id = sizes.length;
    let size = 0;
    let sp = 0;
    label[start] = id;
    stack[sp++] = start;
    while (sp > 0) {
      const i = stack[--sp]!;
      size++;
      const y = (i / w) | 0;
      const x = i - y * w;
      if (x > 0 && obj[i - 1] && label[i - 1] === -1) { label[i - 1] = id; stack[sp++] = i - 1; }
      if (x < w - 1 && obj[i + 1] && label[i + 1] === -1) { label[i + 1] = id; stack[sp++] = i + 1; }
      if (y > 0 && obj[i - w] && label[i - w] === -1) { label[i - w] = id; stack[sp++] = i - w; }
      if (y < h - 1 && obj[i + w] && label[i + w] === -1) { label[i + w] = id; stack[sp++] = i + w; }
    }
    sizes.push(size);
    if (size > largest) largest = size;
  }
  const minKeep = Math.max(largest * minRelative, n * 0.002);
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const id = label[i]!;
    if (id >= 0 && sizes[id]! >= minKeep) mask[i] = 1;
  }
  return { mask, largest };
}

/** Removes 8-connected blobs smaller than minArea pixels (paper grain, dust, JPEG noise). */
function dropSpecks(mask: Uint8Array, w: number, h: number, minArea: number, stackBuf?: Int32Array): Uint8Array<ArrayBuffer> {
  const n = w * h;
  const seen = new Uint8Array(n);
  const out = new Uint8Array(n);
  const stack = stackBuf && stackBuf.length >= n ? stackBuf : new Int32Array(n);
  // Only buffer the first minArea pixels; once reached, write directly to `out`.
  const smallBuf = new Int32Array(minArea);
  for (let start = 0; start < n; start++) {
    if (!mask[start] || seen[start]) continue;
    seen[start] = 1;
    let sp = 0;
    let count = 0;
    let kept = false;
    stack[sp++] = start;
    while (sp > 0) {
      const i = stack[--sp]!;
      if (kept) {
        out[i] = 1;
      } else {
        smallBuf[count++] = i;
        if (count >= minArea) {
          kept = true;
          for (let k = 0; k < count; k++) out[smallBuf[k]!] = 1;
        }
      }
      const y = (i / w) | 0;
      const x = i - y * w;
      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y + 1 < h ? y + 1 : h - 1;
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x + 1 < w ? x + 1 : w - 1;
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          const j = row + xx;
          if (mask[j] && !seen[j]) { seen[j] = 1; stack[sp++] = j; }
        }
      }
    }
  }
  return out;
}

/**
 * Removes shapes that touch the photo edge (the edge of another sheet, a table,
 * a hand or toy in frame) unless one is clearly the drawing itself: the largest
 * shape is kept, and so is anything at least 40% of its size.
 */
function dropEdgeClutter(mask: Uint8Array<ArrayBuffer>, w: number, h: number, stackBuf?: Int32Array): Uint8Array<ArrayBuffer> {
  const n = w * h;
  const label = new Int32Array(n).fill(-1);
  const sizes: number[] = [];
  const touches: number[] = [];
  const stack = stackBuf && stackBuf.length >= n ? stackBuf : new Int32Array(n);
  let largest = 0;
  for (let start = 0; start < n; start++) {
    if (!mask[start] || label[start] !== -1) continue;
    const id = sizes.length;
    let size = 0, edge = 0;
    let sp = 0;
    label[start] = id;
    stack[sp++] = start;
    while (sp > 0) {
      const i = stack[--sp]!;
      size++;
      const y = (i / w) | 0;
      const x = i - y * w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge = 1;
      if (x > 0 && mask[i - 1] && label[i - 1] === -1) { label[i - 1] = id; stack[sp++] = i - 1; }
      if (x < w - 1 && mask[i + 1] && label[i + 1] === -1) { label[i + 1] = id; stack[sp++] = i + 1; }
      if (y > 0 && mask[i - w] && label[i - w] === -1) { label[i - w] = id; stack[sp++] = i - w; }
      if (y < h - 1 && mask[i + w] && label[i + w] === -1) { label[i + w] = id; stack[sp++] = i + w; }
    }
    sizes.push(size);
    touches.push(edge);
    if (size > largest) largest = size;
  }
  if (!sizes.length) return mask;
  const keepThresh = largest * 0.4;
  const keep = new Uint8Array(sizes.length);
  let droppedAny = false;
  for (let id = 0; id < sizes.length; id++) {
    if (!touches[id] || sizes[id] === largest || sizes[id]! >= keepThresh) keep[id] = 1;
    else droppedAny = true;
  }
  if (!droppedAny) return mask;
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const id = label[i]!;
    if (id >= 0 && keep[id]) out[i] = 1;
  }
  return out;
}

function hasAnySet(arr?: Uint8Array): boolean {
  if (!arr) return false;
  for (let i = 0; i < arr.length; i++) if (arr[i]) return true;
  return false;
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
  const hasErased = hasAnySet(erased);
  const hasExcluded = hasAnySet(excluded);
  const maskA = new Uint8Array(n);
  const maskB = new Uint8Array(n);
  const morphTmp = new Uint8Array(n);
  const stackBuf = new Int32Array(n);

  if (hasErased && hasExcluded) {
    for (let i = 0; i < n; i++) maskA[i] = ink[i]! > threshold && !erased![i] && !excluded![i] ? 1 : 0;
  } else if (hasErased) {
    for (let i = 0; i < n; i++) maskA[i] = ink[i]! > threshold && !erased![i] ? 1 : 0;
  } else if (hasExcluded) {
    for (let i = 0; i < n; i++) maskA[i] = ink[i]! > threshold && !excluded![i] ? 1 : 0;
  } else {
    for (let i = 0; i < n; i++) maskA[i] = ink[i]! > threshold ? 1 : 0;
  }

  const dim = Math.min(w, h);
  const rSmall = Math.max(1, Math.round(dim / 220));
  morph(maskA, w, h, rSmall, true, morphTmp, maskB);
  morph(maskB, w, h, rSmall, false, morphTmp, maskA); // close tiny gaps in outlines
  let mask = dropSpecks(maskA, w, h, Math.max(6, Math.round(n * 0.00012)), stackBuf); // by size, so 1px pen lines survive
  if (hasErased || hasExcluded) {
    for (let i = 0; i < n; i++) if ((hasErased && erased![i]) || (hasExcluded && excluded![i])) mask[i] = 0;
  }
  mask = dropEdgeClutter(mask, w, h, stackBuf);

  // Pen outlines often have small breaks (where lines meet, or a light stroke).
  // Fill once as drawn, and once with gaps up to ~3% of the photo bridged; the
  // bridged fill only adds shapes thick enough to be real interiors.
  const filledSmall = fillEnclosed(mask, w, h, stackBuf);
  const rBig = Math.max(rSmall + 1, Math.round(dim / 70));
  morph(mask, w, h, rBig, true, morphTmp, maskA);
  morph(maskA, w, h, rBig, false, morphTmp, maskB);
  const filledBig = fillEnclosed(maskB, w, h, stackBuf);
  let hasExtra = false;
  for (let i = 0; i < n; i++) {
    if (filledBig[i] && !filledSmall[i]) { hasExtra = true; break; }
  }
  if (hasExtra) {
    morph(filledBig, w, h, rBig, false, morphTmp, maskA);
    morph(maskA, w, h, rBig, true, morphTmp, maskB);
    for (let i = 0; i < n; i++) {
      if (maskB[i]) filledSmall[i] = 1;
    }
  }

  // Erasing or excluding inside a closed outline should still remove it.
  if (hasErased || hasExcluded) {
    for (let i = 0; i < n; i++) if ((hasErased && erased![i]) || (hasExcluded && excluded![i])) filledSmall[i] = 0;
  }
  return filledSmall;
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
  const stack = new Int32Array(n);

  // 1. 8-connected component labeling
  for (let start = 0; start < n; start++) {
    if (!filled[start] || label[start] !== -1) continue;
    const id = compArea.length;
    let area = 0;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    let sp = 0;
    label[start] = id;
    stack[sp++] = start;
    while (sp > 0) {
      const i = stack[--sp]!;
      area++;
      const y = (i / w) | 0;
      const x = i - y * w;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      const y0 = y > 0 ? y - 1 : 0;
      const y1 = y + 1 < h ? y + 1 : h - 1;
      const x0 = x > 0 ? x - 1 : 0;
      const x1 = x + 1 < w ? x + 1 : w - 1;
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
          const j = row + xx;
          if (filled[j] && label[j] === -1) {
            label[j] = id;
            stack[sp++] = j;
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
      if (id >= 0 && alive[id]) owner[i] = id;
    }
    // Only enqueue boundary pixels (deep interior pixels have all 8 neighbors owned by the same component).
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const hasUp = y > 0, hasDn = y + 1 < h;
      for (let x = 0; x < w; x++) {
        const i = row + x;
        const oa = owner[i]!;
        if (oa < 0) continue;
        if (
          (x > 0 && owner[i - 1] !== oa) ||
          (x + 1 < w && owner[i + 1] !== oa) ||
          (hasUp && owner[i - w] !== oa) ||
          (hasDn && owner[i + w] !== oa) ||
          (hasUp && x > 0 && owner[i - w - 1] !== oa) ||
          (hasUp && x + 1 < w && owner[i - w + 1] !== oa) ||
          (hasDn && x > 0 && owner[i + w - 1] !== oa) ||
          (hasDn && x + 1 < w && owner[i + w + 1] !== oa)
        ) {
          queue[qTail++] = i;
        }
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
      const uy = (u / w) | 0;
      const ux = u - uy * w;
      const y0 = uy > 0 ? uy - 1 : 0;
      const y1 = uy + 1 < h ? uy + 1 : h - 1;
      const x0 = ux > 0 ? ux - 1 : 0;
      const x1 = ux + 1 < w ? ux + 1 : w - 1;
      for (let yy = y0; yy <= y1; yy++) {
        const row = yy * w;
        for (let xx = x0; xx <= x1; xx++) {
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
 * drawings are present (or 0–1 items when there is at most one drawing), along
 * with the already-computed filled mask so callers don't recompute it.
 */
export function splitAnalysisWithMask(
  a: Analysis,
  threshold = a.autoThreshold,
  opts?: SplitOptions,
): { filled: Uint8Array; splits: SplitDrawing[] } {
  const filled = buildFilledMask(a, threshold);
  const comps = splitMaskComponents(filled, a.w, a.h, opts);
  const splits = comps.map((c) => ({
    analysis: cropAnalysis(a, c.crop),
    excluded: c.excluded,
    bbox: c.bbox,
    crop: c.crop,
    area: c.area,
  }));
  return { filled, splits };
}

/**
 * Analyses a page and returns individual cropped drawings when multiple separate
 * drawings are present (or 0–1 items when there is at most one drawing).
 */
export function splitAnalysis(a: Analysis, threshold = a.autoThreshold, opts?: SplitOptions): SplitDrawing[] {
  return splitAnalysisWithMask(a, threshold, opts).splits;
}

// ---------------------------------------------------------------------------

/**
 * @param erased optional per-pixel mask (1 = rubbed out by the eraser), same
 * size as the analysis. Erased pixels never count as drawing.
 * @param excluded optional per-pixel mask (1 = belongs to a sibling drawing
 * from a multi-drawing page). Kept separate from user eraser strokes.
 * @param precomputedFilled optional precomputed result of buildFilledMask for the same inputs.
 */
export function makeCutout(
  a: Analysis,
  threshold: number,
  erased?: Uint8Array,
  excluded?: Uint8Array,
  precomputedFilled?: Uint8Array,
): Cutout | null {
  const { w, h, norm } = a;
  const n = w * h;
  const filled = precomputedFilled ?? buildFilledMask(a, threshold, erased, excluded);
  const { mask: main, largest } = keepMainComponents(filled, w, h, excluded ? 0.02 : 0.08);
  if (largest < n * 0.004) return null;

  // Feather: blur the hard mask (O(n) running sum, reusing ping-pong buffers) and re-sharpen.
  const bufA = new Float32Array(n);
  const bufB = new Float32Array(n);
  for (let i = 0; i < n; i++) bufA[i] = main[i]!;
  const blurTmp = new Float32Array(n);
  fastBlur(bufA, w, h, 2, blurTmp, bufB);
  const alpha = fastBlur(bufB, w, h, 1, blurTmp, bufA);
  let coverageCount = 0;
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      let t = (alpha[i]! - 0.3) * 2.5;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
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
  const outData = out.data;
  for (let y = 0; y < ch; y++) {
    const srcRow = (y + minY) * w + minX;
    const dstRow = y * cw;
    for (let x = 0; x < cw; x++) {
      const i = srcRow + x;
      const aByte = Math.round(alpha[i]! * 255);
      if (aByte === 0) continue; // outData is already zeroed; transparent pixels don't contribute
      const o = (dstRow + x) * 4;
      const i3 = i * 3;
      const r0 = norm[i3]!, g0 = norm[i3 + 1]!, b0 = norm[i3 + 2]!;
      // Deepen crayon colours a touch (via LUT for x^1.15) and boost saturation.
      let rr = POW_115_LUT[(r0 * POW_115_LEN + 0.5) | 0]!;
      let gg = POW_115_LUT[(g0 * POW_115_LEN + 0.5) | 0]!;
      let bb = POW_115_LUT[(b0 * POW_115_LEN + 0.5) | 0]!;
      const l = 0.299 * rr + 0.587 * gg + 0.114 * bb;
      rr = l + (rr - l) * 1.3;
      gg = l + (gg - l) * 1.3;
      bb = l + (bb - l) * 1.3;
      // Bare paper inside the shape reads as soft warm white.
      outData[o] = rr <= 0 ? 0 : rr >= 1 ? 255 : Math.round(rr * 255);
      outData[o + 1] = gg <= 0 ? 0 : gg >= 1 ? 252 : Math.round(gg * 252);
      outData[o + 2] = bb <= 0 ? 0 : bb >= 1 ? 246 : Math.round(bb * 246);
      outData[o + 3] = aByte;
    }
  }
  fctx.putImageData(out, 0, 0);

  const canvas = scaleCanvas(full, 512);
  const preview = scaleCanvas(full, 384, "#ffffff");
  return { canvas, preview, aspect: cw / ch, coverage: coverageCount / n, crop: { x: minX, y: minY, w: cw, h: ch } };
}

function scaleCanvas(src: HTMLCanvasElement, max: number, background?: string): HTMLCanvasElement {
  const s = Math.min(1, max / Math.max(src.width, src.height));
  if (s === 1 && !background) return src;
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
 * Encodes a cutout's PNG and JPEG preview concurrently, downscaling if needed
 * to guarantee both blobs fit under maxBytes (MAX_IMAGE_BYTES).
 */
export async function encodeCutoutBlobs(
  cut: Pick<Cutout, "canvas" | "preview">,
  maxBytes: number,
): Promise<{ image: Blob; preview: Blob }> {
  const encodeImage = async () => {
    let image = await canvasToBlob(cut.canvas, "image/png");
    for (const dim of [384, 288, 220]) {
      if (image.size <= maxBytes) break;
      image = await canvasToBlob(scaleCanvas(cut.canvas, dim), "image/png");
    }
    if (image.size > maxBytes) throw new Error("Drawing image is too large to upload.");
    return image;
  };
  const encodePreview = async () => {
    let preview = await canvasToBlob(cut.preview, "image/jpeg", 0.85);
    if (preview.size > maxBytes) preview = await canvasToBlob(cut.preview, "image/jpeg", 0.65);
    if (preview.size > maxBytes) preview = await canvasToBlob(scaleCanvas(cut.preview, 256, "#ffffff"), "image/jpeg", 0.7);
    if (preview.size > maxBytes) throw new Error("Drawing preview is too large to upload.");
    return preview;
  };
  const [image, preview] = await Promise.all([encodeImage(), encodePreview()]);
  return { image, preview };
}
