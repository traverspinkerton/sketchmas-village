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
// Small geometry helpers

function paint(geo: THREE.BufferGeometry, color: THREE.ColorRepresentation): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const c = new THREE.Color(color);
  const n = g.attributes.position!.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  g.deleteAttribute("uv");
  return g;
}

function at(geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, rx = 0, rz = 0, s = 1) {
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(s, s, s),
  );
  geo.applyMatrix4(m);
  return geo;
}

function merged(parts: THREE.BufferGeometry[]) {
  return mergeGeometries(parts, false)!;
}

export const toonMat = (opts: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, flatShading: true, ...opts });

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
// Props

function pineGeometry(theme: Theme, foliage: string) {
  const parts: THREE.BufferGeometry[] = [paint(at(new THREE.CylinderGeometry(0.18, 0.25, 1, 6), 0, 0.5, 0), "#7a4b2a")];
  const tiers = [
    [1.5, 1.6, 1.5],
    [1.15, 1.4, 2.4],
    [0.8, 1.2, 3.2],
  ] as const;
  for (const [r, h, y] of tiers) {
    parts.push(paint(at(new THREE.ConeGeometry(r, h, 7), 0, y, 0), foliage));
    if (theme.snowCaps) parts.push(paint(at(new THREE.ConeGeometry(r * 0.55, h * 0.45, 7), 0, y + h * 0.3, 0), "#ffffff"));
  }
  return merged(parts);
}

function roundTreeGeometry(foliage: string) {
  const parts: THREE.BufferGeometry[] = [paint(at(new THREE.CylinderGeometry(0.2, 0.3, 1.8, 6), 0, 0.9, 0), "#8a5a35")];
  const blobs = [
    [0, 2.4, 0, 1.25],
    [0.7, 2.0, 0.3, 0.85],
    [-0.65, 2.1, -0.2, 0.9],
    [0.1, 3.1, -0.1, 0.8],
  ] as const;
  for (const [x, y, z, r] of blobs) parts.push(paint(at(new THREE.IcosahedronGeometry(r, 1), x, y, z), foliage));
  return merged(parts);
}

function houseGeometry(theme: Theme, wall: string, roof: string) {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paint(at(new THREE.BoxGeometry(4, 3, 3.6), 0, 1.5, 0), wall));
  parts.push(paint(at(new THREE.ConeGeometry(3.4, 2.2, 4), 0, 4.1, 0, Math.PI / 4), roof));
  if (theme.snowCaps) parts.push(paint(at(new THREE.ConeGeometry(2.6, 1.1, 4), 0, 4.75, 0, Math.PI / 4), "#ffffff"));
  parts.push(paint(at(new THREE.BoxGeometry(0.6, 1.6, 0.6), 1.1, 4.4, -0.6), "#b5654a"));
  if (theme.snowCaps) parts.push(paint(at(new THREE.BoxGeometry(0.72, 0.18, 0.72), 1.1, 5.25, -0.6), "#ffffff"));
  parts.push(paint(at(new THREE.BoxGeometry(1, 1.7, 0.12), 0, 0.85, 1.81), "#6b3f2a"));
  parts.push(paint(at(new THREE.BoxGeometry(0.12, 0.12, 0.08), 0.32, 0.85, 1.88), "#f4c430"));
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
    paint(at(new THREE.SphereGeometry(0.05, 6, 6), -0.14, 2.52, 0.34), "#222222"),
    paint(at(new THREE.SphereGeometry(0.05, 6, 6), 0.14, 2.52, 0.34), "#222222"),
    paint(at(new THREE.TorusGeometry(0.42, 0.1, 6, 14), 0, 2.08, 0, 0, Math.PI / 2), "#e63946"),
    paint(at(new THREE.CylinderGeometry(0.3, 0.3, 0.45, 12), 0, 2.95, 0), "#222222"),
    paint(at(new THREE.CylinderGeometry(0.48, 0.48, 0.05, 12), 0, 2.74, 0), "#222222"),
    paint(at(new THREE.CylinderGeometry(0.31, 0.31, 0.1, 12), 0, 2.8, 0), "#e63946"),
    paint(at(new THREE.SphereGeometry(0.06, 6, 6), 0, 1.75, 0.53), "#222222"),
    paint(at(new THREE.SphereGeometry(0.06, 6, 6), 0, 1.5, 0.54), "#222222"),
  ]);
}

