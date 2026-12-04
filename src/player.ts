import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Theme } from "./theme.ts";
import { groundHeight, WORLD_RADIUS, type Collider } from "./world.ts";

// Shared penguin resources so local player + visitors reuse geometries & 1 material.
const _pm4 = new THREE.Matrix4();
const _pv3 = new THREE.Vector3();
const _ps3 = new THREE.Vector3();
const _pq = new THREE.Quaternion();
const _pe = new THREE.Euler();
const _pcol = new THREE.Color();

function paintPart(
  geo: THREE.BufferGeometry,
  color: string,
  px = 0,
  py = 0,
  pz = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): THREE.BufferGeometry {
  let g = geo;
  if (geo.index) {
    g = geo.toNonIndexed();
    geo.dispose();
  }
  _pv3.set(px, py, pz);
  _pe.set(rx, ry, rz);
  _pq.setFromEuler(_pe);
  _ps3.set(sx, sy, sz);
  _pm4.compose(_pv3, _pq, _ps3);
  g.applyMatrix4(_pm4);
  _pcol.set(color);
  const n = g.attributes.position!.count;
  const arr = new Float32Array(n * 3);
  const r = _pcol.r, gr = _pcol.g, b = _pcol.b;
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

let sharedPenguinMat: THREE.MeshStandardMaterial | null = null;
let sharedFlipperGeo: THREE.BufferGeometry | null = null;
let sharedFootGeo: THREE.BufferGeometry | null = null;
const bodyGeoCache = new Map<string, THREE.BufferGeometry>();

function getPenguinResources(hat: Theme["hat"], scarf: string) {
  if (!sharedPenguinMat) {
    sharedPenguinMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
  }
  if (!sharedFlipperGeo) {
    sharedFlipperGeo = paintPart(new THREE.SphereGeometry(0.2, 10, 7), "#23263a", 0, 0, 0, 0, 0, 0, 0.35, 1, 0.6);
  }
  if (!sharedFootGeo) {
    sharedFootGeo = paintPart(new THREE.SphereGeometry(0.13, 8, 6), "#ff9f1c", 0, 0, 0, 0, 0, 0, 1, 0.4, 1.5);
  }
  const key = `${hat}|${scarf}`;
  let bodyGeo = bodyGeoCache.get(key);
  if (!bodyGeo) {
    const black = "#23263a", white = "#fbfbff", orange = "#ff9f1c", cheek = "#ff9fb2";
    const parts: THREE.BufferGeometry[] = [
      // Torso & belly
      paintPart(new THREE.SphereGeometry(0.5, 16, 12), black, 0, 0.62, 0, 0, 0, 0, 1, 1.15, 0.95),
      paintPart(new THREE.SphereGeometry(0.42, 16, 12), white, 0, 0.58, 0.2, 0, 0, 0, 0.9, 1.05, 0.7),
      // Head & face
      paintPart(new THREE.SphereGeometry(0.36, 16, 12), black, 0, 1.28, 0),
      paintPart(new THREE.SphereGeometry(0.29, 14, 10), white, 0, 1.25, 0.17, 0, 0, 0, 1, 0.85, 0.6),
      // Eyes & shines
      paintPart(new THREE.SphereGeometry(0.055, 8, 6), black, -0.11, 1.32, 0.33),
      paintPart(new THREE.SphereGeometry(0.055, 8, 6), black, 0.11, 1.32, 0.33),
      paintPart(new THREE.SphereGeometry(0.018, 6, 4), white, -0.095, 1.345, 0.38),
      paintPart(new THREE.SphereGeometry(0.018, 6, 4), white, 0.125, 1.345, 0.38),
      // Beak & cheeks
      paintPart(new THREE.ConeGeometry(0.07, 0.18, 8), orange, 0, 1.22, 0.42, Math.PI / 2),
      paintPart(new THREE.SphereGeometry(0.05, 7, 5), cheek, -0.19, 1.2, 0.3, 0, 0, 0, 1, 1, 0.4),
      paintPart(new THREE.SphereGeometry(0.05, 7, 5), cheek, 0.19, 1.2, 0.3, 0, 0, 0, 1, 1, 0.4),
      // Scarf
      paintPart(new THREE.TorusGeometry(0.33, 0.08, 7, 16), scarf, 0, 1.0, 0, Math.PI / 2),
      paintPart(new THREE.BoxGeometry(0.14, 0.35, 0.06), scarf, 0.18, 0.82, 0.3, 0, 0, 0.25),
    ];

    if (hat === "santa") {
      parts.push(
        paintPart(new THREE.ConeGeometry(0.3, 0.55, 12), "#e63946", 0, 1.72, -0.04, -0.35),
        paintPart(new THREE.TorusGeometry(0.29, 0.07, 7, 16), "#ffffff", 0, 1.52, 0, Math.PI / 2 - 0.2),
        paintPart(new THREE.SphereGeometry(0.09, 8, 6), "#ffffff", 0, 1.93, -0.2),
      );
    } else if (hat === "beanie") {
      parts.push(
        paintPart(new THREE.SphereGeometry(0.34, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), scarf, 0, 1.36, 0),
        paintPart(new THREE.SphereGeometry(0.09, 8, 6), "#ffffff", 0, 1.72, 0),
      );
    } else if (hat === "sunhat") {
      parts.push(
        paintPart(new THREE.CylinderGeometry(0.55, 0.55, 0.04, 16), "#f2d16b", 0, 1.55, 0),
        paintPart(new THREE.CylinderGeometry(0.24, 0.28, 0.22, 12), "#f2d16b", 0, 1.67, 0),
        paintPart(new THREE.CylinderGeometry(0.285, 0.285, 0.06, 12), scarf, 0, 1.6, 0),
      );
    } else if (hat === "witch") {
      parts.push(
        paintPart(new THREE.CylinderGeometry(0.55, 0.55, 0.04, 16), "#4a2d6b", 0, 1.55, 0),
        paintPart(new THREE.ConeGeometry(0.28, 0.75, 12), "#4a2d6b", 0, 1.93, 0, 0, 0, 0.15),
      );
    }

    bodyGeo = mergeGeometries(parts, false)!;
    for (let i = 0; i < parts.length; i++) parts[i]!.dispose();
    bodyGeo.computeBoundingSphere();
    bodyGeoCache.set(key, bodyGeo);
  }
  return { mat: sharedPenguinMat, bodyGeo, flipperGeo: sharedFlipperGeo, footGeo: sharedFootGeo };
}

/** A small penguin with a scarf and a seasonal hat. Used for you and for visitors. */
export function makePenguin(theme: Theme, scarf: string): { root: THREE.Group; body: THREE.Group; flippers: THREE.Mesh[]; feet: THREE.Mesh[] } {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const { mat, bodyGeo, flipperGeo, footGeo } = getPenguinResources(theme.hat, scarf);
  const bodyMesh = new THREE.Mesh(bodyGeo, mat);
  bodyMesh.castShadow = true;

  const fL = new THREE.Mesh(flipperGeo, mat), fR = new THREE.Mesh(flipperGeo, mat);
  fL.position.set(-0.5, 0.7, 0);
  fR.position.set(0.5, 0.7, 0);
  fL.rotation.z = 0.35;
  fR.rotation.z = -0.35;

  const footL = new THREE.Mesh(footGeo, mat), footR = new THREE.Mesh(footGeo, mat);
  footL.position.set(-0.18, 0.05, 0.12);
  footR.position.set(0.18, 0.05, 0.12);

  body.add(bodyMesh, fL, fR);
  root.add(footL, footR);
  return { root, body, flippers: [fL, fR], feet: [footL, footR] };
}

/** Animates a penguin's waddle given how fast it's moving. */
export function waddle(p: ReturnType<typeof makePenguin>, t: number, moving: number, airborne: boolean) {
  const phase = t * 11;
  const s = Math.sin(phase);
  p.body.rotation.z = s * 0.13 * moving;
  p.body.position.y = Math.abs(s) * 0.06 * moving;
  const flap = airborne ? 0.9 : s * 0.35 * moving;
  p.flippers[0]!.rotation.z = 0.35 + flap;
  p.flippers[1]!.rotation.z = -0.35 - flap;
  p.feet[0]!.position.z = 0.12 + s * 0.12 * moving;
  p.feet[1]!.position.z = 0.12 - s * 0.12 * moving;
}

export function angleLerp(a: number, b: number, k: number) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}

