import * as THREE from "three";
import type { Theme } from "./theme.ts";
import { groundHeight, WORLD_RADIUS, type Collider } from "./world.ts";

/** A small penguin with a scarf and a seasonal hat. Used for you and for visitors. */
export function makePenguin(theme: Theme, scarf: string): { root: THREE.Group; body: THREE.Group; flippers: THREE.Mesh[]; feet: THREE.Mesh[] } {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const std = (color: string, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...extra });
  const black = std("#23263a"), white = std("#fbfbff"), orange = std("#ff9f1c");

  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.5, 24, 16), black);
  torso.scale.set(1, 1.15, 0.95);
  torso.position.y = 0.62;
  const belly = new THREE.Mesh(new THREE.SphereGeometry(0.42, 24, 16), white);
  belly.scale.set(0.9, 1.05, 0.7);
  belly.position.set(0, 0.58, 0.2);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.36, 24, 16), black);
  head.position.y = 1.28;
  const face = new THREE.Mesh(new THREE.SphereGeometry(0.29, 20, 14), white);
  face.scale.set(1, 0.85, 0.6);
  face.position.set(0, 1.25, 0.17);
  const eyeGeo = new THREE.SphereGeometry(0.055, 10, 8);
  const eyeL = new THREE.Mesh(eyeGeo, black), eyeR = new THREE.Mesh(eyeGeo, black);
  eyeL.position.set(-0.11, 1.32, 0.33);
  eyeR.position.set(0.11, 1.32, 0.33);
  const shine = new THREE.SphereGeometry(0.018, 6, 6);
  const sL = new THREE.Mesh(shine, white), sR = new THREE.Mesh(shine, white);
  sL.position.set(-0.095, 1.345, 0.38);
  sR.position.set(0.125, 1.345, 0.38);
  const beak = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.18, 8), orange);
  beak.rotation.x = Math.PI / 2;
  beak.position.set(0, 1.22, 0.42);
  const cheekGeo = new THREE.SphereGeometry(0.05, 8, 6);
  const cheekMat = std("#ff9fb2");
  const cL = new THREE.Mesh(cheekGeo, cheekMat), cR = new THREE.Mesh(cheekGeo, cheekMat);
  cL.position.set(-0.19, 1.2, 0.3);
  cR.position.set(0.19, 1.2, 0.3);
  cL.scale.z = cR.scale.z = 0.4;

  const scarfMat = std(scarf);
  const scarfRing = new THREE.Mesh(new THREE.TorusGeometry(0.33, 0.08, 8, 20), scarfMat);
  scarfRing.rotation.x = Math.PI / 2;
  scarfRing.position.y = 1.0;
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.35, 0.06), scarfMat);
  tail.position.set(0.18, 0.82, 0.3);
  tail.rotation.z = 0.25;

  const flipperGeo = new THREE.SphereGeometry(0.2, 12, 8);
  flipperGeo.scale(0.35, 1, 0.6);
  const fL = new THREE.Mesh(flipperGeo, black), fR = new THREE.Mesh(flipperGeo, black);
  fL.position.set(-0.5, 0.7, 0);
  fR.position.set(0.5, 0.7, 0);
  fL.rotation.z = 0.35;
  fR.rotation.z = -0.35;
  const footGeo = new THREE.SphereGeometry(0.13, 10, 6);
  footGeo.scale(1, 0.4, 1.5);
  const footL = new THREE.Mesh(footGeo, orange), footR = new THREE.Mesh(footGeo, orange);
  footL.position.set(-0.18, 0.05, 0.12);
  footR.position.set(0.18, 0.05, 0.12);

  body.add(torso, belly, head, face, eyeL, eyeR, sL, sR, beak, cL, cR, scarfRing, tail, fL, fR);
  root.add(footL, footR);

  if (theme.hat === "santa") {
    const red = std("#e63946"), fluff = std("#ffffff", { roughness: 0.95 });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.3, 0.55, 16), red);
    cone.position.set(0, 1.72, -0.04);
    cone.rotation.x = -0.35;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.29, 0.07, 8, 20), fluff);
    rim.rotation.x = Math.PI / 2 - 0.2;
    rim.position.set(0, 1.52, 0.0);
    const pom = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), fluff);
    pom.position.set(0, 1.93, -0.2);
    body.add(cone, rim, pom);
  } else if (theme.hat === "beanie") {
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.34, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), scarfMat);
    cap.position.y = 1.36;
    const pom = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), std("#ffffff"));
    pom.position.y = 1.72;
    body.add(cap, pom);
  } else if (theme.hat === "sunhat") {
    const straw = std("#f2d16b");
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.04, 20), straw);
    brim.position.y = 1.55;
    const top = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.22, 16), straw);
    top.position.y = 1.67;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.285, 0.285, 0.06, 16), scarfMat);
    band.position.y = 1.6;
    body.add(brim, top, band);
  } else if (theme.hat === "witch") {
    const purple = std("#4a2d6b");
    const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.04, 20), purple);
    brim.position.y = 1.55;
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.75, 16), purple);
    cone.position.y = 1.93;
    cone.rotation.z = 0.15;
    body.add(brim, cone);
  }

  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.castShadow = true;
  });
  return { root, body, flippers: [fL, fR], feet: [footL, footR] };
}