function presentGeometry(color: string, ribbon: string, w: number, h: number, d: number) {
  return merged([
    paint(at(new THREE.BoxGeometry(w, h, d), 0, h / 2, 0), color),
    paint(at(new THREE.BoxGeometry(w + 0.02, h + 0.02, 0.12), 0, h / 2, 0), ribbon),
    paint(at(new THREE.BoxGeometry(0.12, h + 0.02, d + 0.02), 0, h / 2, 0), ribbon),
    paint(at(new THREE.TorusGeometry(0.13, 0.045, 6, 10), -0.1, h + 0.08, 0, 0, 0, 0.5), ribbon),
    paint(at(new THREE.TorusGeometry(0.13, 0.045, 6, 10), 0.1, h + 0.08, 0, 0, 0, -0.5), ribbon),
  ]);
}

function pumpkinGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const g = new THREE.SphereGeometry(0.42, 10, 8);
    g.scale(0.7, 0.85, 1);
    parts.push(paint(at(g, Math.cos(a) * 0.2, 0.36, Math.sin(a) * 0.2, -a), "#ff7b00"));
  }
  parts.push(paint(at(new THREE.CylinderGeometry(0.05, 0.07, 0.25, 6), 0, 0.78, 0, 0, 0.2), "#4a7c2a"));
  return merged(parts);
}

function flowerGeometry(petal: string) {
  const parts: THREE.BufferGeometry[] = [paint(at(new THREE.CylinderGeometry(0.03, 0.03, 0.6, 5), 0, 0.3, 0), "#4a9c3a")];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const g = new THREE.SphereGeometry(0.12, 6, 4);
    g.scale(1, 0.4, 1);
    parts.push(paint(at(g, Math.cos(a) * 0.13, 0.62, Math.sin(a) * 0.13), petal));
  }
  parts.push(paint(at(new THREE.SphereGeometry(0.08, 6, 4), 0, 0.65, 0), "#ffd166"));
  return merged(parts);
}

function candyCane(texture: THREE.Texture) {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 10; i++) pts.push(new THREE.Vector3(0, (i / 10) * 2.2, 0));
  for (let i = 1; i <= 12; i++) {
    const a = (i / 12) * Math.PI;
    pts.push(new THREE.Vector3(0.4 - Math.cos(a) * 0.4, 2.2 + Math.sin(a) * 0.4, 0));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const geo = new THREE.TubeGeometry(curve, 60, 0.14, 10, false);
  return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: texture, roughness: 0.35 }));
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
}

