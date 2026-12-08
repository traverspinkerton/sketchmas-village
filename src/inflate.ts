import * as THREE from "three";

/**
 * "Balloon" inflation: turns a flat cutout's silhouette into a puffy,
 * plush-toy-like mesh. Height at each pixel grows with its distance from the
 * outline using a pillowy dome profile, outlines are softly smoothed, seam
 * normals wrap cleanly around the rim, and the drawing appears on both sides.
 */

const INF = 1e20;

function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array) {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    while (s <= z[k]!) {
      k--;
      s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1]! < q) k++;
    d[q] = (q - v[k]!) * (q - v[k]!) + f[v[k]!]!;
  }
}

/** Exact Euclidean distance from each inside pixel to the nearest outside pixel. */
function distanceTransform(inside: Uint8Array, W: number, H: number): Float32Array {
  const nPixels = W * H;
  const grid = new Float64Array(nPixels);
  for (let i = 0; i < nPixels; i++) grid[i] = inside[i] ? INF : 0;
  const n = Math.max(W, H);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = grid[y * W + x]!;
    edt1d(f, H, d, v, z);
    for (let y = 0; y < H; y++) grid[y * W + x] = d[y]!;
  }
  const out = new Float32Array(nPixels);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) f[x] = grid[row + x]!;
    edt1d(f, W, d, v, z);
    for (let x = 0; x < W; x++) out[row + x] = Math.sqrt(d[x]!);
  }
  return out;
}

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Normalized silhouette landmarks (height = 1, feet at y = 0, x centered on 0)
 * extracted during inflation so procedural cartoon features (eyes, cheeks,
 * feet, wings, wheels, shadow) sit flush on the puffed surface.
 */
export interface BodyAnatomy {
  /** Normalized width (aspect ratio). */
  width: number;
  /** Maximum front half-thickness (normalized). */
  maxZ: number;
  /** Front-facing eye anchors (left & right on +Z) and suggested radius. */
  frontEyes: { left: Point3; right: Point3; radius: number };
  /** Side-facing head anchor (on +Z; mirror z for -Z) for left & right facings. */
  sideEye: {
    left: Point3 & { radius: number };
    right: Point3 & { radius: number };
  };
  /** Bottom silhouette span for placing feet or wheels. */
  bottom: { minX: number; maxX: number; centerX: number; width: number; z: number };
  /** Mid-body span for placing wings on flyers. */
  mid: { minX: number; maxX: number; centerX: number; y: number; z: number };
  /** Dominant drawing RGB (0..255) for tinting matching nubs/wings. */
  dominantRgb: [number, number, number];
}

export interface Inflated {
  geometry: THREE.BufferGeometry;
  /** Width / height of the resulting shape (height is normalized to 1). */
  aspect: number;
  /** Precomputed landmarks for cartoon features. */
  anatomy: BodyAnatomy;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function inflate(
  image: CanvasImageSource & { width: number; height: number },
  resolution = 52,
  puff = 0.56,
): Inflated {
  const iw = image.width, ih = image.height;
  const s = resolution / Math.max(iw, ih);
  const gw = Math.max(6, Math.round(iw * s)), gh = Math.max(6, Math.round(ih * s));
  const canvas = document.createElement("canvas");
  canvas.width = gw;
  canvas.height = gh;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0, gw, gh);
  const data = ctx.getImageData(0, 0, gw, gh).data;