/** Intersects a camera ray with the village terrain heightfield for tap-to-walk. */
export function raycastGround(ray: THREE.Ray, maxDist = 55): { x: number; z: number } | null {
  if (ray.direction.y >= -0.02) return null;
  let prevT = 0.5;
  let prevDiff = ray.origin.y + ray.direction.y * prevT - groundHeight(ray.origin.x + ray.direction.x * prevT, ray.origin.z + ray.direction.z * prevT);
  const step = 1.25;
  for (let t = step; t <= maxDist; t += step) {
    const x = ray.origin.x + ray.direction.x * t;
    const y = ray.origin.y + ray.direction.y * t;
    const z = ray.origin.z + ray.direction.z * t;
    const diff = y - groundHeight(x, z);
    if (diff <= 0 && prevDiff > 0) {
      let lo = prevT, hi = t;
      for (let i = 0; i < 6; i++) {
        const mid = (lo + hi) * 0.5;
        const mx = ray.origin.x + ray.direction.x * mid;
        const my = ray.origin.y + ray.direction.y * mid;
        const mz = ray.origin.z + ray.direction.z * mid;
        if (my - groundHeight(mx, mz) > 0) lo = mid;
        else hi = mid;
      }
      const hitT = (lo + hi) * 0.5;
      const hx = ray.origin.x + ray.direction.x * hitT;
      const hz = ray.origin.z + ray.direction.z * hitT;
      if (hx * hx + hz * hz > (WORLD_RADIUS + 4) * (WORLD_RADIUS + 4)) return null;
      return { x: hx, z: hz };
    }
    prevT = t;
    prevDiff = diff;
  }
  return null;
}