export function buildWorld(scene: THREE.Scene, theme: Theme): WorldHandle {
  const rand = rng(1225);
  const colliders: Collider[] = [];
  const occluders: THREE.Object3D[] = [];
  const animators: Array<(t: number, dt: number, focus: THREE.Vector3) => void> = [];
  const isXmas = theme.id === "christmas";
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;

  // --- Sky dome ------------------------------------------------------------
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(400, 32, 16),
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
  scene.add(sky);
  scene.fog = new THREE.Fog(theme.fog, 45, 150);

  // --- Lights --------------------------------------------------------------
  const hemi = new THREE.HemisphereLight(theme.hemi.sky, theme.hemi.ground, theme.hemi.intensity);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(theme.sun.color, theme.sun.intensity);
  sun.position.set(18, 30, 14);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -32; sc.right = 32; sc.top = 32; sc.bottom = -32; sc.near = 1; sc.far = 90;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);

  // --- Ground --------------------------------------------------------------
  const size = 240;
  const ground = new THREE.PlaneGeometry(size, size, 180, 180);
  ground.rotateX(-Math.PI / 2);
  const pos = ground.attributes.position!;
  const colors = new Float32Array(pos.count * 3);
  const cBase = new THREE.Color(theme.ground), cShade = new THREE.Color(theme.groundShade), cPath = new THREE.Color(theme.path);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    pos.setY(i, groundHeight(x, z));
    const n = Math.sin(x * 0.31 + Math.cos(z * 0.23) * 2) * 0.5 + 0.5;
    tmp.copy(cBase).lerp(cShade, n * 0.55);
    const ring = Math.abs(Math.hypot(x, z) - RING_RADIUS);
    tmp.lerp(cPath, 1 - smoothstep(1.4, 2.0, ring));
    colors.set([tmp.r, tmp.g, tmp.b], i * 3);
  }
  ground.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  ground.computeVertexNormals();
  const groundMesh = new THREE.Mesh(ground, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }));
  groundMesh.receiveShadow = true;
  scene.add(groundMesh);

  // --- Pond ----------------------------------------------------------------
  const pond = new THREE.Mesh(
    new THREE.CircleGeometry(POND.r, 40),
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
  scene.add(pond);
  const pondRim = new THREE.Mesh(new THREE.TorusGeometry(POND.r + 0.1, 0.35, 6, 40), new THREE.MeshStandardMaterial({ color: theme.pondFrozen ? "#ffffff" : "#a8a29e", roughness: 0.9 }));
  pondRim.rotation.x = -Math.PI / 2;
  pondRim.position.copy(pond.position);
  pondRim.scale.z = 0.4;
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
    const tree = new THREE.Mesh(merged(parts), toonMat());
    tree.castShadow = tree.receiveShadow = true;
    center.add(tree);
    // Spiral fairy lights + ornaments.
    for (let i = 0; i < 160; i++) {
      const t = i / 160;
      const y = 2.3 + t * 8.6;
      const r = 4.1 * (1 - t) + 0.35;
      const a = t * Math.PI * 2 * 6;
      fairyLights.pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
      const c = new THREE.Color(isXmas ? pick(theme.accents) : "#fff3b0");
      fairyLights.col.push(c.r, c.g, c.b);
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
      center.add(orn);
      // Star
      const shape = new THREE.Shape();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2 + Math.PI / 2;
        const r = i % 2 ? 0.45 : 1.0;
        if (i === 0) shape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      const starGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.3, bevelEnabled: true, bevelSize: 0.08, bevelThickness: 0.08, bevelSegments: 2 });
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
      // Presents under the tree
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + rand() * 0.3;
        const r = 4.2 + rand() * 0.9;
        const w = 0.6 + rand() * 0.6, h = 0.45 + rand() * 0.6, d = 0.6 + rand() * 0.5;
        const g = presentGeometry(pick(theme.accents.filter((c) => c !== "#ffffff")), pick(["#ffffff", "#f4c430", "#e63946"]), w, h, d);
        const m = new THREE.Mesh(g, toonMat());
        m.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
        m.rotation.y = rand() * Math.PI;
        m.castShadow = true;
        center.add(m);
      }
      colliders[0]!.r = 4.9;
    }
  } else {
    const parts: THREE.BufferGeometry[] = [paint(at(new THREE.CylinderGeometry(0.6, 1.0, 5, 8), 0, 2.5, 0), "#7a4b2a")];
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      parts.push(paint(at(new THREE.IcosahedronGeometry(1.8 + rand() * 0.7, 1), Math.cos(a) * 2.2, 6 + rand() * 1.5, Math.sin(a) * 2.2), pick(theme.foliage)));
    }
    parts.push(paint(at(new THREE.IcosahedronGeometry(2.6, 1), 0, 8.2, 0), pick(theme.foliage)));
    const tree = new THREE.Mesh(merged(parts), toonMat());
    tree.castShadow = tree.receiveShadow = true;
    center.add(tree);
    for (let i = 0; i < 90; i++) {
      const a = rand() * Math.PI * 2, r = 2 + rand() * 2.6;
      fairyLights.pos.push(Math.cos(a) * r, 5 + rand() * 4.5, Math.sin(a) * r);
      const c = new THREE.Color(theme.id === "halloween" ? pick(["#ff7b00", "#8e5cd9"]) : "#fff3b0");
      fairyLights.col.push(c.r, c.g, c.b);
      fairyLights.phase.push(rand() * Math.PI * 2);
    }
  }
  const lightsGeo = new THREE.BufferGeometry();
  lightsGeo.setAttribute("position", new THREE.Float32BufferAttribute(fairyLights.pos, 3));
  const baseCols = new Float32Array(fairyLights.col);
  lightsGeo.setAttribute("color", new THREE.Float32BufferAttribute(fairyLights.col, 3));
  const lights = new THREE.Points(
    lightsGeo,
    new THREE.PointsMaterial({ size: 0.55, map: glowTexture(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  center.add(lights);
  animators.push((t) => {
    const col = lightsGeo.attributes.color as THREE.BufferAttribute;
    for (let i = 0; i < fairyLights.phase.length; i++) {
      const k = 0.55 + 0.45 * Math.sin(t * 2.4 + fairyLights.phase[i]!);
      col.setXYZ(i, baseCols[i * 3]! * k, baseCols[i * 3 + 1]! * k, baseCols[i * 3 + 2]! * k);
    }
    col.needsUpdate = true;
  });

  center.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) occluders.push(o);
  });

  // --- Houses --------------------------------------------------------------
  const walls = isXmas ? ["#f2d0a4", "#ffd6e0", "#cde7f0", "#e8f0c9"] : ["#fde2c4", "#ffd6e0", "#cde7f0", "#e8f0c9"];
  const roofs = isXmas ? ["#c0392b", "#2e8b57", "#8e5cd9", "#c0392b"] : ["#e07a5f", "#81b29a", "#8e5cd9", "#3d5a80"];
  const windowMat = new THREE.MeshStandardMaterial({ color: "#ffe9a8", emissive: "#ffc65c", emissiveIntensity: 0.9 });
  const houseAngles = [0.45, 1.95, 3.55, 5.05];
  houseAngles.forEach((a, i) => {
    const r = 28;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const g = new THREE.Group();
    const body = new THREE.Mesh(houseGeometry(theme, walls[i]!, roofs[i]!), toonMat());
    body.castShadow = body.receiveShadow = true;
    g.add(body, new THREE.Mesh(windowGeometry(), windowMat));
    if (isXmas) {
      const wreath = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.09, 6, 14), new THREE.MeshStandardMaterial({ color: "#2e7d4f", roughness: 0.8 }));
      wreath.position.set(0, 1.4, 1.9);
      const bow = new THREE.Mesh(new THREE.SphereGeometry(0.1, 6, 6), new THREE.MeshStandardMaterial({ color: "#e63946" }));
      bow.position.set(0, 1.15, 1.95);
      g.add(wreath, bow);
      // Bulbs along the eaves
      const bulbPos: number[] = [], bulbCol: number[] = [];
      for (let k = 0; k <= 14; k++) {
        const u = k / 14;
        for (const [x0, z0, x1, z1] of [[-2.05, 1.85, 2.05, 1.85], [-2.05, -1.85, 2.05, -1.85]] as const) {
          bulbPos.push(x0 + (x1 - x0) * u, 3.02 - Math.sin(u * Math.PI * 7) ** 2 * 0.12, z0 + (z1 - z0) * u);
          const c = new THREE.Color(theme.accents[k % theme.accents.length]);
          bulbCol.push(c.r, c.g, c.b);
        }
      }
      const bg = new THREE.BufferGeometry();
      bg.setAttribute("position", new THREE.Float32BufferAttribute(bulbPos, 3));
      bg.setAttribute("color", new THREE.Float32BufferAttribute(bulbCol, 3));
      g.add(new THREE.Points(bg, new THREE.PointsMaterial({ size: 0.45, map: glowTexture(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })));
    }
    g.position.set(x, groundHeight(x, z) - 0.05, z);
    g.rotation.y = -a - Math.PI / 2; // front door faces the village centre
    scene.add(g);
    occluders.push(body);
    colliders.push({ x, z, r: 3 });
  });

  // --- Scattered trees -----------------------------------------------------
  const treeGeos = theme.foliage.map((f) => (theme.pines ? pineGeometry(theme, f) : roundTreeGeometry(f)));
  const treeMat = toonMat();
  const placements: Array<{ x: number; z: number; s: number; ry: number }>[] = treeGeos.map(() => []);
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
    placements[Math.floor(rand() * treeGeos.length)]!.push({ x, z, s, ry: rand() * Math.PI });
    if (r < WORLD_RADIUS + 2) colliders.push({ x, z, r: 0.9 * s });
    placed++;
  }
  const m4 = new THREE.Matrix4();
  treeGeos.forEach((geo, i) => {
    const list = placements[i]!;
    const inst = new THREE.InstancedMesh(geo, treeMat, list.length);
    list.forEach((p, k) => {
      m4.compose(new THREE.Vector3(p.x, groundHeight(p.x, p.z) - 0.1, p.z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.ry), new THREE.Vector3(p.s, p.s, p.s));
      inst.setMatrixAt(k, m4);
    });
    inst.castShadow = inst.receiveShadow = true;
    scene.add(inst);
    occluders.push(inst);
  });

  // --- Distant mountains ---------------------------------------------------
  const mountains: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2 + rand() * 0.2;
    const r = 120 + rand() * 30, h = 25 + rand() * 30, w = 22 + rand() * 18;
    mountains.push(paint(at(new THREE.ConeGeometry(w, h, 7), Math.cos(a) * r, h / 2 - 2, Math.sin(a) * r, rand()), isXmas || theme.snowCaps ? "#c9d6ee" : "#9bb5a0"));
    mountains.push(paint(at(new THREE.ConeGeometry(w * 0.38, h * 0.38, 7), Math.cos(a) * r, h - 2 - h * 0.19 + 0.5, Math.sin(a) * r, rand()), "#ffffff"));
  }
  scene.add(new THREE.Mesh(merged(mountains), toonMat({ roughness: 1 })));

  // --- Lampposts around the ring road --------------------------------------
  const lampCount = 10;
  const poleGeo = merged([
    paint(at(new THREE.CylinderGeometry(0.09, 0.13, 3.2, 8), 0, 1.6, 0), "#24323f"),
    paint(at(new THREE.CylinderGeometry(0.25, 0.3, 0.2, 8), 0, 0.1, 0), "#24323f"),
    paint(at(new THREE.ConeGeometry(0.38, 0.35, 8), 0, 3.75, 0), "#24323f"),
  ]);
  const lampMat = new THREE.MeshStandardMaterial({ color: "#fff2c4", emissive: "#ffcf70", emissiveIntensity: 1.2 });
  for (let i = 0; i < lampCount; i++) {
    const a = (i / lampCount) * Math.PI * 2 + 0.31;
    const r = RING_RADIUS + 2.6;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const g = new THREE.Group();
    const pole = new THREE.Mesh(poleGeo, toonMat());
    pole.castShadow = true;
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.26, 12, 8), lampMat);
    lamp.position.y = 3.4;
    const glow = glowSprite("#ffd27a", 2.6, 0.55);
    glow.position.y = 3.4;
    g.add(pole, lamp, glow);
    if (isXmas) {
      const bow = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.06, 6, 10), new THREE.MeshStandardMaterial({ color: "#e63946" }));
      bow.position.set(0, 2.5, 0.12);
      const wr = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.08, 6, 12), new THREE.MeshStandardMaterial({ color: "#2e7d4f" }));
      wr.position.set(0, 2.2, 0.13);
      g.add(wr, bow);
    }
    g.position.set(x, groundHeight(x, z), z);
    g.rotation.y = -a + Math.PI / 2;
    scene.add(g);
    colliders.push({ x, z, r: 0.35 });
  }

  // --- Seasonal decorations ------------------------------------------------
  if (isXmas) {
    const tex = stripeTexture("#ffffff", "#e63946");
    tex.repeat.set(10, 1);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const r = RING_RADIUS - 3.2;
      const cane = candyCane(tex);
      cane.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
      cane.rotation.y = -a;
      cane.castShadow = true;
      scene.add(cane);
      occluders.push(cane);
      colliders.push({ x: cane.position.x, z: cane.position.z, r: 0.3 });
    }
  }
  if (theme.snowCaps) {
    const sm = snowmanGeometry();
    for (const [x, z, ry] of [[9, 24, 2.6], [-21, -18, 0.8], [27, -8, -1.4]] as const) {
      const m = new THREE.Mesh(sm, toonMat({ flatShading: false }));
      m.position.set(x, groundHeight(x, z), z);
      m.rotation.y = ry;
      m.castShadow = true;
      scene.add(m);
      colliders.push({ x, z, r: 0.8 });
    }
  }
  if (theme.id === "autumn" || theme.id === "halloween") {
    const pg = pumpkinGeometry();
    for (let i = 0; i < 18; i++) {
      const a = rand() * Math.PI * 2, r = 10 + rand() * 24;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (blocked(x, z, 0.5)) continue;
      const m = new THREE.Mesh(pg, toonMat({ flatShading: false }));
      m.position.set(x, groundHeight(x, z), z);
      m.scale.setScalar(0.8 + rand() * 0.8);
      m.castShadow = true;
      scene.add(m);
    }
  }
  if (theme.id === "spring" || theme.id === "summer") {
    const geos = theme.accents.map((c) => flowerGeometry(c));
    const mat = toonMat();
    const per = geos.map(() => [] as THREE.Matrix4[]);
    for (let i = 0; i < 260; i++) {
      const a = rand() * Math.PI * 2, r = 6 + rand() * 40;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (blocked(x, z, 0.2)) continue;
      per[Math.floor(rand() * geos.length)]!.push(new THREE.Matrix4().compose(new THREE.Vector3(x, groundHeight(x, z), z), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1).multiplyScalar(0.8 + rand() * 0.6)));
    }
    geos.forEach((g, i) => {
      const inst = new THREE.InstancedMesh(g, mat, per[i]!.length);
      per[i]!.forEach((m, k) => inst.setMatrixAt(k, m));
      scene.add(inst);
    });
  }

  // --- Falling particles ---------------------------------------------------
  if (theme.particles !== "none" && theme.particleColors.length > 0) {
    const count = theme.particles === "fireflies" ? 160 : 1600;
    const box = { w: 70, h: 26 };
    const pPos = new Float32Array(count * 3);
    const pSpeed = new Float32Array(count);
    const pCol = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      pPos[i * 3] = (rand() - 0.5) * box.w;
      pPos[i * 3 + 1] = rand() * box.h;
      pPos[i * 3 + 2] = (rand() - 0.5) * box.w;
      pSpeed[i] = 0.6 + rand() * 1.0;
      const c = new THREE.Color(pick(theme.particleColors));
      pCol.set([c.r, c.g, c.b], i * 3);
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
    pGeo.setAttribute("color", new THREE.BufferAttribute(pCol, 3));
    const glowy = theme.particles === "fireflies";
    const particles = new THREE.Points(
      pGeo,
      new THREE.PointsMaterial({
        size: glowy ? 0.5 : theme.particles === "snow" ? 0.28 : 0.35,
        map: glowTexture(),
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        blending: glowy ? THREE.AdditiveBlending : THREE.NormalBlending,
      }),
    );
    particles.frustumCulled = false;
    scene.add(particles);
    animators.push((t, dt, focus) => {
      const p = pGeo.attributes.position as THREE.BufferAttribute;
      const arr = p.array as Float32Array;
      const fall = theme.particles === "snow" ? 1 : theme.particles === "fireflies" ? 0 : 0.6;
      for (let i = 0; i < count; i++) {
        const k = i * 3;
        const sp = pSpeed[i]!;
        arr[k] += Math.sin(t * 0.7 + i) * dt * 0.4 * sp;
        arr[k + 2] += Math.cos(t * 0.5 + i * 1.3) * dt * 0.3 * sp;
        if (glowy) arr[k + 1] = 0.6 + ((i * 0.37) % 3) + Math.sin(t * sp + i) * 0.5;
        else arr[k + 1] -= dt * sp * fall;
        // Keep the particle box centred on the player.
        const dx = arr[k]! - focus.x, dz = arr[k + 2]! - focus.z;
        if (dx > box.w / 2) arr[k] -= box.w;
        if (dx < -box.w / 2) arr[k] += box.w;
        if (dz > box.w / 2) arr[k + 2] -= box.w;
        if (dz < -box.w / 2) arr[k + 2] += box.w;
        if (arr[k + 1]! < groundHeight(arr[k]!, arr[k + 2]!) - 0.2) arr[k + 1] = box.h + focus.y;
      }
      p.needsUpdate = true;
    });
  }

  return {
    colliders,
    occluders,
    sun,
    update(t, dt, focus) {
      sun.position.set(focus.x + 18, focus.y + 30, focus.z + 14);
      sun.target.position.copy(focus);
      sky.position.copy(focus);
      for (const a of animators) a(t, dt, focus);
    },
  };
}