  // Pad by two pixels so soft silhouette smoothing always has outside neighbours.
  const PAD = 2;
  const W = gw + PAD * 2, H = gh + PAD * 2;
  const rawAlpha = new Float32Array(W * H);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      rawAlpha[(y + PAD) * W + (x + PAD)] = data[(y * gw + x) * 4 + 3]! / 255;
    }
  }

  // Subtle 3x3 Gaussian blur + slightly generous threshold rounds jagged
  // cutout edges and thickens spindly limbs so they inflate into cute plush shapes.
  const blurred = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      blurred[i] =
        (rawAlpha[i]! * 4 +
          (rawAlpha[i - 1]! + rawAlpha[i + 1]! + rawAlpha[i - W]! + rawAlpha[i + W]!) * 2 +
          (rawAlpha[i - W - 1]! + rawAlpha[i - W + 1]! + rawAlpha[i + W - 1]! + rawAlpha[i + W + 1]!)) /
        16;
    }
  }

  const inside = new Uint8Array(W * H);
  let insideCount = 0;
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (blurred[i]! > 0.42 || rawAlpha[i]! > 0.5) {
        inside[i] = 1;
        insideCount++;
      }
    }
  }
  // Fallback in case a tiny/faint image had no pixels pass the threshold.
  if (insideCount < 9) {
    const cx = Math.floor(W / 2), cy = Math.floor(H / 2);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const idx = (cy + dy) * W + (cx + dx);
        if (!inside[idx]) {
          inside[idx] = 1;
          insideCount++;
        }
      }
    }
  }

  const dist = distanceTransform(inside, W, H);
  const boundary = new Uint8Array(W * H);
  const boundaryIdx = new Int32Array(insideCount);
  const interiorIdx = new Int32Array(insideCount);
  let bCount = 0;
  let intCount = 0;
  let dmax = 1;
  for (let y = 1; y < H - 1; y++) {
    const row = y * W;
    for (let x = 1; x < W - 1; x++) {
      const i = row + x;
      if (!inside[i]) continue;
      const d1 = dist[i]! - 1;
      if (d1 > dmax) dmax = d1;
      if (!inside[i - 1] || !inside[i + 1] || !inside[i - W] || !inside[i + W]) {
        boundary[i] = 1;
        boundaryIdx[bCount++] = i;
      } else {
        interiorIdx[intCount++] = i;
      }
    }
  }

  // Pillowy, chubby plush profile: blends a spherical dome sqrt(2t - t^2)
  // (vertical tangent at the rim so edges feel rounded, not flat-sided) with
  // a gentle power curve so thick areas bulge softly like a stuffed toy.
  const maxDim = Math.max(gw, gh);
  const targetPeak = clamp(puff * dmax, maxDim * 0.085, maxDim * 0.21);
  const invDmax = 1 / Math.max(1, dmax);
  let height = new Float32Array(W * H);
  for (let k = 0; k < intCount; k++) {
    const i = interiorIdx[k]!;
    const t = clamp((dist[i]! - 1) * invDmax, 0, 1);
    const dome = Math.sqrt(Math.max(0, 2 * t - t * t));
    const soft = Math.pow(t, 0.55);
    const profile = dome * 0.65 + soft * 0.35;
    height[i] = targetPeak * profile + 0.3;
  }

  // Relax interior heights for a silky-smooth plush cushion surface (outline pinned at 0).
  // Non-interior cells stay 0 permanently in both ping-pong buffers, so no full-grid copy is needed.
  let heightBufB = new Float32Array(W * H);
  for (let it = 0; it < 10; it++) {
    for (let k = 0; k < intCount; k++) {
      const i = interiorIdx[k]!;
      const avg =
        (height[i - 1]! + height[i + 1]! + height[i - W]! + height[i + W]!) * 0.2 +
        (height[i - W - 1]! + height[i - W + 1]! + height[i + W - 1]! + height[i + W + 1]!) * 0.05;
      heightBufB[i] = height[i]! * 0.35 + avg * 0.65;
    }
    const tmp = height;
    height = heightBufB;
    heightBufB = tmp;
  }

  // Pixel-centre positions, then Taubin-style smoothing of the staircase outline
  // (smooths jagged steps without shrinking the silhouette).
  const px = new Float32Array(W * H), py = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      px[row + x] = x;
      py[row + x] = y;
    }
  }
  const bxTmp = new Float32Array(bCount);
  const byTmp = new Float32Array(bCount);
  const smoothBoundary = (weight: number) => {
    for (let k = 0; k < bCount; k++) {
      const i = boundaryIdx[k]!;
      let sx = 0, sy = 0, c = 0;
      const r0 = i - W, r2 = i + W;
      if (boundary[r0 - 1]) { sx += px[r0 - 1]!; sy += py[r0 - 1]!; c++; }
      if (boundary[r0])     { sx += px[r0]!;     sy += py[r0]!;     c++; }
      if (boundary[r0 + 1]) { sx += px[r0 + 1]!; sy += py[r0 + 1]!; c++; }
      if (boundary[i - 1])  { sx += px[i - 1]!;  sy += py[i - 1]!;  c++; }
      sx += px[i]!; sy += py[i]!; c++; // boundary[i] is always 1
      if (boundary[i + 1])  { sx += px[i + 1]!;  sy += py[i + 1]!;  c++; }
      if (boundary[r2 - 1]) { sx += px[r2 - 1]!; sy += py[r2 - 1]!; c++; }
      if (boundary[r2])     { sx += px[r2]!;     sy += py[r2]!;     c++; }
      if (boundary[r2 + 1]) { sx += px[r2 + 1]!; sy += py[r2 + 1]!; c++; }
      bxTmp[k] = px[i]! + (sx / c - px[i]!) * weight;
      byTmp[k] = py[i]! + (sy / c - py[i]!) * weight;
    }
    for (let k = 0; k < bCount; k++) {
      const i = boundaryIdx[k]!;
      px[i] = bxTmp[k]!;
      py[i] = byTmp[k]!;
    }
  };
  for (let it = 0; it < 5; it++) {
    smoothBoundary(0.5);
    smoothBoundary(-0.32);
  }
  // Lightly relax the ring of interior vertices adjacent to the boundary so edge quads stay clean.
  {
    const adjIdx = new Int32Array(intCount);
    const axTmp = new Float32Array(intCount);
    const ayTmp = new Float32Array(intCount);
    let adjCount = 0;
    const inv6 = 1 / 6;
    for (let k = 0; k < intCount; k++) {
      const i = interiorIdx[k]!;
      if (boundary[i - 1] || boundary[i + 1] || boundary[i - W] || boundary[i + W]) {
        adjIdx[adjCount] = i;
        axTmp[adjCount] = (px[i]! * 2 + px[i - 1]! + px[i + 1]! + px[i - W]! + px[i + W]!) * inv6;
        ayTmp[adjCount] = (py[i]! * 2 + py[i - 1]! + py[i + 1]! + py[i - W]! + py[i + W]!) * inv6;
        adjCount++;
      }
    }
    for (let k = 0; k < adjCount; k++) {
      const i = adjIdx[k]!;
      px[i] = axTmp[k]!;
      py[i] = ayTmp[k]!;
    }
  }

  const frontCount = insideCount;
  const totalVerts = frontCount * 2;
  const index = new Int32Array(W * H).fill(-1);
  const boundaryVerts = new Int32Array(bCount);
  let bvCount = 0;
  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxZ = 0;
  let count = 0;
  const invGw = 1 / gw, invGh = 1 / gh;
  for (let i = 0; i < W * H; i++) {
    if (!inside[i]) continue;
    const vIdx = count++;
    index[i] = vIdx;
    if (boundary[i] === 1) boundaryVerts[bvCount++] = vIdx;
    const vx = px[i]! - PAD + 0.5;
    const vyRaw = py[i]! - PAD + 0.5;
    const vy = gh - vyRaw;
    const vz = height[i]!;
    const u = clamp(vx * invGw, 0, 1);
    const v = 1 - clamp(vyRaw * invGh, 0, 1);
    const p3 = vIdx * 3;
    const p2 = vIdx * 2;
    positions[p3] = vx;
    positions[p3 + 1] = vy;
    positions[p3 + 2] = vz;
    uvs[p2] = u;
    uvs[p2 + 1] = v;
    if (vx < minX) minX = vx;
    if (vx > maxX) maxX = vx;
    if (vy < minY) minY = vy;
    if (vy > maxY) maxY = vy;
    if (vz > maxZ) maxZ = vz;
  }

  // Normalize front & mirrored back vertices in one pass (height 1, feet at y=0, centred on x).
  const scale = 1 / Math.max(1e-6, maxY - minY);
  const cx = (minX + maxX) * 0.5;
  const backPosOff = frontCount * 3;
  const backUvOff = frontCount * 2;
  for (let k = 0; k < frontCount; k++) {
    const f3 = k * 3;
    const nx = (positions[f3]! - cx) * scale;
    const ny = (positions[f3 + 1]! - minY) * scale;
    const nz = positions[f3 + 2]! * scale;
    positions[f3] = nx;
    positions[f3 + 1] = ny;
    positions[f3 + 2] = nz;
    const b3 = backPosOff + f3;
    positions[b3] = nx;
    positions[b3 + 1] = ny;
    positions[b3 + 2] = -nz;
    const f2 = k * 2;
    uvs[backUvOff + f2] = uvs[f2]!;
    uvs[backUvOff + f2 + 1] = uvs[f2 + 1]!;
  }
  const normMaxZ = maxZ * scale;
  const aspect = (maxX - minX) * scale;

  // Max 2 quads * 6 indices = 12 indices per cell; exact count <= (W-1)*(H-1)*12
  const maxIdx = (W - 1) * (H - 1) * 12;
  const idxBuf = totalVerts > 65535 ? new Uint32Array(maxIdx) : new Uint16Array(maxIdx);
  let ic = 0;
  for (let y = 0; y < H - 1; y++) {
    const r0 = y * W;
    const r1 = r0 + W;
    for (let x = 0; x < W - 1; x++) {
      const a = index[r0 + x]!, b = index[r0 + x + 1]!;
      const c = index[r1 + x]!, d = index[r1 + x + 1]!;
      const n = (a >= 0 ? 1 : 0) + (b >= 0 ? 1 : 0) + (c >= 0 ? 1 : 0) + (d >= 0 ? 1 : 0);
      if (n === 4) {
        idxBuf[ic++] = a; idxBuf[ic++] = c; idxBuf[ic++] = b;
        idxBuf[ic++] = b + frontCount; idxBuf[ic++] = c + frontCount; idxBuf[ic++] = a + frontCount;
        idxBuf[ic++] = b; idxBuf[ic++] = c; idxBuf[ic++] = d;
        idxBuf[ic++] = d + frontCount; idxBuf[ic++] = c + frontCount; idxBuf[ic++] = b + frontCount;
      } else if (n === 3) {
        let t0: number, t1: number, t2: number;
        if (a < 0) { t0 = b; t1 = c; t2 = d; }
        else if (b < 0) { t0 = a; t1 = c; t2 = d; }
        else if (c < 0) { t0 = a; t1 = d; t2 = b; }
        else { t0 = a; t1 = c; t2 = b; }
        idxBuf[ic++] = t0; idxBuf[ic++] = t1; idxBuf[ic++] = t2;
        idxBuf[ic++] = t2 + frontCount; idxBuf[ic++] = t1 + frontCount; idxBuf[ic++] = t0 + frontCount;
      }
    }
  }
  const indices = idxBuf.subarray(0, ic);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();

  // Weld seam normals between front & back boundary vertices so the rim wraps
  // smoothly like a plush pillow AND inverted-hull ink outlines expand cleanly
  // with zero seam crack.
  const normAttr = geometry.attributes.normal as THREE.BufferAttribute;
  const nArr = normAttr.array as Float32Array;
  for (let m = 0; m < bvCount; m++) {
    const k = boundaryVerts[m]!;
    const f3 = k * 3;
    const b3 = (k + frontCount) * 3;
    let nx = nArr[f3]! + nArr[b3]!;
    let ny = nArr[f3 + 1]! + nArr[b3 + 1]!;
    const len = Math.hypot(nx, ny);
    if (len > 1e-4) {
      const invL = 1 / len;
      nx *= invL;
      ny *= invL;
      nArr[f3] = nx; nArr[f3 + 1] = ny; nArr[f3 + 2] = 0;
      nArr[b3] = nx; nArr[b3 + 1] = ny; nArr[b3 + 2] = 0;
    }
  }
  normAttr.needsUpdate = true;
  geometry.computeBoundingSphere();

  const anatomy = extractAnatomy({
    W, H, PAD, gw, gh, inside, dist, dmax, height, data,
    scale, cx, minY, aspect, normMaxZ,
  });

  return { geometry, aspect, anatomy };
}