export class Controls {
  keys = new Set<string>();
  joy = { x: 0, y: 0, active: false };
  yaw = 0;
  pitch = 0.32;
  distance = 8;
  jumpRequested = false;
  private dragging: { id: number; x: number; y: number; startX: number; startY: number } | null = null;
  private joyId: number | null = null;
  private joyOrigin = { x: 0, y: 0 };
  private joyMoved = false;
  private pinch: { idA: number; idB: number; d: number } | null = null;
  private touches = new Map<number, { x: number; y: number; startX: number; startY: number; moved: boolean }>();
  private _intent = { x: 0, y: 0, run: false };
  /** Set when the last released pointer moved enough that release shouldn't count as a tap. */
  dragged = false;
  /** Per-pointer tap threshold (CSS px) before a press becomes a drag/joystick move. */
  private static readonly TAP_SLOP = 9;
  /** Max joystick travel radius (CSS px) and inner dead-zone fraction. */
  private static readonly JOY_MAX = 50;
  private static readonly JOY_DEAD = 0.16;

  constructor(private el: HTMLElement, private joyEl: HTMLElement, private joyKnob: HTMLElement) {
    el.style.touchAction = "none";
    window.addEventListener("keydown", (e) => {
      if ((e.target as HTMLElement)?.closest?.("input,textarea,dialog[open]")) return;
      this.keys.add(e.key.toLowerCase());
      if (e.key === " ") {
        this.jumpRequested = true;
        e.preventDefault();
      }
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener("blur", () => this.reset());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.reset();
    });
    el.addEventListener("pointerdown", (e) => this.down(e), { passive: true });
    window.addEventListener("pointermove", (e) => this.move(e), { passive: true });
    window.addEventListener("pointerup", (e) => this.up(e), { passive: true });
    window.addEventListener("pointercancel", (e) => this.up(e), { passive: true });
    el.addEventListener("wheel", (e) => {
      this.distance = Math.min(16, Math.max(3.5, this.distance * (1 + Math.sign(e.deltaY) * 0.1)));
      e.preventDefault();
    }, { passive: false });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    // Prevent Safari iOS gesture pinch-zoom on the 3D canvas.
    el.addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false } as AddEventListenerOptions);
    el.addEventListener("gesturechange", (e) => e.preventDefault(), { passive: false } as AddEventListenerOptions);
  }

  /** Clears all active keys, touches, joystick, and drag states (e.g. on blur/background/orientation). */
  reset() {
    this.keys.clear();
    this.touches.clear();
    this.dragging = null;
    this.pinch = null;
    this.joyId = null;
    this.joyMoved = false;
    this.joy.x = 0;
    this.joy.y = 0;
    this.joy.active = false;
    this.joyKnob.style.transform = "";
    this.joyEl.classList.remove("on");
  }

  private pairDist(idA: number, idB: number): number {
    const a = this.touches.get(idA);
    const b = this.touches.get(idB);
    if (!a || !b) return 0;
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  private clampJoyOrigin(x: number, y: number): { x: number; y: number } {
    const margin = 68;
    return {
      x: Math.max(margin, Math.min(window.innerWidth - margin, x)),
      y: Math.max(margin, Math.min(window.innerHeight - margin, y)),
    };
  }

  private down(e: PointerEvent) {
    this.dragged = false;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false });

    // Touch on the left zone prepares the floating virtual joystick (appears once thumb moves past tap slop
    // so tapping characters or ground on the left side never flashes the joystick).
    const leftCutoff = window.innerWidth * 0.44;
    if (e.pointerType === "touch" && e.clientX < leftCutoff && this.joyId === null && !this.pinch) {
      this.joyId = e.pointerId;
      this.joyMoved = false;
      this.joyOrigin = this.clampJoyOrigin(e.clientX, e.clientY);
      return;
    }

    // Pinch-to-zoom ONLY when two non-joystick touches are active (never hijacks multi-touch walk + look!).
    if (e.pointerType === "touch" && this.joyId === null && this.touches.size === 2) {
      const ids = [...this.touches.keys()];
      const d = this.pairDist(ids[0]!, ids[1]!);
      if (d > 10) {
        this.pinch = { idA: ids[0]!, idB: ids[1]!, d };
        this.dragging = null;
        this.dragged = true;
        for (const t of this.touches.values()) t.moved = true;
        return;
      }
    }

    if (!this.dragging) {
      this.dragging = { id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY };
    }
  }

  private move(e: PointerEvent) {
    const existing = this.touches.get(e.pointerId);
    if (existing) {
      existing.x = e.clientX;
      existing.y = e.clientY;
      if (!existing.moved && Math.hypot(e.clientX - existing.startX, e.clientY - existing.startY) > Controls.TAP_SLOP) {
        existing.moved = true;
      }
    }

    // Two-finger pinch zoom (only when joystick is not active)
    if (this.pinch && (e.pointerId === this.pinch.idA || e.pointerId === this.pinch.idB)) {
      const d = this.pairDist(this.pinch.idA, this.pinch.idB);
      if (d > 10) {
        this.distance = Math.min(16, Math.max(3.5, this.distance * (this.pinch.d / d)));
        this.pinch.d = d;
      }
      this.dragged = true;
      return;
    }

    // Left-thumb floating joystick
    if (e.pointerId === this.joyId) {
      const dx = e.clientX - this.joyOrigin.x;
      const dy = e.clientY - this.joyOrigin.y;
      const len = Math.hypot(dx, dy);
      if (!this.joyMoved) {
        if (len < Controls.TAP_SLOP) return;
        this.joyMoved = true;
        this.joy.active = true;
        this.joyEl.style.left = `${this.joyOrigin.x}px`;
        this.joyEl.style.top = `${this.joyOrigin.y}px`;
        this.joyEl.classList.add("on");
      }
      const max = Controls.JOY_MAX;
      const clamped = Math.min(len, max);
      const nx = len > 1e-4 ? dx / len : 0;
      const ny = len > 1e-4 ? dy / len : 0;
      const rawMag = clamped / max;
      // Smooth radial dead-zone with gentle low-speed precision curve for small thumbs.
      const dead = Controls.JOY_DEAD;
      const mag = rawMag <= dead ? 0 : Math.min(1, (rawMag - dead) / (1 - dead));
      const curved = mag * (0.45 + 0.55 * mag);
      this.joy.x = nx * curved;
      this.joy.y = ny * curved;
      this.joyKnob.style.transform = `translate3d(${nx * clamped}px, ${ny * clamped}px, 0)`;
      return;
    }

    // Right-thumb / mouse look-drag (works simultaneously with left-thumb joystick!)
    if (this.dragging && e.pointerId === this.dragging.id) {
      const dx = e.clientX - this.dragging.x;
      const dy = e.clientY - this.dragging.y;
      if (Math.hypot(e.clientX - this.dragging.startX, e.clientY - this.dragging.startY) > Controls.TAP_SLOP) {
        this.dragged = true;
      }
      const sens = e.pointerType === "touch" ? 0.0072 : 0.0065;
      this.yaw -= dx * sens;
      this.pitch = Math.min(1.2, Math.max(0.05, this.pitch + dy * 0.0042));
      this.dragging.x = e.clientX;
      this.dragging.y = e.clientY;
    }
  }

  private up(e: PointerEvent) {
    const info = this.touches.get(e.pointerId);
    // Expose whether THIS released pointer moved so canvas pointerup knows if it was a clean tap.
    this.dragged = Boolean(info?.moved || (e.pointerId === this.joyId && this.joyMoved) || this.pinch !== null);
    this.touches.delete(e.pointerId);

    if (this.pinch && (e.pointerId === this.pinch.idA || e.pointerId === this.pinch.idB)) {
      this.pinch = null;
      // Re-anchor remaining finger so camera doesn't jump if one finger lifts after pinch.
      const [remId, remPt] = this.touches.entries().next().value ?? [];
      if (remId !== undefined && remPt && remId !== this.joyId) {
        this.dragging = { id: remId, x: remPt.x, y: remPt.y, startX: remPt.startX, startY: remPt.startY };
      }
    }

    if (e.pointerId === this.joyId) {
      this.joyId = null;
      this.joyMoved = false;
      this.joy.x = 0;
      this.joy.y = 0;
      this.joy.active = false;
      this.joyKnob.style.transform = "";
      this.joyEl.classList.remove("on");
    }
    if (this.dragging?.id === e.pointerId) this.dragging = null;
  }

  /** Movement intent in camera space: x = right, y = forward. Reuses a scratch object. */
  intent(): { x: number; y: number; run: boolean } {
    let x = 0, y = 0;
    const k = this.keys;
    if (k.has("w") || k.has("arrowup")) y += 1;
    if (k.has("s") || k.has("arrowdown")) y -= 1;
    if (k.has("a") || k.has("arrowleft")) x -= 1;
    if (k.has("d") || k.has("arrowright")) x += 1;
    if (this.joy.active) {
      x += this.joy.x;
      y -= this.joy.y;
    }
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    this._intent.x = x;
    this._intent.y = y;
    this._intent.run = k.has("shift");
    return this._intent;
  }
}

