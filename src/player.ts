import * as THREE from "three";
import { PLAYER_RADIUS, WalkRoute, type Waypoint } from "./walk-route.ts";
import type { Theme } from "./theme.ts";
import { groundHeight, WORLD_RADIUS, type Collider } from "./world.ts";
import {
  makeCharacter,
  makePenguin,
  waddle,
  type CharacterModel,
} from "./characters.ts";
import { DEFAULT_CHARACTER_ID, sanitizeCharacterId, type CharacterId } from "./shared.ts";

export { makeCharacter, makePenguin, waddle, type CharacterModel };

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
  photoMode = false;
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
      if ((e.target as HTMLElement)?.closest?.("input,textarea,select,dialog[open],[contenteditable=true]")) return;
      if (this.photoMode || e.ctrlKey || e.metaKey || e.altKey) return;
      this.keys.add(e.key.toLowerCase());
      if (e.key === " ") {
        if (!e.repeat) this.jumpRequested = true;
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
    // Resolve drag vs tap before the canvas handles the same pointerup.
    window.addEventListener("pointerup", (e) => this.up(e), { capture: true, passive: true });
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
    this.jumpRequested = false;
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
    if (e.button !== 0) return;
    this.dragged = false;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false });

    // Touch on the left zone prepares the floating virtual joystick (appears once thumb moves past tap slop
    // so tapping characters or ground on the left side never flashes the joystick).
    const leftCutoff = window.innerWidth * 0.44;
    if (!this.photoMode && e.pointerType === "touch" && e.clientX < leftCutoff && this.joyId === null && !this.pinch) {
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
      // The visual stick is inset from the screen edge but input stays relative
      // to the finger, even for a start right at the bottom of a phone.
      const dx = e.clientX - existing!.startX;
      const dy = e.clientY - existing!.startY;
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
    this.dragged = Boolean(!info || info.moved || (e.pointerId === this.joyId && this.joyMoved) || this.pinch !== null);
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
    this._intent.run = k.has("shift") || (this.joy.active && len >= 0.95);
    return this._intent;
  }
}

export class Player {
  penguin: CharacterModel;
  character: CharacterId;
  scarf: string;
  private scene: THREE.Scene;
  private theme: Theme;
  pos = new THREE.Vector3(0, 0, 11);
  vel = new THREE.Vector3();
  heading = 0;
  speed = 0;
  private vy = 0;
  private airborne = false;
  private jumpBuffer = 0;
  private greetingHeading: number | null = null;
  private steps = 0;
  get inAir() { return this.airborne; }
  get stepCount() { return this.steps; }
  get walkingToTarget() { return this.walkTarget !== null; }

  /** Smile and wave toward a friend, or back toward the camera. */
  greet(target?: THREE.Vector3) {
    this.penguin.motion.greeting = 1;
    this.greetingHeading = target ? Math.atan2(target.x - this.pos.x, target.z - this.pos.z) : null;
  }

  // Tap-to-walk target + ground indicator ring for touch devices
  private walkTarget: THREE.Vector3 | null = null;
  private walkStuckTime = 0;
  private navigator?: WalkRoute;
  private route: Waypoint[] | null = null;
  private stop = 0;
  private walkMarker: THREE.Mesh;

  // Reusable per-frame scratch state (zero allocations in update)
  private _look = new THREE.Vector3();
  private _desired = new THREE.Vector3();
  private _showcaseTarget = new THREE.Vector3();
  private _lastRayX = NaN;
  private _lastRayY = NaN;
  private _lastRayZ = NaN;
  private _lastRayYaw = NaN;
  private _lastRayPitch = NaN;
  private _lastRayDist = NaN;
  private _cachedOccDist = 8;