interface AnatomyInput {
  W: number;
  H: number;
  PAD: number;
  gw: number;
  gh: number;
  inside: Uint8Array;
  dist: Float32Array;
  dmax: number;
  height: Float32Array;
  data: Uint8ClampedArray;
  scale: number;
  cx: number;
  minY: number;
  aspect: number;
  normMaxZ: number;
}

function extractAnatomy(inp: AnatomyInput): BodyAnatomy {
  const { W, H, PAD, gw, gh, inside, dist, dmax, height, data, scale, cx, minY, aspect, normMaxZ } = inp;

  const gridToNormX = (gx: number) => (gx - PAD + 0.5 - cx) * scale;
  const gridToNormY = (gy: number) => (gh - (gy - PAD + 0.5) - minY) * scale;
  const normToGridX = (nx: number) => nx / scale + cx + PAD - 0.5;
  const normToGridY = (ny: number) => gh - (ny / scale + minY) + PAD - 0.5;

  // Bilinear sample of the normalized front surface Z at any normalized (nx, ny).
  const sampleSurfaceZ = (nx: number, ny: number): number => {
    const gx = clamp(normToGridX(nx), 0, W - 2);
    const gy = clamp(normToGridY(ny), 0, H - 2);
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const fx = gx - x0, fy = gy - y0;
    const h00 = height[y0 * W + x0]!;
    const h10 = height[y0 * W + x0 + 1]!;
    const h01 = height[(y0 + 1) * W + x0]!;
    const h11 = height[(y0 + 1) * W + x0 + 1]!;
    const h = (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
    return h * scale;
  };

  // Precompute contiguous horizontal runs per row so we know head width vs thin ears/hats.
  const rowSpanW = new Float32Array(W * H);
  const rowSpanCenterX = new Float32Array(W * H);
  let maxRowSpan = 1e-4;
  for (let y = 1; y < H - 1; y++) {
    let x = 1;
    while (x < W - 1) {
      if (!inside[y * W + x]) { x++; continue; }
      const start = x;
      while (x < W - 1 && inside[y * W + x]) x++;
      const end = x - 1;
      const wNorm = (end - start + 1) * scale;
      const cNorm = gridToNormX((start + end) * 0.5);
      if (wNorm > maxRowSpan) maxRowSpan = wNorm;
      for (let k = start; k <= end; k++) {
        rowSpanW[y * W + k] = wNorm;
        rowSpanCenterX[y * W + k] = cNorm;
      }
    }
  }

  // --- Front-facing head search ---
  let bestFrontScore = -1;
  let frontHeadX = 0, frontHeadY = 0.66, frontHeadSpanW = aspect * 0.6;
  const searchFront = (minSpanFrac: number) => {
    for (let y = 1; y < H - 1; y++) {
      const ny = gridToNormY(y);
      if (ny < 0.44 || ny > 0.88) continue;
      const yPref = Math.exp(-Math.pow((ny - 0.70) / 0.19, 2));
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!inside[i]) continue;
        const sw = rowSpanW[i]!;
        if (sw < maxRowSpan * minSpanFrac) continue;
        const nx = gridToNormX(x);
        const thickness = dist[i]! / Math.max(1, dmax);
        const centerBias = 1 - 0.45 * clamp(Math.abs(nx) / Math.max(0.1, aspect * 0.5), 0, 1);
        const spanCenter = rowSpanCenterX[i]!;
        const spanCenterBonus = 1 - 0.55 * clamp(Math.abs(nx - spanCenter) / (sw * 0.5 + 1e-4), 0, 1);
        const score = (0.28 + 0.72 * thickness) * yPref * centerBias * spanCenterBonus;
        if (score > bestFrontScore) {
          bestFrontScore = score;
          frontHeadX = spanCenter;
          frontHeadY = ny;
          frontHeadSpanW = sw;
        }
      }
    }
  };
  searchFront(0.24);
  if (bestFrontScore < 0) searchFront(0.1);

  const eyeRadius = clamp(frontHeadSpanW * 0.135, 0.044, 0.070);
  let eyeSep = clamp(frontHeadSpanW * 0.195, eyeRadius * 1.18, Math.min(0.138, frontHeadSpanW * 0.32));
  // Ensure both front eyes sit securely on inflated surface (not overhanging thin silhouettes).
  while (eyeSep > eyeRadius * 0.85) {
    const zl = sampleSurfaceZ(frontHeadX - eyeSep, frontHeadY);
    const zr = sampleSurfaceZ(frontHeadX + eyeSep, frontHeadY);
    if (zl > normMaxZ * 0.22 && zr > normMaxZ * 0.22) break;
    eyeSep *= 0.85;
  }
  const frontLeftZ = Math.max(normMaxZ * 0.3, sampleSurfaceZ(frontHeadX - eyeSep, frontHeadY));
  const frontRightZ = Math.max(normMaxZ * 0.3, sampleSurfaceZ(frontHeadX + eyeSep, frontHeadY));

  // --- Side-facing head search (both left & right in one pass) ---
  let bestScoreL = -1, bxL = -aspect * 0.2, byL = 0.68, bSpanL = aspect * 0.5;
  let bestScoreR = -1, bxR = aspect * 0.2, byR = 0.68, bSpanR = aspect * 0.5;
  const invHalfAspect = 1 / Math.max(0.1, aspect * 0.5);
  const invDmaxA = 1 / Math.max(1, dmax);
  for (let y = 1; y < H - 1; y++) {
    const ny = gridToNormY(y);
    if (ny < 0.42 || ny > 0.89) continue;
    const yPref = Math.exp(-Math.pow((ny - 0.69) / 0.21, 2));
    const row = y * W;
    for (let x = 1; x < W - 1; x++) {
      const i = row + x;
      if (!inside[i]) continue;
      const thickness = dist[i]! * invDmaxA;
      if (thickness < 0.22) continue;
      const nx = gridToNormX(x);
      const base = (0.3 + 0.7 * thickness) * yPref;
      const normX = nx * invHalfAspect;
      const sideNormL = clamp((-normX + 1) * 0.5, 0, 1);
      const scoreL = base * (0.2 + 0.8 * Math.pow(sideNormL, 1.35));
      if (scoreL > bestScoreL) {
        bestScoreL = scoreL; bxL = nx; byL = ny; bSpanL = rowSpanW[i]!;
      }
      const sideNormR = clamp((normX + 1) * 0.5, 0, 1);
      const scoreR = base * (0.2 + 0.8 * Math.pow(sideNormR, 1.35));
      if (scoreR > bestScoreR) {
        bestScoreR = scoreR; bxR = nx; byR = ny; bSpanR = rowSpanW[i]!;
      }
    }
  }
  const finalizeSideEye = (dir: -1 | 1, bx: number, by: number, bSpan: number): Point3 & { radius: number } => {
    const nudge = dir * clamp(bSpan * 0.08, 0.015, 0.055);
    if (sampleSurfaceZ(bx + nudge, by) > normMaxZ * 0.35) bx += nudge;
    const bz = Math.max(normMaxZ * 0.32, sampleSurfaceZ(bx, by));
    const r = clamp(Math.min(bSpan, 0.55) * 0.145, 0.045, 0.074);
    return { x: bx, y: by, z: bz, radius: r };
  };

  // --- Bottom span (feet & wheels) and Mid-body span (wings) ---
  let botMinX = Infinity, botMaxX = -Infinity, botZ = 0;
  let midMinX = Infinity, midMaxX = -Infinity, midZ = 0;
  for (let y = 1; y < H - 1; y++) {
    const ny = gridToNormY(y);
    const inBot = ny >= 0.02 && ny <= 0.20;
    const inMid = ny >= 0.44 && ny <= 0.64;
    if (!inBot && !inMid) continue;
    const row = y * W;
    for (let x = 1; x < W - 1; x++) {
      const i = row + x;
      if (!inside[i]) continue;
      const nx = gridToNormX(x);
      const nz = height[i]! * scale;
      if (inBot) {
        if (nx < botMinX) botMinX = nx;
        if (nx > botMaxX) botMaxX = nx;
        if (nz > botZ) botZ = nz;
      }
      if (inMid) {
        if (nx < midMinX) midMinX = nx;
        if (nx > midMaxX) midMaxX = nx;
        if (nz > midZ) midZ = nz;
      }
    }
  }
  if (!isFinite(botMinX)) { botMinX = -aspect * 0.3; botMaxX = aspect * 0.3; botZ = normMaxZ * 0.6; }
  if (!isFinite(midMinX)) { midMinX = -aspect * 0.4; midMaxX = aspect * 0.4; midZ = normMaxZ * 0.8; }

  // --- Dominant vibrant drawing color (for harmonizing feet/wings) ---
  let rSum = 0, gSum = 0, bSum = 0, wSum = 0;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const p = (y * gw + x) * 4;
      if (data[p + 3]! < 160) continue;
      const r = data[p]!, g = data[p + 1]!, b = data[p + 2]!;
      const maxC = Math.max(r, g, b), minC = Math.min(r, g, b);
      const sat = (maxC - minC) / Math.max(1, maxC);
      // Weight colorful crayon strokes higher than white paper fills.
      const weight = 0.15 + sat * 2.5;
      rSum += r * weight;
      gSum += g * weight;
      bSum += b * weight;
      wSum += weight;
    }
  }
  const dominantRgb: [number, number, number] =
    wSum > 0
      ? [Math.round(rSum / wSum), Math.round(gSum / wSum), Math.round(bSum / wSum)]
      : [235, 145, 95];

  return {
    width: aspect,
    maxZ: normMaxZ,
    frontEyes: {
      left: { x: frontHeadX - eyeSep, y: frontHeadY, z: frontLeftZ },
      right: { x: frontHeadX + eyeSep, y: frontHeadY, z: frontRightZ },
      radius: eyeRadius,
    },
    sideEye: {
      left: finalizeSideEye(-1, bxL, byL, bSpanL),
      right: finalizeSideEye(1, bxR, byR, bSpanR),
    },
    bottom: {
      minX: botMinX,
      maxX: botMaxX,
      centerX: (botMinX + botMaxX) * 0.5,
      width: Math.max(0.1, botMaxX - botMinX),
      z: Math.max(normMaxZ * 0.35, botZ),
    },
    mid: {
      minX: midMinX,
      maxX: midMaxX,
      centerX: (midMinX + midMaxX) * 0.5,
      y: 0.54,
      z: Math.max(normMaxZ * 0.45, midZ),
    },
    dominantRgb,
  };
}

