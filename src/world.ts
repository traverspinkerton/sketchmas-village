import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Theme } from "./theme.ts";

/** The little village everything lives in. All geometry is procedural. */

export const RING_RADIUS = 17;
export const WORLD_RADIUS = 46;
export const POND = { x: -26, z: 9, r: 5.5 };

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function groundHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const hills = Math.sin(x * 0.15) * Math.cos(z * 0.13) * 0.55 + Math.sin((x + z) * 0.07) * 0.45;
  const pond = smoothstep(POND.r + 1, POND.r + 5, Math.hypot(x - POND.x, z - POND.z));
  const rim = smoothstep(44, 70, r) * (r - 44) * 0.55;
  return hills * smoothstep(20, 30, r) * pond + rim;
}

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Small geometry helpers (reusable scratch objects to avoid build-time churn)

const _m4 = new THREE.Matrix4();
const _v3 = new THREE.Vector3();
const _s3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _yAxis = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();

function paint(geo: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  let g = geo;
  if (geo.index) {
    g = geo.toNonIndexed();
    geo.dispose();
  }
  _col.set(color);
  const n = g.attributes.position!.count;
  const arr = new Float32Array(n * 3);
  const r = _col.r, gr = _col.g, b = _col.b;
  for (let i = 0; i < n; i++) {
    const k = i * 3;
    arr[k] = r;
    arr[k + 1] = gr;
    arr[k + 2] = b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  g.deleteAttribute("uv");
  return g;
}

function at(geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, rx = 0, rz = 0, s = 1) {
  _v3.set(x, y, z);
  _e.set(rx, ry, rz);
  _q.setFromEuler(_e);
  _s3.set(s, s, s);
  _m4.compose(_v3, _q, _s3);
  geo.applyMatrix4(_m4);
  return geo;
}

function merged(parts: THREE.BufferGeometry[]) {
  const out = mergeGeometries(parts, false)!;
  for (let i = 0; i < parts.length; i++) parts[i]!.dispose();
  return out;
}

function freezeStatic(obj: THREE.Object3D) {
  obj.matrixAutoUpdate = false;
  obj.updateMatrix();
}

export const toonMat = (opts: THREE.MeshLambertMaterialParameters = {}) =>
  new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, ...opts });

let glowTex: THREE.Texture | null = null;
export function glowTexture(): THREE.Texture {
  if (glowTex) return glowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,255,255,0.6)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

function glowSprite(color: THREE.ColorRepresentation, size: number, opacity = 0.8) {
  const s = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture(),
      color,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  s.scale.setScalar(size);
  return s;
}