  constructor(scene: THREE.Scene, theme: Theme, scarf: string, character: CharacterId = DEFAULT_CHARACTER_ID) {
    this.scene = scene;
    this.theme = theme;
    this.character = sanitizeCharacterId(character);
    this.scarf = scarf;
    this.penguin = makeCharacter(this.character, theme, scarf);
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

  /** Swaps the player's 3D character model and/or scarf color live in the scene. */
  setAppearance(nextCharacter: CharacterId, nextScarf = this.scarf) {
    const id = sanitizeCharacterId(nextCharacter);
    if (id === this.character && nextScarf === this.scarf) return;
    this.scene.remove(this.penguin.root);
    this.character = id;
    this.scarf = nextScarf;
    this.penguin = makeCharacter(id, this.theme, nextScarf);
    this.penguin.root.position.copy(this.pos);
    this.penguin.root.rotation.y = this.heading;
    this.scene.add(this.penguin.root);
    this.greet();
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
    this.route = null;
    this.stop = 0;
    this.walkStuckTime = 0;
    this.walkMarker.position.set(x, y + 0.06, z);
    this.walkMarker.visible = true;
  }

  clearWalkTarget() {
    this.walkTarget = null;
    this.route = null;
    this.walkStuckTime = 0;
    this.walkMarker.visible = false;
  }

  /** Something worth looking at for a moment (e.g. a drawing that just arrived). */
  showcase: { target: THREE.Vector3; height: number; until: number } | null = null;
  occluders: THREE.Object3D[] = [];

  update(
    dt: number,
    t: number,
    controls: Controls,
    colliders: Collider[],
    camera: THREE.PerspectiveCamera,
    allowInput = true,
    now = performance.now(),
  ) {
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
      if (!this.route) {
        this.navigator ??= new WalkRoute(colliders);
        this.route = this.navigator.find(this.pos, this.walkTarget);
        const end = this.route.at(-1);
        if (end) this.walkMarker.position.set(end.x, groundHeight(end.x, end.z) + 0.065, end.z);
      }
      const point = this.route[this.stop];
      if (!point) this.clearWalkTarget();
      else {
        const dx = point.x - this.pos.x, dz = point.z - this.pos.z;
        const dist = Math.hypot(dx, dz);
        const last = this.stop === this.route.length - 1;
        if (dist < 0.32) {
          if (last) this.clearWalkTarget();
          else this.stop++;
        } else {
          const sp = Math.min(6.8, Math.max(1.5, dist * (last ? 3.8 : 6)));
          targetX = (dx / dist) * sp;
          targetZ = (dz / dist) * sp;
          this.walkMarker.scale.setScalar(0.85 + Math.sin(t * 7) * 0.18);
        }
      }
    }

    const prevX = this.pos.x, prevZ = this.pos.z;
    const braking = targetX === 0 && targetZ === 0;
    const blend = 1 - Math.exp(-dt * (braking ? 18 : this.airborne ? 8 : 13));
    this.vel.x += (targetX - this.vel.x) * blend;
    this.vel.z += (targetZ - this.vel.z) * blend;
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;

    // Collide with props and the edge of the world (squared-distance fast reject).
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i]!;
      const dx = this.pos.x - c.x, dz = this.pos.z - c.z;
      const min = c.r + PLAYER_RADIUS;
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

    // Animate the distance actually covered so feet settle against a wall.
    const movedDist = Math.hypot(this.pos.x - prevX, this.pos.z - prevZ);
    this.speed = dt > 0 ? Math.min(max + 2.2, movedDist / dt) : 0;
    const motion = this.penguin.motion;
    let desiredHeading = this.heading;
    if (this.speed > 0.3) desiredHeading = Math.atan2(this.vel.x, this.vel.z);
    else if (motion.greeting > 0) desiredHeading = this.greetingHeading ?? controls.yaw;
    const turn = angleLerp(this.heading, desiredHeading, 1) - this.heading;
    this.heading += turn * (1 - Math.exp(-dt * 13));
    const bank = Math.max(-0.22, Math.min(0.22, -turn * this.speed * 0.1));
    motion.banking += (bank - motion.banking) * (1 - Math.exp(-dt * 9));

