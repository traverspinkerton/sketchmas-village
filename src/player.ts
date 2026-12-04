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

export class Controls {
  keys = new Set<string>();
  joy = { x: 0, y: 0, active: false };
  yaw = 0;
  pitch = 0.32;
  distance = 8;
  jumpRequested = false;
  private dragging: { id: number; x: number; y: number } | null = null;
  private joyId: number | null = null;
  private joyOrigin = { x: 0, y: 0 };
  private pinch: { d: number } | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  private _intent = { x: 0, y: 0, run: false };
  /** Set when the pointer moved enough that a release shouldn't count as a tap. */
  dragged = false;

  constructor(private el: HTMLElement, private joyEl: HTMLElement, private joyKnob: HTMLElement) {
    window.addEventListener("keydown", (e) => {
      if ((e.target as HTMLElement)?.closest?.("input,textarea,dialog[open]")) return;
      this.keys.add(e.key.toLowerCase());
      if (e.key === " ") {
        this.jumpRequested = true;
        e.preventDefault();
      }
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener("blur", () => this.keys.clear());
    el.addEventListener("pointerdown", (e) => this.down(e), { passive: true });
    window.addEventListener("pointermove", (e) => this.move(e), { passive: true });
    window.addEventListener("pointerup", (e) => this.up(e), { passive: true });
    window.addEventListener("pointercancel", (e) => this.up(e), { passive: true });
    el.addEventListener("wheel", (e) => {
      this.distance = Math.min(16, Math.max(3.5, this.distance * (1 + Math.sign(e.deltaY) * 0.1)));
      e.preventDefault();
    }, { passive: false });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  private pinchDist(): number {
    let ax = 0, ay = 0, bx = 0, by = 0, idx = 0;
    for (const pt of this.touches.values()) {
      if (idx === 0) { ax = pt.x; ay = pt.y; }
      else { bx = pt.x; by = pt.y; break; }
      idx++;
    }
    return Math.hypot(ax - bx, ay - by);
  }

  private down(e: PointerEvent) {
    this.dragged = false;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.touches.size === 2) {
      this.pinch = { d: this.pinchDist() };
    }
    // Touch on the left third starts the joystick.
    if (e.pointerType === "touch" && e.clientX < window.innerWidth * 0.42 && this.joyId === null) {
      this.joyId = e.pointerId;
      this.joyOrigin.x = e.clientX;
      this.joyOrigin.y = e.clientY;
      this.joy.active = true;
      this.joyEl.style.left = `${e.clientX}px`;
      this.joyEl.style.top = `${e.clientY}px`;
      this.joyEl.classList.add("on");
      return;
    }
    if (!this.dragging) this.dragging = { id: e.pointerId, x: e.clientX, y: e.clientY };
  }

  private move(e: PointerEvent) {
    const existing = this.touches.get(e.pointerId);
    if (existing) {
      existing.x = e.clientX;
      existing.y = e.clientY;
    }
    if (this.pinch && this.touches.size === 2) {
      const d = this.pinchDist();
      if (d > 1) {
        this.distance = Math.min(16, Math.max(3.5, this.distance * (this.pinch.d / d)));
        this.pinch.d = d;
      }
      return;
    }
    if (e.pointerId === this.joyId) {
      const dx = e.clientX - this.joyOrigin.x, dy = e.clientY - this.joyOrigin.y;
      const len = Math.hypot(dx, dy), max = 46;
      const k = len > max ? max / len : 1;
      this.joy.x = (dx * k) / max;
      this.joy.y = (dy * k) / max;
      this.joyKnob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
      return;
    }
    if (this.dragging && e.pointerId === this.dragging.id) {
      const dx = e.clientX - this.dragging.x, dy = e.clientY - this.dragging.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) this.dragged = true;
      this.yaw -= dx * 0.0065;
      this.pitch = Math.min(1.2, Math.max(0.05, this.pitch + dy * 0.004));
      this.dragging.x = e.clientX;
      this.dragging.y = e.clientY;
    }
  }

  private up(e: PointerEvent) {
    this.touches.delete(e.pointerId);
    if (this.touches.size < 2) this.pinch = null;
    if (e.pointerId === this.joyId) {
      this.joyId = null;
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
    }
    const max = run ? 7.5 : 4.6;
    const sinY = Math.sin(controls.yaw), cosY = Math.cos(controls.yaw);
    const fwdX = -sinY, fwdZ = -cosY;
    const rightX = -fwdZ, rightZ = fwdX;
    const targetX = (fwdX * iy + rightX * ix) * max;
    const targetZ = (fwdZ * iy + rightZ * ix) * max;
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
