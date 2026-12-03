import * as THREE from "three";

/**
 * "Balloon" inflation: turns a flat cutout's silhouette into a puffy,
 * plush-toy-like mesh. Height at each pixel grows with its distance from the
 * outline, so fat bodies get round and thin arms stay slim. Front and back
 * surfaces meet exactly at the outline, so the result is a closed shape with
 * the drawing printed on both sides.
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

export interface Inflated {
  geometry: THREE.BufferGeometry;
  /** Width / height of the resulting shape (height is normalized to 1). */
  aspect: number;
}

export function inflate(image: CanvasImageSource & { width: number; height: number }, resolution = 84, puff = 0.4): Inflated {
  const iw = image.width, ih = image.height;
  const s = resolution / Math.max(iw, ih);
  const gw = Math.max(4, Math.round(iw * s)), gh = Math.max(4, Math.round(ih * s));
  const canvas = document.createElement("canvas");
  canvas.width = gw;
  canvas.height = gh;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0, gw, gh);
  const data = ctx.getImageData(0, 0, gw, gh).data;

  // Pad by one pixel so the outline always has outside neighbours.
  const W = gw + 2, H = gh + 2;
  const inside = new Uint8Array(W * H);
  for (let y = 0; y < gh; y++)
    for (let x = 0; x < gw; x++) if (data[(y * gw + x) * 4 + 3]! > 127) inside[(y + 1) * W + x + 1] = 1;

  const dist = distanceTransform(inside, W, H);
  const boundary = new Uint8Array(W * H);
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (inside[i] && (!inside[i - 1] || !inside[i + 1] || !inside[i - W] || !inside[i + W])) boundary[i] = 1;
    }

  let dmax = 1;
  for (let i = 0; i < W * H; i++) if (inside[i]) dmax = Math.max(dmax, dist[i]! - 1);
  let height = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    if (!inside[i] || boundary[i]) continue;
    const d = Math.max(0, dist[i]! - 1);
    height[i] = puff * dmax * Math.pow(d / dmax, 0.6) + 0.35;
  }
  // Relax heights for a rounder, smoother surface (outline stays pinned at 0).
  for (let it = 0; it < 4; it++) {
    const next = new Float32Array(height);
    for (let y = 1; y < H - 1; y++)
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!inside[i] || boundary[i]) continue;
        const avg = (height[i - 1]! + height[i + 1]! + height[i - W]! + height[i + W]!) / 4;
        next[i] = height[i]! * 0.5 + avg * 0.5;
      }
    height = next;
  }

  // Pixel-centre positions, then smooth the staircase outline.
  const px = new Float32Array(W * H), py = new Float32Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      px[y * W + x] = x;
      py[y * W + x] = y;
    }
  for (let it = 0; it < 3; it++) {
    const nx = new Float32Array(px), ny = new Float32Array(py);
    for (let y = 1; y < H - 1; y++)
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        if (!boundary[i]) continue;
        let sx = 0, sy = 0, c = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const j = i + dy * W + dx;
            if (boundary[j]) { sx += px[j]!; sy += py[j]!; c++; }
          }
        nx[i] = px[i]! * 0.5 + (sx / c) * 0.5;
        ny[i] = py[i]! * 0.5 + (sy / c) * 0.5;
      }
    px.set(nx);
    py.set(ny);
  }

  const index = new Int32Array(W * H).fill(-1);
  const positions: number[] = [];
  const uvs: number[] = [];
  let count = 0;
  for (let i = 0; i < W * H; i++) {
    if (!inside[i]) continue;
    index[i] = count++;
    const u = (px[i]! - 1 + 0.5) / gw;
    const v = (py[i]! - 1 + 0.5) / gh;
    positions.push(u * gw, (1 - v) * gh, height[i]!);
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
  for (let y = 0; y < H - 1; y++)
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

  // Normalize: height 1, feet at y=0, centred on x.
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let k = 0; k < positions.length; k += 3) {
    minX = Math.min(minX, positions[k]!); maxX = Math.max(maxX, positions[k]!);
    minY = Math.min(minY, positions[k + 1]!); maxY = Math.max(maxY, positions[k + 1]!);
  }
  const scale = 1 / Math.max(1e-6, maxY - minY);
  const cx = (minX + maxX) / 2;
  for (let k = 0; k < positions.length; k += 3) {
    positions[k] = (positions[k]! - cx) * scale;
    positions[k + 1] = (positions[k + 1]! - minY) * scale;
    positions[k + 2] = positions[k + 2]! * scale;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return { geometry, aspect: (maxX - minX) / Math.max(1e-6, maxY - minY) };
}

/**
 * Texture from a transparent cutout. Colours are bled outward past the edge
 * so the rim of the mesh never samples black, transparent pixels.
 */
export function cutoutTexture(image: CanvasImageSource & { width: number; height: number }): THREE.CanvasTexture {
  const w = image.width, h = image.height;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0);
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  let known = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) known[i] = d[i * 4 + 3]! >= 128 ? 1 : 0;
  for (let pass = 0; pass < 10; pass++) {
    const next = new Uint8Array(known);
    let changed = false;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (known[i]) continue;
        let r = 0, g = 0, b = 0, c = 0;
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
            const j = yy * w + xx;
            if (!known[j]) continue;
            r += d[j * 4]!; g += d[j * 4 + 1]!; b += d[j * 4 + 2]!; c++;
          }
        if (c) {
          d[i * 4] = r / c; d[i * 4 + 1] = g / c; d[i * 4 + 2] = b / c;
          next[i] = 1;
          changed = true;
        }
      }
    known = next;
    if (!changed) break;
  }
  for (let i = 0; i < w * h; i++) d[i * 4 + 3] = 255;
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