    // Cancel tap-to-walk if blocked against a prop for > 0.6s.
    if (this.walkTarget) {
      if (movedDist < dt * 0.6) {
        this.walkStuckTime += dt;
        if (this.walkStuckTime > 0.6) this.clearWalkTarget();
      } else {
        this.walkStuckTime = 0;
      }
    }

    const floor = groundHeight(this.pos.x, this.pos.z);
    // Accept an early tap just before landing, never queue one through a menu.
    this.jumpBuffer = allowInput ? (controls.jumpRequested ? 0.13 : Math.max(0, this.jumpBuffer - dt)) : 0;
    controls.jumpRequested = false;
    if (this.jumpBuffer > 0 && !this.airborne) {
      this.jumpBuffer = 0;
      this.vy = 6.5;
      this.airborne = true;
    }
    // Integrate gravity analytically so jump height is stable at 30 and 120 Hz.
    this.pos.y += this.vy * dt - 9 * dt * dt;
    this.vy -= 18 * dt;
    if (!this.airborne || this.pos.y <= floor) {
      this.pos.y = floor;
      this.vy = 0;
      this.airborne = false;
    }

    const root = this.penguin.root;
    root.position.copy(this.pos);
    root.rotation.y = this.heading;
    const previousSteps = motion.steps;
    waddle(this.penguin, t, this.speed / 4.6, this.airborne, dt);
    if (controls.photoMode) this.penguin.eyes.scale.y = 1;
    this.steps += motion.steps - previousSteps;

    // Third-person orbit camera.
    // Keep the horizon calm through jumps. The avatar rises within the frame.
    const look = this._look.set(this.pos.x, floor + (this.pos.y - floor) * 0.43 + 1.1, this.pos.z);
    let d = controls.distance;
    if (this.showcase && now < this.showcase.until && this.speed < 0.5) {
      const s = this.showcase;
      // Their big moment: come in close, with you peeking in from the side.
      this._showcaseTarget.set(s.target.x, s.target.y + s.height * 0.55, s.target.z);
      look.lerp(this._showcaseTarget, 0.9);
      d = 2.1 + s.height * 1.65;
    } else {
      this.showcase = null;
    }

    const cosP = Math.cos(controls.pitch), sinP = Math.sin(controls.pitch);
    const dirX = sinY * cosP, dirY = sinP, dirZ = cosY * cosP;

    // Pull the camera in if a solid structure/tree is in the way; analytical ray-vs-cylinder
    // replaces expensive triangle raycasts against merged/instanced village meshes.
    const moved =
      Math.abs(look.x - this._lastRayX) > 0.01 ||
      Math.abs(look.y - this._lastRayY) > 0.01 ||
      Math.abs(look.z - this._lastRayZ) > 0.01 ||
      Math.abs(controls.yaw - this._lastRayYaw) > 0.002 ||
      Math.abs(controls.pitch - this._lastRayPitch) > 0.002 ||
      Math.abs(d - this._lastRayDist) > 0.01;
    if (moved) {
      let bestT = d;
      const a = dirX * dirX + dirZ * dirZ;
      if (a > 1e-8) {
        const invA = 1 / a;
        const ox0 = look.x, oy0 = look.y, oz0 = look.z;
        for (let i = 0; i < colliders.length; i++) {
          const c = colliders[i]!;
          const ch = c.h;
          if (!ch) continue;
          const ox = ox0 - c.x;
          const oz = oz0 - c.z;
          const r = c.r;
          const b = ox * dirX + oz * dirZ;
          // Cylinder center is behind ray origin and outside radius
          const cc = ox * ox + oz * oz - r * r;
          if (b >= 0 && cc > 0) continue;
          const disc = b * b - a * cc;
          if (disc < 0) continue;
          const tHit = (-b - Math.sqrt(disc)) * invA;
          if (tHit > 0.05 && tHit < bestT) {
            const hy = oy0 + dirY * tHit;
            const cy = c.y ?? 0;
            if (hy >= cy && hy <= cy + ch) bestT = tHit;
          }
        }
      }
      this._cachedOccDist = bestT < d ? Math.max(1.6, bestT - 0.4) : d;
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