/** Animates a penguin's waddle given how fast it's moving. */
export function waddle(p: ReturnType<typeof makePenguin>, t: number, moving: number, airborne: boolean) {
  const phase = t * 11;
  p.body.rotation.z = Math.sin(phase) * 0.13 * moving;
  p.body.position.y = Math.abs(Math.sin(phase)) * 0.06 * moving;
  p.flippers[0]!.rotation.z = 0.35 + (airborne ? 0.9 : Math.sin(phase) * 0.35 * moving);
  p.flippers[1]!.rotation.z = -0.35 - (airborne ? 0.9 : Math.sin(phase) * 0.35 * moving);
  p.feet[0]!.position.z = 0.12 + Math.sin(phase) * 0.12 * moving;
  p.feet[1]!.position.z = 0.12 - Math.sin(phase) * 0.12 * moving;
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
    el.addEventListener("pointerdown", (e) => this.down(e));
    window.addEventListener("pointermove", (e) => this.move(e));
    window.addEventListener("pointerup", (e) => this.up(e));
    window.addEventListener("pointercancel", (e) => this.up(e));
    el.addEventListener("wheel", (e) => {
      this.distance = Math.min(16, Math.max(3.5, this.distance * (1 + Math.sign(e.deltaY) * 0.1)));
      e.preventDefault();
    }, { passive: false });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  private down(e: PointerEvent) {
    this.dragged = false;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.touches.size === 2) {
      const [a, b] = [...this.touches.values()];
      this.pinch = { d: Math.hypot(a!.x - b!.x, a!.y - b!.y) };
    }
    // Touch on the left third starts the joystick.
    if (e.pointerType === "touch" && e.clientX < window.innerWidth * 0.42 && this.joyId === null) {
      this.joyId = e.pointerId;
      this.joyOrigin = { x: e.clientX, y: e.clientY };
      this.joy.active = true;
      this.joyEl.style.left = `${e.clientX}px`;
      this.joyEl.style.top = `${e.clientY}px`;
      this.joyEl.classList.add("on");
      return;
    }
    if (!this.dragging) this.dragging = { id: e.pointerId, x: e.clientX, y: e.clientY };
  }

  private move(e: PointerEvent) {
    if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pinch && this.touches.size === 2) {
      const [a, b] = [...this.touches.values()];
      const d = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      this.distance = Math.min(16, Math.max(3.5, this.distance * (this.pinch.d / d)));
      this.pinch.d = d;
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
      this.joy = { x: 0, y: 0, active: false };
      this.joyKnob.style.transform = "";
      this.joyEl.classList.remove("on");
    }
    if (this.dragging?.id === e.pointerId) this.dragging = null;
  }

  /** Movement intent in camera space: x = right, y = forward. */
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
    return { x, y, run: k.has("shift") };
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

  constructor(scene: THREE.Scene, theme: Theme, scarf: string) {
    this.penguin = makePenguin(theme, scarf);
    scene.add(this.penguin.root);
  }

  /** Something worth looking at for a moment (e.g. a drawing that just arrived). */
  showcase: { target: THREE.Vector3; height: number; until: number } | null = null;
  private ray = new THREE.Raycaster();
  occluders: THREE.Object3D[] = [];

  update(dt: number, t: number, controls: Controls, colliders: Collider[], camera: THREE.PerspectiveCamera) {
    const intent = controls.intent();
    const max = intent.run ? 7.5 : 4.6;
    const fwd = new THREE.Vector3(-Math.sin(controls.yaw), 0, -Math.cos(controls.yaw));
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const wish = fwd.multiplyScalar(intent.y).add(right.multiplyScalar(intent.x));
    const target = wish.multiplyScalar(max);
    this.vel.x += (target.x - this.vel.x) * Math.min(1, dt * 10);
    this.vel.z += (target.z - this.vel.z) * Math.min(1, dt * 10);
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    this.speed = Math.hypot(this.vel.x, this.vel.z);
    if (this.speed > 0.3) this.heading = angleLerp(this.heading, Math.atan2(this.vel.x, this.vel.z), Math.min(1, dt * 12));

    // Collide with props and the edge of the world.
    for (const c of colliders) {
      const dx = this.pos.x - c.x, dz = this.pos.z - c.z;
      const d = Math.hypot(dx, dz), min = c.r + 0.45;
      if (d < min && d > 1e-4) {
        this.pos.x = c.x + (dx / d) * min;
        this.pos.z = c.z + (dz / d) * min;
      }
    }
    const r = Math.hypot(this.pos.x, this.pos.z);
    if (r > WORLD_RADIUS) {
      this.pos.x *= WORLD_RADIUS / r;
      this.pos.z *= WORLD_RADIUS / r;
    }

    const floor = groundHeight(this.pos.x, this.pos.z);
    if (controls.jumpRequested && !this.airborne) {
      this.vy = 6.5;
      this.airborne = true;
    }
    controls.jumpRequested = false;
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
    const look = this.pos.clone().add(new THREE.Vector3(0, 1.1, 0));
    let d = controls.distance;
    if (this.showcase && performance.now() < this.showcase.until && this.speed < 0.5) {
      const s = this.showcase;
      look.lerp(s.target.clone().add(new THREE.Vector3(0, s.height * 0.5, 0)), 0.6);
      d += 1.5;
    } else {
      this.showcase = null;
    }
    // Pull the camera in if something solid is in the way.
    const dir = new THREE.Vector3(
      Math.sin(controls.yaw) * Math.cos(controls.pitch),
      Math.sin(controls.pitch),
      Math.cos(controls.yaw) * Math.cos(controls.pitch),
    );
    this.ray.set(look, dir);
    this.ray.far = d;
    this.ray.camera = camera;
    this.ray.params.Points.threshold = 0.01;
    const hit = this.ray.intersectObjects(this.occluders, true)[0];
    if (hit) d = Math.max(1.6, hit.distance - 0.4);
    const desired = new THREE.Vector3(
      look.x + Math.sin(controls.yaw) * Math.cos(controls.pitch) * d,
      look.y + Math.sin(controls.pitch) * d,
      look.z + Math.cos(controls.yaw) * Math.cos(controls.pitch) * d,
    );
    desired.y = Math.max(desired.y, groundHeight(desired.x, desired.z) + 0.6);
    camera.position.lerp(desired, 1 - Math.exp(-dt * 10));
    camera.lookAt(look);
  }
}