export class Player {
  penguin: ReturnType<typeof makePenguin>;
  pos = new THREE.Vector3(0, 0, 11);
  vel = new THREE.Vector3();
  heading = Math.PI;
  speed = 0;
  private vy = 0;
  private airborne = false;

  // Tap-to-walk target + ground indicator ring for touch devices
  private walkTarget: THREE.Vector3 | null = null;
  private walkStuckTime = 0;
  private walkMarker: THREE.Mesh;

  // Reusable per-frame scratch state (zero allocations in update)
  private _look = new THREE.Vector3();
  private _dir = new THREE.Vector3();
  private _desired = new THREE.Vector3();
  private _showcaseTarget = new THREE.Vector3();
  private _hits: THREE.Intersection[] = [];
  private _lastRayX = NaN;
  private _lastRayY = NaN;
  private _lastRayZ = NaN;
  private _lastRayYaw = NaN;
  private _lastRayPitch = NaN;
  private _lastRayDist = NaN;
  private _cachedOccDist = 8;

  constructor(scene: THREE.Scene, theme: Theme, scarf: string) {
    this.penguin = makePenguin(theme, scarf);
    scene.add(this.penguin.root);

    const ringGeo = new THREE.RingGeometry(0.32, 0.52, 24);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: theme.accents[0] ?? "#ffd54a",
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.walkMarker = new THREE.Mesh(ringGeo, ringMat);
    this.walkMarker.visible = false;
    scene.add(this.walkMarker);
  }