/** Batches multiple world-space additive billboard glows into a single draw call with no point-size clamp. */
function batchedGlowBillboards(positions: Array<[number, number, number]>, color: THREE.ColorRepresentation, size: number, opacity: number) {
  const n = positions.length;
  const pos = new Float32Array(n * 4 * 3);
  const off = new Float32Array(n * 4 * 2);
  const uvs = new Float32Array(n * 4 * 2);
  const idx = new Uint16Array(n * 6);
  const hs = size * 0.5;
  const corners: ReadonlyArray<[number, number, number, number]> = [
    [-hs, -hs, 0, 0],
    [hs, -hs, 1, 0],
    [hs, hs, 1, 1],
    [-hs, hs, 0, 1],
  ];
  for (let i = 0; i < n; i++) {
    const [x, y, z] = positions[i]!;
    const vBase = i * 4;
    for (let c = 0; c < 4; c++) {
      const [ox, oy, u, v] = corners[c]!;
      const p3 = (vBase + c) * 3;
      const p2 = (vBase + c) * 2;
      pos[p3] = x;
      pos[p3 + 1] = y;
      pos[p3 + 2] = z;
      off[p2] = ox;
      off[p2 + 1] = oy;
      uvs[p2] = u;
      uvs[p2 + 1] = v;
    }
    const i6 = i * 6;
    idx[i6] = vBase;
    idx[i6 + 1] = vBase + 1;
    idx[i6 + 2] = vBase + 2;
    idx[i6 + 3] = vBase;
    idx[i6 + 4] = vBase + 2;
    idx[i6 + 5] = vBase + 3;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aOffset", new THREE.BufferAttribute(off, 2));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uMap: { value: glowTexture() },
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
    },
    vertexShader: `
      attribute vec2 aOffset;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        mvPosition.xy += aOffset;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        vec4 tex = texture2D(uMap, vUv);
        gl_FragColor = vec4(uColor * tex.rgb, tex.a * uOpacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  freezeStatic(mesh);
  return mesh;
}

function stripeTexture(a: string, b: string) {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = a;
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = b;
  for (let i = -64; i < 128; i += 32) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 16, 0);
    ctx.lineTo(i + 16 + 64, 64);
    ctx.lineTo(i + 64, 64);
    ctx.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------------------------------------------------------------------------
// Props (split into trunk/caps + tintable foliage so all foliage colors share one InstancedMesh)

function pineParts(theme: Theme): { fixed: THREE.BufferGeometry; foliage: THREE.BufferGeometry } {
  const fixed: THREE.BufferGeometry[] = [paint(at(new THREE.CylinderGeometry(0.18, 0.25, 1, 6), 0, 0.5, 0), "#7a4b2a")];
  const foliage: THREE.BufferGeometry[] = [];
  const tiers = [
    [1.5, 1.6, 1.5],
    [1.15, 1.4, 2.4],
    [0.8, 1.2, 3.2],
  ] as const;
  for (const [r, h, y] of tiers) {
    foliage.push(paint(at(new THREE.ConeGeometry(r, h, 7), 0, y, 0), "#ffffff"));
    if (theme.snowCaps) fixed.push(paint(at(new THREE.ConeGeometry(r * 0.55, h * 0.45, 7), 0, y + h * 0.3, 0), "#ffffff"));
  }
  return { fixed: merged(fixed), foliage: merged(foliage) };
}

function roundTreeParts(lowDetail = false): { fixed: THREE.BufferGeometry; foliage: THREE.BufferGeometry } {
  const fixed = paint(at(new THREE.CylinderGeometry(0.2, 0.3, 1.8, 6), 0, 0.9, 0), "#8a5a35");
  const blobs = [
    [0, 2.4, 0, 1.25],
    [0.7, 2.0, 0.3, 0.85],
    [-0.65, 2.1, -0.2, 0.9],
    [0.1, 3.1, -0.1, 0.8],
  ] as const;
  const foliage: THREE.BufferGeometry[] = [];
  for (const [x, y, z, r] of blobs) {
    const g = lowDetail ? new THREE.DodecahedronGeometry(r, 0) : new THREE.IcosahedronGeometry(r, 1);
    foliage.push(paint(at(g, x, y, z), "#ffffff"));
  }
  return { fixed, foliage: merged(foliage) };
}

function houseParts(theme: Theme, wall: string, roof: string, isXmas: boolean) {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paint(at(new THREE.BoxGeometry(4, 3, 3.6), 0, 1.5, 0), wall));
  parts.push(paint(at(new THREE.ConeGeometry(3.4, 2.2, 4), 0, 4.1, 0, Math.PI / 4), roof));
  if (theme.snowCaps) parts.push(paint(at(new THREE.ConeGeometry(2.6, 1.1, 4), 0, 4.75, 0, Math.PI / 4), "#ffffff"));
  parts.push(paint(at(new THREE.BoxGeometry(0.6, 1.6, 0.6), 1.1, 4.4, -0.6), "#b5654a"));
  if (theme.snowCaps) parts.push(paint(at(new THREE.BoxGeometry(0.72, 0.18, 0.72), 1.1, 5.25, -0.6), "#ffffff"));
  parts.push(paint(at(new THREE.BoxGeometry(1, 1.7, 0.12), 0, 0.85, 1.81), "#6b3f2a"));
  parts.push(paint(at(new THREE.BoxGeometry(0.12, 0.12, 0.08), 0.32, 0.85, 1.88), "#f4c430"));
  if (isXmas) {
    parts.push(paint(at(new THREE.TorusGeometry(0.28, 0.09, 6, 12), 0, 1.4, 1.9), "#2e7d4f"));
    parts.push(paint(at(new THREE.SphereGeometry(0.1, 6, 5), 0, 1.15, 1.95), "#e63946"));
  }
  return merged(parts);
}

function windowGeometry() {
  return merged([
    at(new THREE.PlaneGeometry(0.8, 0.8), -1.35, 1.7, 1.81),
    at(new THREE.PlaneGeometry(0.8, 0.8), 1.35, 1.7, 1.81),
    at(new THREE.PlaneGeometry(0.8, 0.8), 2.01, 1.7, 0, Math.PI / 2),
    at(new THREE.PlaneGeometry(0.8, 0.8), -2.01, 1.7, 0, -Math.PI / 2),
  ]);
}

function snowmanGeometry() {
  return merged([
    paint(at(new THREE.IcosahedronGeometry(0.75, 2), 0, 0.65, 0), "#ffffff"),
    paint(at(new THREE.IcosahedronGeometry(0.55, 2), 0, 1.65, 0), "#ffffff"),
    paint(at(new THREE.IcosahedronGeometry(0.4, 2), 0, 2.4, 0), "#ffffff"),
    paint(at(new THREE.ConeGeometry(0.08, 0.45, 6), 0, 2.4, 0.55, 0, Math.PI / 2), "#ff8c1a"),
    paint(at(new THREE.SphereGeometry(0.05, 6, 5), -0.14, 2.52, 0.34), "#222222"),
    paint(at(new THREE.SphereGeometry(0.05, 6, 5), 0.14, 2.52, 0.34), "#222222"),
    paint(at(new THREE.TorusGeometry(0.42, 0.1, 6, 12), 0, 2.08, 0, 0, Math.PI / 2), "#e63946"),
    paint(at(new THREE.CylinderGeometry(0.3, 0.3, 0.45, 10), 0, 2.95, 0), "#222222"),
    paint(at(new THREE.CylinderGeometry(0.48, 0.48, 0.05, 10), 0, 2.74, 0), "#222222"),
    paint(at(new THREE.CylinderGeometry(0.31, 0.31, 0.1, 10), 0, 2.8, 0), "#e63946"),
    paint(at(new THREE.SphereGeometry(0.06, 6, 5), 0, 1.75, 0.53), "#222222"),
    paint(at(new THREE.SphereGeometry(0.06, 6, 5), 0, 1.5, 0.54), "#222222"),
  ]);
}

function presentGeometry(color: string, ribbon: string, w: number, h: number, d: number) {
  return merged([
    paint(at(new THREE.BoxGeometry(w, h, d), 0, h / 2, 0), color),
    paint(at(new THREE.BoxGeometry(w + 0.02, h + 0.02, 0.12), 0, h / 2, 0), ribbon),
    paint(at(new THREE.BoxGeometry(0.12, h + 0.02, d + 0.02), 0, h / 2, 0), ribbon),
    paint(at(new THREE.TorusGeometry(0.13, 0.045, 5, 8), -0.1, h + 0.08, 0, 0, 0, 0.5), ribbon),
    paint(at(new THREE.TorusGeometry(0.13, 0.045, 5, 8), 0.1, h + 0.08, 0, 0, 0, -0.5), ribbon),
  ]);
}

function pumpkinGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const g = new THREE.SphereGeometry(0.42, 7, 6);
    g.scale(0.7, 0.85, 1);
    parts.push(paint(at(g, Math.cos(a) * 0.2, 0.36, Math.sin(a) * 0.2, -a), "#ff7b00"));
  }
  parts.push(paint(at(new THREE.CylinderGeometry(0.05, 0.07, 0.25, 6), 0, 0.78, 0, 0, 0.2), "#4a7c2a"));
  return merged(parts);
}

function flowerParts(): { fixed: THREE.BufferGeometry; petals: THREE.BufferGeometry } {
  const fixedParts: THREE.BufferGeometry[] = [
    paint(at(new THREE.CylinderGeometry(0.03, 0.03, 0.6, 4), 0, 0.3, 0), "#4a9c3a"),
    paint(at(new THREE.OctahedronGeometry(0.08, 0), 0, 0.65, 0), "#ffd166"),
  ];
  const petalParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const g = new THREE.OctahedronGeometry(0.12, 0);
    g.scale(1, 0.4, 1);
    petalParts.push(paint(at(g, Math.cos(a) * 0.13, 0.62, Math.sin(a) * 0.13), "#ffffff"));
  }
  return { fixed: merged(fixedParts), petals: merged(petalParts) };
}

function candyCaneGeometry() {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 8; i++) pts.push(new THREE.Vector3(0, (i / 8) * 2.2, 0));
  for (let i = 1; i <= 10; i++) {
    const a = (i / 10) * Math.PI;
    pts.push(new THREE.Vector3(0.4 - Math.cos(a) * 0.4, 2.2 + Math.sin(a) * 0.4, 0));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, 28, 0.14, 8, false);
}

// ---------------------------------------------------------------------------

export interface Collider {
  x: number;
  z: number;
  r: number;
}

export interface WorldHandle {
  colliders: Collider[];
  /** Solid things the camera shouldn't pass through. */
  occluders: THREE.Object3D[];
  update(t: number, dt: number, focus: THREE.Vector3): void;
  sun: THREE.DirectionalLight;
  setViewportHeight(pixelHeight: number): void;
  setParticleRatio(ratio: number): void;
  setShadowBounds(radius: number): void;
}

export function buildWorld(scene: THREE.Scene, theme: Theme): WorldHandle {
  const rand = rng(1225);
  const colliders: Collider[] = [];
  const occluders: THREE.Object3D[] = [];
  const animators: Array<(t: number, dt: number, focus: THREE.Vector3) => void> = [];
  const isXmas = theme.id === "christmas";
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;

  // Shared materials across static village geometry
  const flatToonMat = toonMat();
  const smoothToonMat = toonMat({ flatShading: false });

  // --- Sky dome ------------------------------------------------------------
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(220, 16, 10),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: new THREE.Color(theme.sky.top) },
        horizon: { value: new THREE.Color(theme.sky.horizon) },
        bottom: { value: new THREE.Color(theme.sky.bottom) },
      },
      vertexShader: `varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; varying vec3 vP;
        void main(){ float h = vP.y; vec3 c = h > 0.0 ? mix(horizon, top, pow(smoothstep(0.0, 0.7, h), 0.8)) : mix(horizon, bottom, smoothstep(0.0, -0.2, h));
        gl_FragColor = vec4(c, 1.0); }`,
    }),
  );
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  scene.add(sky);
  const fogNear = 45, fogFar = 150;
  scene.fog = new THREE.Fog(theme.fog, fogNear, fogFar);

  // --- Lights --------------------------------------------------------------
  const hemi = new THREE.HemisphereLight(theme.hemi.sky, theme.hemi.ground, theme.hemi.intensity);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(theme.sun.color, theme.sun.intensity);
  sun.position.set(18, 30, 14);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  const sc = sun.shadow.camera;
  sc.left = -26; sc.right = 26; sc.top = 26; sc.bottom = -26; sc.near = 2; sc.far = 82;
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);

  // --- Ground (center-weighted grid: crisp ring road, 64% fewer triangles) -
  const size = 240;
  const half = size * 0.5;
  const ground = new THREE.PlaneGeometry(size, size, 108, 108);
  ground.rotateX(-Math.PI / 2);
  const pos = ground.attributes.position!;
  const colors = new Float32Array(pos.count * 3);
  const cBase = new THREE.Color(theme.ground), cShade = new THREE.Color(theme.groundShade), cPath = new THREE.Color(theme.path);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i) / half;
    const uz = pos.getZ(i) / half;
    const x = Math.sign(ux) * (0.4 * Math.abs(ux) + 0.6 * ux * ux) * half;
    const z = Math.sign(uz) * (0.4 * Math.abs(uz) + 0.6 * uz * uz) * half;
    pos.setXYZ(i, x, groundHeight(x, z), z);
    const n = Math.sin(x * 0.31 + Math.cos(z * 0.23) * 2) * 0.5 + 0.5;
    tmp.copy(cBase).lerp(cShade, n * 0.55);
    const ring = Math.abs(Math.hypot(x, z) - RING_RADIUS);
    tmp.lerp(cPath, 1 - smoothstep(1.4, 2.0, ring));
    const k = i * 3;
    colors[k] = tmp.r;
    colors[k + 1] = tmp.g;
    colors[k + 2] = tmp.b;
  }
  ground.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  ground.computeVertexNormals();
  ground.computeBoundingSphere();
  const groundMesh = new THREE.Mesh(ground, new THREE.MeshLambertMaterial({ vertexColors: true }));
  groundMesh.receiveShadow = true;
  freezeStatic(groundMesh);
  scene.add(groundMesh);

  // --- Pond ----------------------------------------------------------------
  const pond = new THREE.Mesh(
    new THREE.CircleGeometry(POND.r, 28),
    new THREE.MeshStandardMaterial({
      color: theme.pondFrozen ? "#bfe3f5" : "#5cb8e6",
      roughness: theme.pondFrozen ? 0.08 : 0.15,
      metalness: 0.15,
      transparent: true,
      opacity: 0.92,
    }),
  );
  pond.rotation.x = -Math.PI / 2;
  pond.position.set(POND.x, groundHeight(POND.x, POND.z) + 0.04, POND.z);
  pond.receiveShadow = true;
  freezeStatic(pond);
  scene.add(pond);
  const pondRim = new THREE.Mesh(
    new THREE.TorusGeometry(POND.r + 0.1, 0.35, 5, 28),
    new THREE.MeshLambertMaterial({ color: theme.pondFrozen ? "#ffffff" : "#a8a29e" }),
  );
  pondRim.rotation.x = -Math.PI / 2;
  pondRim.position.copy(pond.position);
  pondRim.scale.z = 0.4;
  freezeStatic(pondRim);
  scene.add(pondRim);

  // --- Centrepiece tree ----------------------------------------------------
  const center = new THREE.Group();
  scene.add(center);
  colliders.push({ x: 0, z: 0, r: 3.6 });
  const fairyLights: { pos: number[]; col: number[]; phase: number[] } = { pos: [], col: [], phase: [] };
  if (theme.pines) {
    const parts: THREE.BufferGeometry[] = [paint(at(new THREE.CylinderGeometry(0.5, 0.7, 2, 8), 0, 1, 0), "#6d4326")];
    const tiers = 5;
    for (let i = 0; i < tiers; i++) {
      const r = 4.2 - i * 0.75, h = 3.2 - i * 0.3, y = 2.4 + i * 1.75;
      parts.push(paint(at(new THREE.ConeGeometry(r, h, 10), 0, y + h / 2 - 0.4, 0), theme.foliage[i % 2]!));
      if (theme.snowCaps) parts.push(paint(at(new THREE.ConeGeometry(r * 0.4, h * 0.3, 10), 0, y + h - 0.85, 0), "#ffffff"));
    }
    const tree = new THREE.Mesh(merged(parts), flatToonMat);
    tree.castShadow = tree.receiveShadow = true;
    freezeStatic(tree);
    center.add(tree);
    occluders.push(tree);
    // Spiral fairy lights + ornaments.
    for (let i = 0; i < 160; i++) {
      const t = i / 160;
      const y = 2.3 + t * 8.6;
      const r = 4.1 * (1 - t) + 0.35;
      const a = t * Math.PI * 2 * 6;
      fairyLights.pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
      _col.set(isXmas ? pick(theme.accents) : "#fff3b0");
      fairyLights.col.push(_col.r, _col.g, _col.b);
      fairyLights.phase.push(rand() * Math.PI * 2);
    }
    if (isXmas) {
      const ornaments: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 46; i++) {
        const t = rand();
        const y = 2.4 + t * 7.6;
        const r = (4.0 * (1 - t) + 0.4) * 0.92;
        const a = rand() * Math.PI * 2;
        ornaments.push(paint(at(new THREE.IcosahedronGeometry(0.2 + rand() * 0.1, 1), Math.cos(a) * r, y, Math.sin(a) * r), pick(theme.accents)));
      }
      const orn = new THREE.Mesh(merged(ornaments), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25, metalness: 0.4 }));
      freezeStatic(orn);
      center.add(orn);
      // Star
      const shape = new THREE.Shape();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
        const r = i % 2 ? 0.45 : 1.0;
        if (i === 0) shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      const starGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.3, bevelEnabled: true, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 1 });
      starGeo.center();
      const star = new THREE.Mesh(starGeo, new THREE.MeshStandardMaterial({ color: "#ffd54a", emissive: "#ffb300", emissiveIntensity: 0.9, roughness: 0.3, metalness: 0.3 }));
      star.position.y = 11.5;
      center.add(star);
      const starGlow = glowSprite("#ffe082", 6, 0.75);
      starGlow.position.y = 11.5;
      center.add(starGlow);
      animators.push((t) => {
        star.rotation.y = t * 0.8;
        starGlow.material.opacity = 0.6 + Math.sin(t * 2.2) * 0.15;
      });
      // Presents under the tree (merged into 1 draw call)
      const presentParts: THREE.BufferGeometry[] = [];
      const nonWhiteAccents = theme.accents.filter((c) => c !== "#ffffff");
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + rand() * 0.3;
        const r = 4.2 + rand() * 0.9;
        const w = 0.6 + rand() * 0.6, h = 0.45 + rand() * 0.6, d = 0.6 + rand() * 0.5;
        const g = presentGeometry(pick(nonWhiteAccents), pick(["#ffffff", "#f4c430", "#e63946"]), w, h, d);
        presentParts.push(at(g, Math.cos(a) * r, 0, Math.sin(a) * r, rand() * Math.PI));
      }
      const presentsMesh = new THREE.Mesh(merged(presentParts), flatToonMat);
      presentsMesh.castShadow = true;
      presentsMesh.receiveShadow = true;
      freezeStatic(presentsMesh);
      center.add(presentsMesh);
      colliders[0]!.r = 4.9;
    }
  } else {
    const parts: THREE.BufferGeometry[] = [paint(at(new THREE.CylinderGeometry(0.6, 1.0, 5, 8), 0, 2.5, 0), "#7a4b2a")];
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      parts.push(paint(at(new THREE.IcosahedronGeometry(1.8 + rand() * 0.7, 1), Math.cos(a) * 2.2, 6 + rand() * 1.5, Math.sin(a) * 2.2), pick(theme.foliage)));
    }
    parts.push(paint(at(new THREE.IcosahedronGeometry(2.6, 1), 0, 8.2, 0), pick(theme.foliage)));
    const tree = new THREE.Mesh(merged(parts), flatToonMat);
    tree.castShadow = tree.receiveShadow = true;
    freezeStatic(tree);
    center.add(tree);
    occluders.push(tree);
    for (let i = 0; i < 90; i++) {
      const a = rand() * Math.PI * 2, r = 2 + rand() * 2.6;
      fairyLights.pos.push(Math.cos(a) * r, 5 + rand() * 4.5, Math.sin(a) * r);
      _col.set(theme.id === "halloween" ? pick(["#ff7b00", "#8e5cd9"]) : "#fff3b0");
      fairyLights.col.push(_col.r, _col.g, _col.b);
      fairyLights.phase.push(rand() * Math.PI * 2);
    }
  }
  // GPU-twinkled fairy lights (zero CPU loop / buffer upload per frame)
  const lightsGeo = new THREE.BufferGeometry();
  lightsGeo.setAttribute("position", new THREE.Float32BufferAttribute(fairyLights.pos, 3));
  lightsGeo.setAttribute("color", new THREE.Float32BufferAttribute(fairyLights.col, 3));
  lightsGeo.setAttribute("aPhase", new THREE.Float32BufferAttribute(fairyLights.phase, 1));
  const uTimeUniform = { value: 0 };
  const uScaleUniform = { value: window.innerHeight * 0.5 };
  const lightsMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: uTimeUniform,
      uScale: uScaleUniform,
      uSize: { value: 0.55 },
      uMap: { value: glowTexture() },
    },
    vertexShader: `
      attribute vec3 color;
      attribute float aPhase;
      uniform float uTime;
      uniform float uScale;
      uniform float uSize;
      varying vec3 vColor;
      void main() {
        float k = 0.55 + 0.45 * sin(uTime * 2.4 + aPhase);
        vColor = color * k;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(uSize * (uScale / max(0.5, -mvPosition.z)), 1.0, 64.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      varying vec3 vColor;
      void main() {
        vec4 tex = texture2D(uMap, gl_PointCoord);
        if (tex.a < 0.01) discard;
        gl_FragColor = vec4(vColor * tex.rgb, tex.a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const lights = new THREE.Points(lightsGeo, lightsMat);
  freezeStatic(lights);
  center.add(lights);
  freezeStatic(center);

  // --- Houses (merged across all 4 cottages into 1 body + 1 windows + 1 bulbs) ---
  const walls = isXmas ? ["#f2d0a4", "#ffd6e0", "#cde7f0", "#e8f0c9"] : ["#fde2c4", "#ffd6e0", "#cde7f0", "#e8f0c9"];
  const roofs = isXmas ? ["#c0392b", "#2e8b57", "#8e5cd9", "#c0392b"] : ["#e07a5f", "#81b29a", "#8e5cd9", "#3d5a80"];
  const windowMat = new THREE.MeshLambertMaterial({ color: "#ffe9a8", emissive: "#ffc65c", emissiveIntensity: 0.9 });
  const houseAngles = [0.45, 1.95, 3.55, 5.05];
  const houseBodyParts: THREE.BufferGeometry[] = [];
  const houseWindowParts: THREE.BufferGeometry[] = [];
  const allBulbPos: number[] = [];
  const allBulbCol: number[] = [];

  houseAngles.forEach((a, i) => {
    const r = 28;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const y = groundHeight(x, z) - 0.05;
    const ry = -a - Math.PI / 2; // front door faces the village centre
    houseBodyParts.push(at(houseParts(theme, walls[i]!, roofs[i]!, isXmas), x, y, z, ry));
    houseWindowParts.push(at(windowGeometry(), x, y, z, ry));
    if (isXmas) {
      const cosR = Math.cos(ry), sinR = Math.sin(ry);
      for (let k = 0; k <= 14; k++) {
        const u = k / 14;
        for (const [x0, z0, x1, z1] of [[-2.05, 1.85, 2.05, 1.85], [-2.05, -1.85, 2.05, -1.85]] as const) {
          const lx = x0 + (x1 - x0) * u;
          const ly = 3.02 - Math.sin(u * Math.PI * 7) ** 2 * 0.12;
          const lz = z0 + (z1 - z0) * u;
          // Rotate local (lx, lz) by Y angle ry and translate to world (x, y, z)
          allBulbPos.push(x + lx * cosR + lz * sinR, y + ly, z - lx * sinR + lz * cosR);
          _col.set(theme.accents[k % theme.accents.length]!);
          allBulbCol.push(_col.r, _col.g, _col.b);
        }
      }
    }
    colliders.push({ x, z, r: 3 });
  });

  const housesMesh = new THREE.Mesh(merged(houseBodyParts), flatToonMat);
  housesMesh.castShadow = housesMesh.receiveShadow = true;
  freezeStatic(housesMesh);
  scene.add(housesMesh);
  occluders.push(housesMesh);

  const windowsMesh = new THREE.Mesh(merged(houseWindowParts), windowMat);
  freezeStatic(windowsMesh);
  scene.add(windowsMesh);

  if (allBulbPos.length > 0) {
    const bg = new THREE.BufferGeometry();
    bg.setAttribute("position", new THREE.Float32BufferAttribute(allBulbPos, 3));
    bg.setAttribute("color", new THREE.Float32BufferAttribute(allBulbCol, 3));
    const houseBulbs = new THREE.Points(
      bg,
      new THREE.PointsMaterial({ size: 0.45, map: glowTexture(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    freezeStatic(houseBulbs);
    scene.add(houseBulbs);
  }

  // --- Scattered trees (inner shadow-casters + outer low-cost ring) --------
  const innerTreeParts = theme.pines ? pineParts(theme) : roundTreeParts(false);
  const outerTreeParts = theme.pines ? innerTreeParts : roundTreeParts(true);
  const innerPlacements: Array<{ x: number; z: number; s: number; ry: number; color: string }> = [];
  const outerPlacements: Array<{ x: number; z: number; s: number; ry: number; color: string }> = [];
  const blocked = (x: number, z: number, pad: number) =>
    colliders.some((c) => Math.hypot(c.x - x, c.z - z) < c.r + pad) ||
    Math.hypot(x - POND.x, z - POND.z) < POND.r + 2 ||
    Math.abs(Math.hypot(x, z) - RING_RADIUS) < 3;
  let placed = 0;
  for (let tries = 0; tries < 2000 && placed < 140; tries++) {
    const a = rand() * Math.PI * 2;
    const r = rand() < 0.25 ? 21 + rand() * 12 : 36 + rand() * 34;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (blocked(x, z, 1.5)) continue;
    const s = 0.8 + rand() * 0.9;
    const color = theme.foliage[Math.floor(rand() * theme.foliage.length)]!;
    const item = { x, z, s, ry: rand() * Math.PI, color };
    if (r <= 48) {
      innerPlacements.push(item);
      if (r < WORLD_RADIUS + 2) colliders.push({ x, z, r: 0.9 * s });
    } else {
      outerPlacements.push(item);
    }
    placed++;
  }

  const buildTreeBatch = (
    list: typeof innerPlacements,
    parts: { fixed: THREE.BufferGeometry; foliage: THREE.BufferGeometry },
    shadows: boolean,
    addOccluder: boolean,
  ) => {
    if (list.length === 0) return;
    const fixedInst = new THREE.InstancedMesh(parts.fixed, flatToonMat, list.length);
    const foliageInst = new THREE.InstancedMesh(parts.foliage, flatToonMat, list.length);
    for (let k = 0; k < list.length; k++) {
      const p = list[k]!;
      _v3.set(p.x, groundHeight(p.x, p.z) - 0.1, p.z);
      _q.setFromAxisAngle(_yAxis, p.ry);
      _s3.set(p.s, p.s, p.s);
      _m4.compose(_v3, _q, _s3);
      fixedInst.setMatrixAt(k, _m4);
      foliageInst.setMatrixAt(k, _m4);
      _col.set(p.color);
      foliageInst.setColorAt(k, _col);
    }
    fixedInst.instanceMatrix.needsUpdate = true;
    foliageInst.instanceMatrix.needsUpdate = true;
    if (foliageInst.instanceColor) foliageInst.instanceColor.needsUpdate = true;
    fixedInst.computeBoundingSphere();
    foliageInst.computeBoundingSphere();
    fixedInst.castShadow = fixedInst.receiveShadow = shadows;
    foliageInst.castShadow = foliageInst.receiveShadow = shadows;
    freezeStatic(fixedInst);
    freezeStatic(foliageInst);
    scene.add(fixedInst, foliageInst);
    if (addOccluder) occluders.push(fixedInst, foliageInst);
  };
  buildTreeBatch(innerPlacements, innerTreeParts, true, true);
  buildTreeBatch(outerPlacements, outerTreeParts, false, false);

  // --- Distant mountains ---------------------------------------------------
  const mountains: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2 + rand() * 0.2;
    const r = 120 + rand() * 30, h = 25 + rand() * 30, w = 22 + rand() * 18;
    mountains.push(paint(at(new THREE.ConeGeometry(w, h, 6), Math.cos(a) * r, h / 2 - 2, Math.sin(a) * r, rand()), isXmas || theme.snowCaps ? "#c9d6ee" : "#9bb5a0"));
    mountains.push(paint(at(new THREE.ConeGeometry(w * 0.38, h * 0.38, 6), Math.cos(a) * r, h - 2 - h * 0.19 + 0.5, Math.sin(a) * r, rand()), "#ffffff"));
  }
  const mountainMesh = new THREE.Mesh(merged(mountains), flatToonMat);
  freezeStatic(mountainMesh);
  scene.add(mountainMesh);

  // --- Lampposts around the ring road (merged into 3 draw calls total) -----
  const lampCount = 10;
  const poleBaseParts: THREE.BufferGeometry[] = [
    paint(at(new THREE.CylinderGeometry(0.09, 0.13, 3.2, 8), 0, 1.6, 0), "#24323f"),
    paint(at(new THREE.CylinderGeometry(0.25, 0.3, 0.2, 8), 0, 0.1, 0), "#24323f"),
    paint(at(new THREE.ConeGeometry(0.38, 0.35, 8), 0, 3.75, 0), "#24323f"),
  ];
  if (isXmas) {
    poleBaseParts.push(
      paint(at(new THREE.TorusGeometry(0.16, 0.06, 5, 10), 0, 2.5, 0.12), "#e63946"),
      paint(at(new THREE.TorusGeometry(0.22, 0.08, 5, 10), 0, 2.2, 0.13), "#2e7d4f"),
    );
  }
  const poleUnitGeo = merged(poleBaseParts);
  const lampUnitGeo = new THREE.SphereGeometry(0.26, 8, 6);
  const lampMat = new THREE.MeshLambertMaterial({ color: "#fff2c4", emissive: "#ffcf70", emissiveIntensity: 1.2 });

  const polesInst = new THREE.InstancedMesh(poleUnitGeo, flatToonMat, lampCount);
  const lampsInst = new THREE.InstancedMesh(lampUnitGeo, lampMat, lampCount);
  const lampGlowPositions: Array<[number, number, number]> = [];
  for (let i = 0; i < lampCount; i++) {
    const a = (i / lampCount) * Math.PI * 2 + 0.31;
    const r = RING_RADIUS + 2.6;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const y = groundHeight(x, z);
    const ry = -a + Math.PI / 2;
    _v3.set(x, y, z);
    _q.setFromAxisAngle(_yAxis, ry);
    _s3.set(1, 1, 1);
    _m4.compose(_v3, _q, _s3);
    polesInst.setMatrixAt(i, _m4);
    _v3.set(x, y + 3.4, z);
    _m4.compose(_v3, _q, _s3);
    lampsInst.setMatrixAt(i, _m4);
    lampGlowPositions.push([x, y + 3.4, z]);
    colliders.push({ x, z, r: 0.35 });
  }
  polesInst.instanceMatrix.needsUpdate = true;
  lampsInst.instanceMatrix.needsUpdate = true;
  polesInst.computeBoundingSphere();
  lampsInst.computeBoundingSphere();
  polesInst.castShadow = true;
  freezeStatic(polesInst);
  freezeStatic(lampsInst);
  scene.add(polesInst, lampsInst, batchedGlowBillboards(lampGlowPositions, "#ffd27a", 2.6, 0.55));

  // --- Seasonal decorations (all instanced) --------------------------------
  if (isXmas) {
    const tex = stripeTexture("#ffffff", "#e63946");
    tex.repeat.set(10, 1);
    const caneGeo = candyCaneGeometry();
    const caneMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35 });
    const caneInst = new THREE.InstancedMesh(caneGeo, caneMat, 8);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const r = RING_RADIUS - 3.2;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      _v3.set(x, 0, z);
      _q.setFromAxisAngle(_yAxis, -a);
      _s3.set(1, 1, 1);
      _m4.compose(_v3, _q, _s3);
      caneInst.setMatrixAt(i, _m4);
      colliders.push({ x, z, r: 0.3 });
    }
    caneInst.instanceMatrix.needsUpdate = true;
    caneInst.computeBoundingSphere();
    caneInst.castShadow = true;
    freezeStatic(caneInst);
    scene.add(caneInst);
    occluders.push(caneInst);
  }
  if (theme.snowCaps) {
    const sm = snowmanGeometry();
    const snowmenCoords = [[9, 24, 2.6], [-21, -18, 0.8], [27, -8, -1.4]] as const;
    const smInst = new THREE.InstancedMesh(sm, smoothToonMat, snowmenCoords.length);
    snowmenCoords.forEach(([x, z, ry], i) => {
      _v3.set(x, groundHeight(x, z), z);
      _q.setFromAxisAngle(_yAxis, ry);
      _s3.set(1, 1, 1);
      _m4.compose(_v3, _q, _s3);
      smInst.setMatrixAt(i, _m4);
      colliders.push({ x, z, r: 0.8 });
    });
    smInst.instanceMatrix.needsUpdate = true;
    smInst.computeBoundingSphere();
    smInst.castShadow = true;
    freezeStatic(smInst);
    scene.add(smInst);
  }
  if (theme.id === "autumn" || theme.id === "halloween") {
    const pg = pumpkinGeometry();
    const placedPumpkins: Array<{ x: number; y: number; z: number; s: number }> = [];
    for (let i = 0; i < 18; i++) {
      const a = rand() * Math.PI * 2, r = 10 + rand() * 24;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (blocked(x, z, 0.5)) continue;
      placedPumpkins.push({ x, y: groundHeight(x, z), z, s: 0.8 + rand() * 0.8 });
    }
    if (placedPumpkins.length > 0) {
      const pInst = new THREE.InstancedMesh(pg, smoothToonMat, placedPumpkins.length);
      _q.identity();
      placedPumpkins.forEach((p, i) => {
        _v3.set(p.x, p.y, p.z);
        _s3.set(p.s, p.s, p.s);
        _m4.compose(_v3, _q, _s3);
        pInst.setMatrixAt(i, _m4);
      });
      pInst.instanceMatrix.needsUpdate = true;
      pInst.computeBoundingSphere();
      pInst.castShadow = true;
      freezeStatic(pInst);
      scene.add(pInst);
    }
  }
  if (theme.id === "spring" || theme.id === "summer") {
    const fParts = flowerParts();
    const placedFlowers: Array<{ x: number; y: number; z: number; s: number; color: string }> = [];
    for (let i = 0; i < 260; i++) {
      const a = rand() * Math.PI * 2, r = 6 + rand() * 40;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (blocked(x, z, 0.2)) continue;
      placedFlowers.push({ x, y: groundHeight(x, z), z, s: 0.8 + rand() * 0.6, color: theme.accents[Math.floor(rand() * theme.accents.length)]! });
    }
    if (placedFlowers.length > 0) {
      const stemInst = new THREE.InstancedMesh(fParts.fixed, flatToonMat, placedFlowers.length);
      const petalInst = new THREE.InstancedMesh(fParts.petals, flatToonMat, placedFlowers.length);
      _q.identity();
      for (let i = 0; i < placedFlowers.length; i++) {
        const f = placedFlowers[i]!;
        _v3.set(f.x, f.y, f.z);
        _s3.set(f.s, f.s, f.s);
        _m4.compose(_v3, _q, _s3);
        stemInst.setMatrixAt(i, _m4);
        petalInst.setMatrixAt(i, _m4);
        _col.set(f.color);
        petalInst.setColorAt(i, _col);
      }
      stemInst.instanceMatrix.needsUpdate = true;
      petalInst.instanceMatrix.needsUpdate = true;
      if (petalInst.instanceColor) petalInst.instanceColor.needsUpdate = true;
      stemInst.computeBoundingSphere();
      petalInst.computeBoundingSphere();
      freezeStatic(stemInst);
      freezeStatic(petalInst);
      scene.add(stemInst, petalInst);
    }
  }

  // --- GPU-animated falling particles (zero CPU per-frame loop/upload) -----
  const showParticles = theme.particles !== "none" && theme.particleColors.length > 0;
  const count = !showParticles ? 16 : theme.particles === "fireflies" ? 160 : 1600;
  const box = { w: 70, h: 26 };
  const pPos = new Float32Array(count * 3);
  const pSpeed = new Float32Array(count);
  const pPhase = new Float32Array(count);
  const pCol = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const k = i * 3;
    pPos[k] = (rand() - 0.5) * box.w;
    pPos[k + 1] = rand() * box.h;
    pPos[k + 2] = (rand() - 0.5) * box.w;
    pSpeed[i] = 0.6 + rand() * 1.0;
    pPhase[i] = i;
    _col.set(pick(theme.particleColors.length ? theme.particleColors : ["#ffffff"]));
    pCol[k] = _col.r;
    pCol[k + 1] = _col.g;
    pCol[k + 2] = _col.b;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute("color", new THREE.BufferAttribute(pCol, 3));
  pGeo.setAttribute("aSpeed", new THREE.BufferAttribute(pSpeed, 1));
  pGeo.setAttribute("aPhase", new THREE.BufferAttribute(pPhase, 1));
  const glowy = theme.particles === "fireflies";
  const fall = theme.particles === "snow" ? 1 : glowy ? 0 : 0.6;
  const uFocusUniform = { value: new THREE.Vector3() };
  const particlesMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: glowy ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: {
      uTime: uTimeUniform,
      uFocus: uFocusUniform,
      uBoxSize: { value: new THREE.Vector2(box.w, box.h) },
      uFall: { value: fall },
      uGlowy: { value: glowy ? 1.0 : 0.0 },
      uSize: { value: glowy ? 0.5 : theme.particles === "snow" ? 0.28 : 0.35 },
      uScale: uScaleUniform,
      uMap: { value: glowTexture() },
      uFogColor: { value: new THREE.Color(theme.fog) },
      uFogNear: { value: fogNear },
      uFogFar: { value: fogFar },
    },
    vertexShader: `
      attribute vec3 color;
      attribute float aSpeed;
      attribute float aPhase;
      uniform float uTime;
      uniform vec3 uFocus;
      uniform vec2 uBoxSize;
      uniform float uFall;
      uniform float uGlowy;
      uniform float uSize;
      uniform float uScale;
      varying vec3 vColor;
      varying float vFogDepth;
      void main() {
        float w = uBoxSize.x;
        float h = uBoxSize.y;
        float hw = w * 0.5;
        vec3 p = position;
        p.x += sin(uTime * 0.7 + aPhase) * 0.57 * aSpeed;
        p.z += cos(uTime * 0.5 + aPhase * 1.3) * 0.60 * aSpeed;
        p.x = mod(p.x - uFocus.x + hw, w) - hw + uFocus.x;
        p.z = mod(p.z - uFocus.z + hw, w) - hw + uFocus.z;
        if (uGlowy > 0.5) {
          p.y = 0.6 + mod(aPhase * 0.37, 3.0) + sin(uTime * aSpeed + aPhase) * 0.5 + uFocus.y * 0.25;
        } else {
          float yMin = uFocus.y - 2.0;
          p.y = mod(p.y - uTime * aSpeed * uFall - yMin, h) + yMin;
        }
        vColor = color;
        vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
        vFogDepth = -mvPosition.z;
        gl_PointSize = clamp(uSize * (uScale / max(0.5, -mvPosition.z)), 1.0, 48.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      uniform float uGlowy;
      varying vec3 vColor;
      varying float vFogDepth;
      void main() {
        vec4 tex = texture2D(uMap, gl_PointCoord);
        if (tex.a < 0.02) discard;
        float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
        vec3 col = uGlowy > 0.5 ? vColor * tex.rgb * (1.0 - fogFactor) : mix(vColor * tex.rgb, uFogColor, fogFactor);
        float alpha = tex.a * 0.95 * (uGlowy > 0.5 ? 1.0 : (1.0 - fogFactor * 0.85));
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const particles = new THREE.Points(pGeo, particlesMat);
  particles.frustumCulled = false;
  freezeStatic(particles);
  particles.visible = showParticles;
  scene.add(particles);

  return {
    colliders,
    occluders,
    sun,
    setViewportHeight(pixelHeight: number) {
      uScaleUniform.value = pixelHeight * 0.5;
    },
    setParticleRatio(ratio: number) {
      pGeo.setDrawRange(0, Math.max(16, Math.round(count * Math.min(1, Math.max(0.1, ratio)))));
    },
    setShadowBounds(radius: number) {
      sc.left = -radius;
      sc.right = radius;
      sc.top = radius;
      sc.bottom = -radius;
      sc.updateProjectionMatrix();
    },
    update(t, dt, focus) {
      uTimeUniform.value = t;
      uFocusUniform.value.copy(focus);
      if (sun.castShadow) {
        const texel = (sc.right - sc.left) / Math.max(1, sun.shadow.mapSize.x);
        const sx = Math.round(focus.x / texel) * texel;
        const sz = Math.round(focus.z / texel) * texel;
        sun.position.set(sx + 18, focus.y + 30, sz + 14);
        sun.target.position.set(sx, focus.y, sz);
        sun.target.updateMatrixWorld();
      }
      sky.position.copy(focus);
      for (let i = 0; i < animators.length; i++) animators[i]!(t, dt, focus);
    },
  };
}
