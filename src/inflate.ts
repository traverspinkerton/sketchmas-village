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
  const grid = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) grid[i] = inside[i] ? INF : 0;
  const n = Math.max(W, H);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = grid[y * W + x]!;
    edt1d(f, H, d, v, z);
    for (let y = 0; y < H; y++) grid[y * W + x] = d[y]!;
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) f[x] = grid[y * W + x]!;
    edt1d(f, W, d, v, z);
    for (let x = 0; x < W; x++) grid[y * W + x] = d[x]!;
  }
  const out = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) out[i] = Math.sqrt(grid[i]!);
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
        inside[(cy + dy) * W + (cx + dx)] = 1;
      }
    }
  }

  const dist = distanceTransform(inside, W, H);
  const boundary = new Uint8Array(W * H);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (inside[i] && (!inside[i - 1] || !inside[i + 1] || !inside[i - W] || !inside[i + W])) {
        boundary[i] = 1;
      }
    }
  }

  let dmax = 1;
  for (let i = 0; i < W * H; i++) if (inside[i]) dmax = Math.max(dmax, dist[i]! - 1);

  // Pillowy, chubby plush profile: blends a spherical dome sqrt(2t - t^2)
  // (vertical tangent at the rim so edges feel rounded, not flat-sided) with
  // a gentle power curve so thick areas bulge softly like a stuffed toy.
  const maxDim = Math.max(gw, gh);
  const targetPeak = clamp(puff * dmax, maxDim * 0.085, maxDim * 0.21);
  let height = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    if (!inside[i] || boundary[i]) continue;
    const t = clamp((dist[i]! - 1) / Math.max(1, dmax), 0, 1);
    const dome = Math.sqrt(Math.max(0, 2 * t - t * t));
    const soft = Math.pow(t, 0.55);
    const profile = dome * 0.65 + soft * 0.35;
    height[i] = targetPeak * profile + 0.3;
  }

  // Relax interior heights for a silky-smooth plush cushion surface (outline pinned at 0).
  // Ping-pong two buffers instead of allocating a new Float32Array each iteration.
  let heightBufB = new Float32Array(height);
  for (let it = 0; it < 10; it++) {
    heightBufB.set(height);
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!inside[i] || boundary[i]) continue;
        const avg =
          (height[i - 1]! + height[i + 1]! + height[i - W]! + height[i + W]!) * 0.2 +
          (height[i - W - 1]! + height[i - W + 1]! + height[i + W - 1]! + height[i + W + 1]!) * 0.05;
        heightBufB[i] = height[i]! * 0.35 + avg * 0.65;
      }
    }
    const tmp = height;
    height = heightBufB;
    heightBufB = tmp;
  }

  // Pixel-centre positions, then Taubin-style smoothing of the staircase outline
  // (smooths jagged steps without shrinking the silhouette).
  const px = new Float32Array(W * H), py = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      px[y * W + x] = x;
      py[y * W + x] = y;
    }
  }
  const nxBuf = new Float32Array(W * H), nyBuf = new Float32Array(W * H);
  const smoothBoundary = (weight: number) => {
    nxBuf.set(px);
    nyBuf.set(py);
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!boundary[i]) continue;
        let sx = 0, sy = 0, c = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const j = i + dy * W + dx;
            if (boundary[j]) { sx += px[j]!; sy += py[j]!; c++; }
          }
        }
        if (c > 0) {
          nxBuf[i] = px[i]! + (sx / c - px[i]!) * weight;
          nyBuf[i] = py[i]! + (sy / c - py[i]!) * weight;
        }
      }
    }
    px.set(nxBuf);
    py.set(nyBuf);
  };
  for (let it = 0; it < 5; it++) {
    smoothBoundary(0.5);
    smoothBoundary(-0.32);
  }
  // Lightly relax the ring of interior vertices adjacent to the boundary so edge quads stay clean.
  {
    nxBuf.set(px);
    nyBuf.set(py);
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!inside[i] || boundary[i]) continue;
        if (boundary[i - 1] || boundary[i + 1] || boundary[i - W] || boundary[i + W]) {
          nxBuf[i] = (px[i]! * 2 + px[i - 1]! + px[i + 1]! + px[i - W]! + px[i + W]!) / 6;
          nyBuf[i] = (py[i]! * 2 + py[i - 1]! + py[i + 1]! + py[i - W]! + py[i + W]!) / 6;
        }
      }
    }
    px.set(nxBuf);
    py.set(nyBuf);
  }

  const index = new Int32Array(W * H).fill(-1);
  const isBoundaryVertex: boolean[] = [];
  const positions: number[] = [];
  const uvs: number[] = [];
  let count = 0;
  for (let i = 0; i < W * H; i++) {
    if (!inside[i]) continue;
    index[i] = count++;
    isBoundaryVertex.push(boundary[i] === 1);
    const u = clamp((px[i]! - PAD + 0.5) / gw, 0, 1);
    const v = clamp((py[i]! - PAD + 0.5) / gh, 0, 1);
    positions.push((px[i]! - PAD + 0.5), gh - (py[i]! - PAD + 0.5), height[i]!);
    uvs.push(u, 1 - v);
  }
  // Back side duplicates every vertex with mirrored depth.
  const frontCount = count;
  for (let k = 0; k < frontCount; k++) {
    positions.push(positions[k * 3]!, positions[k * 3 + 1]!, -positions[k * 3 + 2]!);
    uvs.push(uvs[k * 2]!, uvs[k * 2 + 1]!);
  }

  const indices: number[] = [];
  const tri = (a: number, b: number, c: number) => {
    indices.push(a, b, c);
    indices.push(c + frontCount, b + frontCount, a + frontCount);
  };
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const a = index[y * W + x]!, b = index[y * W + x + 1]!;
      const c = index[(y + 1) * W + x]!, d = index[(y + 1) * W + x + 1]!;
      const n = +(a >= 0) + +(b >= 0) + +(c >= 0) + +(d >= 0);
      if (n === 4) { tri(a, c, b); tri(b, c, d); }
      else if (n === 3) {
        if (a < 0) tri(b, c, d);
        else if (b < 0) tri(a, c, d);
        else if (c < 0) tri(a, d, b);
        else tri(a, c, b);
      }
    }
  }

  // Normalize: height 1, feet at y=0, centred on x.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxZ = 0;
  for (let k = 0; k < positions.length; k += 3) {
    minX = Math.min(minX, positions[k]!); maxX = Math.max(maxX, positions[k]!);
    minY = Math.min(minY, positions[k + 1]!); maxY = Math.max(maxY, positions[k + 1]!);
    maxZ = Math.max(maxZ, Math.abs(positions[k + 2]!));
  }
  const scale = 1 / Math.max(1e-6, maxY - minY);
  const cx = (minX + maxX) / 2;
  for (let k = 0; k < positions.length; k += 3) {
    positions[k] = (positions[k]! - cx) * scale;
    positions[k + 1] = (positions[k + 1]! - minY) * scale;
    positions[k + 2] = positions[k + 2]! * scale;
  }
  const normMaxZ = maxZ * scale;
  const aspect = (maxX - minX) * scale;

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  // Weld seam normals between front & back boundary vertices so the rim wraps
  // smoothly like a plush pillow AND inverted-hull ink outlines expand cleanly
  // with zero seam crack.
  const normAttr = geometry.attributes.normal as THREE.BufferAttribute;
  for (let k = 0; k < frontCount; k++) {
    if (!isBoundaryVertex[k]) continue;
    const kb = k + frontCount;
    let nx = normAttr.getX(k) + normAttr.getX(kb);
    let ny = normAttr.getY(k) + normAttr.getY(kb);
    const len = Math.hypot(nx, ny);
    if (len > 1e-4) {
      nx /= len;
      ny /= len;
      normAttr.setXYZ(k, nx, ny, 0);
      normAttr.setXYZ(kb, nx, ny, 0);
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

  // --- Side-facing head search (facing "left" = -1, facing "right" = +1) ---
  const findSideEye = (dir: -1 | 1): Point3 & { radius: number } => {
    let bestScore = -1;
    let bx = dir * aspect * 0.2, by = 0.68, bSpan = aspect * 0.5;
    for (let y = 1; y < H - 1; y++) {
      const ny = gridToNormY(y);
      if (ny < 0.42 || ny > 0.89) continue;
      const yPref = Math.exp(-Math.pow((ny - 0.69) / 0.21, 2));
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!inside[i]) continue;
        const thickness = dist[i]! / Math.max(1, dmax);
        if (thickness < 0.22) continue;
        const nx = gridToNormX(x);
        const sideNorm = clamp(((nx / Math.max(0.1, aspect * 0.5)) * dir + 1) * 0.5, 0, 1);
        // Prefer head area near the facing edge without crowding right onto the tip of the nose.
        const sidePref = 0.2 + 0.8 * Math.pow(sideNorm, 1.35);
        const score = (0.3 + 0.7 * thickness) * yPref * sidePref;
        if (score > bestScore) {
          bestScore = score;
          bx = nx;
          by = ny;
          bSpan = rowSpanW[i]!;
        }
      }
    }
    // Nudge slightly forward toward the facing edge while staying comfortably inflated.
    const nudge = dir * clamp(bSpan * 0.08, 0.015, 0.055);
    const nudgedZ = sampleSurfaceZ(bx + nudge, by);
    if (nudgedZ > normMaxZ * 0.35) bx += nudge;
    const bz = Math.max(normMaxZ * 0.32, sampleSurfaceZ(bx, by));
    const r = clamp(Math.min(bSpan, 0.55) * 0.145, 0.045, 0.074);
    return { x: bx, y: by, z: bz, radius: r };
  };

  // --- Bottom span (feet & wheels) and Mid-body span (wings) ---
  let botMinX = Infinity, botMaxX = -Infinity, botZ = 0;
  let midMinX = Infinity, midMaxX = -Infinity, midZ = 0;
  for (let y = 1; y < H - 1; y++) {
    const ny = gridToNormY(y);
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (!inside[i]) continue;
      const nx = gridToNormX(x);
      const nz = height[i]! * scale;
      if (ny >= 0.02 && ny <= 0.20) {
        if (nx < botMinX) botMinX = nx;
        if (nx > botMaxX) botMaxX = nx;
        if (nz > botZ) botZ = nz;
      }
      if (ny >= 0.44 && ny <= 0.64) {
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
      left: findSideEye(-1),
      right: findSideEye(1),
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

  // Seed initial frontier with unknown pixels touching any known pixel.
  let frontier: number[] = [];
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (state[i] !== 2) continue;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        const nRow = yy * w;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = nRow + xx;
          if (state[j] === 0) {
            state[j] = 1;
            frontier.push(j);
          }
        }
      }
    }
  }

  for (let pass = 0; pass < bleedPasses && frontier.length > 0; pass++) {
    const filled = frontier;
    const nextFrontier: number[] = [];
    // Compute colours for this ring strictly from already-known (state === 2) pixels.
    for (let idx = 0; idx < filled.length; idx++) {
      const i = filled[idx]!;
      const x = i % w;
      const y = (i - x) / w;
      let r = 0, g = 0, b = 0, c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        const nRow = yy * w;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = nRow + xx;
          if (state[j] !== 2) continue;
          const p = j * 4;
          r += d[p]!; g += d[p + 1]!; b += d[p + 2]!; c++;
        }
      }
      if (c > 0) {
        const p = i * 4;
        d[p] = (r / c) | 0;
        d[p + 1] = (g / c) | 0;
        d[p + 2] = (b / c) | 0;
      }
    }
    // Commit this ring to state === 2 and collect the next ring.
    for (let idx = 0; idx < filled.length; idx++) {
      const i = filled[idx]!;
      state[i] = 2;
      if (pass + 1 >= bleedPasses) continue;
      const x = i % w;
      const y = (i - x) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        const nRow = yy * w;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = nRow + xx;
          if (state[j] === 0) {
            state[j] = 1;
            nextFrontier.push(j);
          }
        }
      }
    }
    frontier = nextFrontier;
  }

  // Ink pop: grey pencil/pen strokes become confident dark lines, while
  // coloured crayon areas (high chroma) are left alone.
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const r = d[p]! / 255, g = d[p + 1]! / 255, b = d[p + 2]! / 255;
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    if (l >= 0.62) continue;
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    const grey = Math.max(0, 1 - chroma * 3.2);
    const k = 1 - grey * 0.5 * (1 - l / 0.62);
    d[p] = r * k * 255;
    d[p + 1] = g * k * 255;
    d[p + 2] = b * k * 255;
  }
  for (let i = 0; i < total; i++) d[i * 4 + 3] = 255;
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = opts?.anisotropy ?? (defaultMax <= 384 ? 1 : 2);
  return tex;
}