  /** Walk smoothly to a tapped ground point (cancelled automatically on manual joystick/key input). */
  setWalkTarget(x: number, z: number) {
    const r = Math.hypot(x, z);
    const maxR = WORLD_RADIUS - 1;
    if (r > maxR) {
      x = (x / r) * maxR;
      z = (z / r) * maxR;
    }
    const y = groundHeight(x, z);
    if (!this.walkTarget) this.walkTarget = new THREE.Vector3();
    this.walkTarget.set(x, y, z);
    this.walkStuckTime = 0;
    this.walkMarker.position.set(x, y + 0.06, z);
    this.walkMarker.visible = true;
  }

  clearWalkTarget() {
    this.walkTarget = null;
    this.walkStuckTime = 0;
    this.walkMarker.visible = false;
  }

  /** Something worth looking at for a moment (e.g. a drawing that just arrived). */
  showcase: { target: THREE.Vector3; height: number; until: number } | null = null;
  private ray = new THREE.Raycaster();
  occluders: THREE.Object3D[] = [];

  update(dt: number, t: number, controls: Controls, colliders: Collider[], camera: THREE.PerspectiveCamera, allowInput = true) {
    let ix = 0, iy = 0, run = false;
    if (allowInput) {
      const intent = controls.intent();
      ix = intent.x;
      iy = intent.y;
      run = intent.run;
      if (ix * ix + iy * iy > 0.0025) {
        this.clearWalkTarget();
      }
    } else if (this.walkTarget) {
      this.clearWalkTarget();
    }
    const max = run ? 7.5 : 4.6;
    const sinY = Math.sin(controls.yaw), cosY = Math.cos(controls.yaw);
    const fwdX = -sinY, fwdZ = -cosY;
    const rightX = -fwdZ, rightZ = fwdX;
    let targetX = (fwdX * iy + rightX * ix) * max;
    let targetZ = (fwdZ * iy + rightZ * ix) * max;

    if (allowInput && this.walkTarget) {
      const dx = this.walkTarget.x - this.pos.x;
      const dz = this.walkTarget.z - this.pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.65) {
        this.clearWalkTarget();
      } else {
        const sp = Math.min(max, Math.max(2.2, dist * 2.2));
        targetX = (dx / dist) * sp;
        targetZ = (dz / dist) * sp;
        const pulse = 0.85 + Math.sin(t * 7) * 0.18;
        this.walkMarker.scale.setScalar(pulse);
      }
    }