/**
 * Texture from a transparent cutout. Downscales before bleeding colours outward
 * past the edge via a fast frontier BFS so the rim of the mesh never samples
 * black, transparent pixels and large villages stay light on mobile GPU/CPU.
 */
export function cutoutTexture(
  image: CanvasImageSource & { width: number; height: number },
  opts?: { maxSize?: number; bleedPasses?: number; anisotropy?: number },
): THREE.CanvasTexture {
  const defaultMax =
    typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches ? 384 : 512;
  const maxSize = opts?.maxSize ?? defaultMax;
  const bleedPasses = opts?.bleedPasses ?? 6;
  const iw = image.width, ih = image.height;
  const scale = Math.min(1, maxSize / Math.max(1, iw, ih));
  const w = Math.max(2, Math.round(iw * scale));
  const h = Math.max(2, Math.round(ih * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, w, h);
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const total = w * h;
  // state: 0 = unknown, 1 = queued for current/next frontier, 2 = known
  const state = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    if (d[i * 4 + 3]! >= 128) state[i] = 2;
  }

  // Seed initial frontier with unknown pixels touching any known pixel (ping-pong Int32Arrays).
  let frontier = new Int32Array(total);
  let nextFrontier = new Int32Array(total);
  let fLen = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    const hasUp = y > 0, hasDn = y + 1 < h;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (state[i] !== 2) continue;
      if (x > 0 && state[i - 1] === 0) { state[i - 1] = 1; frontier[fLen++] = i - 1; }
      if (x + 1 < w && state[i + 1] === 0) { state[i + 1] = 1; frontier[fLen++] = i + 1; }
      if (hasUp) {
        const up = i - w;
        if (state[up] === 0) { state[up] = 1; frontier[fLen++] = up; }
        if (x > 0 && state[up - 1] === 0) { state[up - 1] = 1; frontier[fLen++] = up - 1; }
        if (x + 1 < w && state[up + 1] === 0) { state[up + 1] = 1; frontier[fLen++] = up + 1; }
      }
      if (hasDn) {
        const dn = i + w;
        if (state[dn] === 0) { state[dn] = 1; frontier[fLen++] = dn; }
        if (x > 0 && state[dn - 1] === 0) { state[dn - 1] = 1; frontier[fLen++] = dn - 1; }
        if (x + 1 < w && state[dn + 1] === 0) { state[dn + 1] = 1; frontier[fLen++] = dn + 1; }
      }
    }
  }

  for (let pass = 0; pass < bleedPasses && fLen > 0; pass++) {
    const collectNext = pass + 1 < bleedPasses;
    let nfLen = 0;
    // Fuse colour averaging (from state===2) and next-frontier discovery (state===0 -> 1) in one 8-neighbor scan.
    for (let idx = 0; idx < fLen; idx++) {
      const i = frontier[idx]!;
      const y = (i / w) | 0;
      const x = i - y * w;
      let r = 0, g = 0, b = 0, c = 0;
      if (x > 0 && x + 1 < w && y > 0 && y + 1 < h) {
        // Fast unrolled interior path
        const n0 = i - w - 1, n1 = i - w, n2 = i - w + 1;
        const n3 = i - 1,                 n4 = i + 1;
        const n5 = i + w - 1, n6 = i + w, n7 = i + w + 1;
        let s: number;
        s = state[n0]!; if (s === 2) { const p = n0 * 4; r += d[p]!; g += d[p + 1]!; b += d[p + 2]!; c++; } else if (collectNext && s === 0) { state[n0] = 1; nextFrontier[nfLen++] = n0; }
        s = state[n1]!; if (s === 2) { const p = n1 * 4; r += d[p]!; g += d[p + 1]!; b += d[p + 2]!; c++; } else if (collectNext && s === 0) { state[n1] = 1; nextFrontier[nfLen++] = n1; }
        s = state[n2]!; if (s === 2) { const p = n2 * 4; r += d[p]!; g += d[p + 1]!; b += d[p + 2]!; c++; } else if (collectNext && s === 0) { state[n2] = 1; nextFrontier[nfLen++] = n2; }
        s = state[n3]!; if (s === 2) { const p = n3 * 4; r += d[p]!; g += d[p + 1]!; b += d[p + 2]!; c++; } else if (collectNext && s === 0) { state[n3] = 1; nextFrontier[nfLen++] = n3; }
        s = state[n4]!; if (s === 2) { const p = n4 * 4; r += d[p]!; g += d[p + 1]!; b += d[p + 2]!; c++; } else if (collectNext && s === 0) { state[n4] = 1; nextFrontier[nfLen++] = n4; }
        s = state[n5]!; if (s === 2) { const p = n5 * 4; r += d[p]!; g += d[p + 1]!; b += d[p + 2]!; c++; } else if (collectNext && s === 0) { state[n5] = 1; nextFrontier[nfLen++] = n5; }
        s = state[n6]!; if (s === 2) { const p = n6 * 4; r += d[p]!; g += d[p + 1]!; b += d[p + 2]!; c++; } else if (collectNext && s === 0) { state[n6] = 1; nextFrontier[nfLen++] = n6; }
        s = state[n7]!; if (s === 2) { const p = n7 * 4; r += d[p]!; g += d[p + 1]!; b += d[p + 2]!; c++; } else if (collectNext && s === 0) { state[n7] = 1; nextFrontier[nfLen++] = n7; }
      } else {
        const y0 = y > 0 ? y - 1 : 0, y1 = y + 1 < h ? y + 1 : h - 1;
        const x0 = x > 0 ? x - 1 : 0, x1 = x + 1 < w ? x + 1 : w - 1;
        for (let yy = y0; yy <= y1; yy++) {
          const nRow = yy * w;
          for (let xx = x0; xx <= x1; xx++) {
            const j = nRow + xx;
            const s = state[j]!;
            if (s === 2) {
              const p = j * 4;
              r += d[p]!; g += d[p + 1]!; b += d[p + 2]!; c++;
            } else if (collectNext && s === 0) {
              state[j] = 1;
              nextFrontier[nfLen++] = j;
            }
          }
        }
      }
      if (c > 0) {
        const p = i * 4;
        d[p] = (r / c) | 0;
        d[p + 1] = (g / c) | 0;
        d[p + 2] = (b / c) | 0;
      }
    }
    // Commit this ring to state === 2.
    for (let idx = 0; idx < fLen; idx++) state[frontier[idx]!] = 2;
    const tmp = frontier;
    frontier = nextFrontier;
    nextFrontier = tmp;
    fLen = nfLen;
  }

  // Ink pop + opaque alpha fill fused into one pass in 0..255 space (skip black unbled pixels).
  const L_THRESH = 0.62 * 255; // 158.1
  const INV_L_THRESH = 1 / L_THRESH;
  const CHROMA_SCALE = 3.2 / 255;
  for (let p = 0, end = total * 4; p < end; p += 4) {
    d[p + 3] = 255;
    const r = d[p]!, g = d[p + 1]!, b = d[p + 2]!;
    if ((r | g | b) === 0) continue;
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    if (l >= L_THRESH) continue;
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const grey = 1 - (mx - mn) * CHROMA_SCALE;
    if (grey <= 0) continue;
    const k = 1 - grey * 0.5 * (1 - l * INV_L_THRESH);
    d[p] = r * k;
    d[p + 1] = g * k;
    d[p + 2] = b * k;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = opts?.anisotropy ?? (defaultMax <= 384 ? 1 : 2);
  return tex;
}