    const prevX = this.pos.x, prevZ = this.pos.z;
    const blend = Math.min(1, dt * 10);
    this.vel.x += (targetX - this.vel.x) * blend;
    this.vel.z += (targetZ - this.vel.z) * blend;
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    this.speed = Math.hypot(this.vel.x, this.vel.z);
    if (this.speed > 0.3) this.heading = angleLerp(this.heading, Math.atan2(this.vel.x, this.vel.z), Math.min(1, dt * 12));

    // Collide with props and the edge of the world (squared-distance fast reject).
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i]!;
      const dx = this.pos.x - c.x, dz = this.pos.z - c.z;
      const min = c.r + 0.45;
      const d2 = dx * dx + dz * dz;
      if (d2 < min * min && d2 > 1e-8) {
        const inv = min / Math.sqrt(d2);
        this.pos.x = c.x + dx * inv;
        this.pos.z = c.z + dz * inv;
      }
    }
    const r2 = this.pos.x * this.pos.x + this.pos.z * this.pos.z;
    if (r2 > WORLD_RADIUS * WORLD_RADIUS) {
      const s = WORLD_RADIUS / Math.sqrt(r2);
      this.pos.x *= s;
      this.pos.z *= s;
    }

    // Cancel tap-to-walk if blocked against a prop for > 0.6s.
    if (this.walkTarget) {
      const movedDist = Math.hypot(this.pos.x - prevX, this.pos.z - prevZ);
      if (movedDist < dt * 0.6) {
        this.walkStuckTime += dt;
        if (this.walkStuckTime > 0.6) this.clearWalkTarget();
      } else {
        this.walkStuckTime = 0;
      }
    }

    const floor = groundHeight(this.pos.x, this.pos.z);
    if (allowInput && controls.jumpRequested && !this.airborne) {
      this.vy = 6.5;
      this.airborne = true;
    }
    if (allowInput) controls.jumpRequested = false;
    this.vy -= 18 * dt;
    this.pos.y += this.vy * dt;
    if (this.pos.y <= floor) {
      this.pos.y = floor;
      this.vy = 0;
      this.airborne = false;
    }

    const root = this.penguin.root;
    root.position.copy(this.pos);
    root.rotation.y = this.heading;
    waddle(this.penguin, t, Math.min(1, this.speed / 4), this.airborne);

    // Third-person orbit camera.
    const look = this._look.set(this.pos.x, this.pos.y + 1.1, this.pos.z);
    let d = controls.distance;
    if (this.showcase && performance.now() < this.showcase.until && this.speed < 0.5) {
      const s = this.showcase;
      this._showcaseTarget.set(s.target.x, s.target.y + s.height * 0.5, s.target.z);
      look.lerp(this._showcaseTarget, 0.6);
      d += 1.5;
    } else {
      this.showcase = null;
    }

    const cosP = Math.cos(controls.pitch), sinP = Math.sin(controls.pitch);
    const dirX = sinY * cosP, dirY = sinP, dirZ = cosY * cosP;

    // Pull the camera in if something solid is in the way; skip raycast when stationary.
    const moved =
      Math.abs(look.x - this._lastRayX) > 0.01 ||
      Math.abs(look.y - this._lastRayY) > 0.01 ||
      Math.abs(look.z - this._lastRayZ) > 0.01 ||
      Math.abs(controls.yaw - this._lastRayYaw) > 0.002 ||
      Math.abs(controls.pitch - this._lastRayPitch) > 0.002 ||
      Math.abs(d - this._lastRayDist) > 0.01;
    if (moved) {
      this._dir.set(dirX, dirY, dirZ);
      this.ray.set(look, this._dir);
      this.ray.far = d;
      this.ray.camera = camera;
      this._hits.length = 0;
      this.ray.intersectObjects(this.occluders, false, this._hits);
      const hit = this._hits[0];
      this._cachedOccDist = hit ? Math.max(1.6, hit.distance - 0.4) : d;
      this._lastRayX = look.x;
      this._lastRayY = look.y;
      this._lastRayZ = look.z;
      this._lastRayYaw = controls.yaw;
      this._lastRayPitch = controls.pitch;
      this._lastRayDist = d;
    }
    const camD = Math.min(d, this._cachedOccDist);
    const desired = this._desired.set(look.x + dirX * camD, look.y + dirY * camD, look.z + dirZ * camD);
    desired.y = Math.max(desired.y, groundHeight(desired.x, desired.z) + 0.6);
    camera.position.lerp(desired, 1 - Math.exp(-dt * 10));
    camera.lookAt(look);
  }
}
