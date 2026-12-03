import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { imageUrl, type Creation } from "./shared.ts";
import { cutoutTexture, inflate } from "./inflate.ts";
import { angleLerp } from "./player.ts";
import { glowTexture, groundHeight, POND, RING_RADIUS, WORLD_RADIUS, type Collider } from "./world.ts";

/** Brings drawings to life: builds their puffy meshes and moves them around. */

interface Creature {
  data: Creation;
  root: THREE.Group;
  pivot: THREE.Group;
  mesh: THREE.Mesh | null;
  tag: CSS2DObject;
  bubble: HTMLElement;
  home: THREE.Vector3;
  target: THREE.Vector3;
  heading: number;
  wait: number;
  phase: number;
  spawnT: number;
  hopT: number;
  reactT: number;
  greetedAt: number;
  bubbleUntil: number;
  speed: number;
  orbit: number;
}

const FORWARD_OFFSET = { front: 0, right: -Math.PI / 2, left: Math.PI / 2 } as const;

function rand(min: number, max: number) {
  return min + Math.random() * (max - min);
}

function blockedPoint(x: number, z: number, colliders: Collider[]) {
  if (Math.hypot(x, z) > WORLD_RADIUS - 2) return true;
  if (Math.hypot(x - POND.x, z - POND.z) < POND.r) return true;
  return colliders.some((c) => Math.hypot(c.x - x, c.z - z) < c.r + 0.8);
}

export class Creatures {
  list = new Map<string, Creature>();
  private sparkles: Array<{ points: THREE.Points; vel: Float32Array; life: number }> = [];

  constructor(
    private scene: THREE.Scene,
    private world: string,
    private colliders: Collider[],
    private onGreet: (c: Creation) => void,
  ) {}

  async add(
    data: Creation,
    opts: { celebrate?: boolean; faceToward?: THREE.Vector3; image?: CanvasImageSource & { width: number; height: number } } = {},
  ) {
    if (this.list.has(data.id)) return;
    const root = new THREE.Group();
    const pivot = new THREE.Group();
    root.add(pivot);
    const x = data.x, z = data.z;
    root.position.set(x, groundHeight(x, z), z);

    const el = document.createElement("div");
    el.className = "tag";
    const name = document.createElement("div");
    name.className = "tag-name";
    name.textContent = data.name;
    if (data.artist) {
      const by = document.createElement("small");
      by.textContent = `by ${data.artist}`;
      name.append(by);
    }
    const bubble = document.createElement("div");
    bubble.className = "tag-bubble";
    bubble.textContent = data.greeting;
    el.append(bubble, name);
    const tag = new CSS2DObject(el);
    tag.position.y = data.size + 0.35;
    root.add(tag);

    const c: Creature = {
      data,
      root,
      pivot,
      mesh: null,
      tag,
      bubble,
      home: root.position.clone(),
      target: root.position.clone(),
      heading: Math.random() * Math.PI * 2,
      wait: rand(0.5, 2),
      phase: Math.random() * 10,
      spawnT: opts.celebrate ? 0 : 1,
      hopT: 0,
      reactT: 0,
      greetedAt: opts.celebrate ? performance.now() : -1e9,
      bubbleUntil: opts.celebrate ? performance.now() + 6000 : 0,
      speed: rand(0.8, 1.3),
      orbit: Math.atan2(z, x),
    };
    if (opts.faceToward) {
      // Arrive facing whoever made it, then wait a moment before wandering off.
      const toward = Math.atan2(opts.faceToward.x - x, opts.faceToward.z - z);
      c.heading = toward - FORWARD_OFFSET[data.facing];
      c.wait = 5;
      if (data.behavior !== "walker" && data.behavior !== "hopper") c.wait = 0;
    }
    this.list.set(data.id, c);
    this.scene.add(root);

    try {
      const img = opts.image ?? (await loadImage(imageUrl(this.world, data.id)));
      if (!this.list.has(data.id)) return;
      const { geometry, aspect } = inflate(img);
      const tex = cutoutTexture(img);
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.75,
        emissive: "#ffffff",
        emissiveMap: tex,
        emissiveIntensity: 0.12,
      });
      const mesh = new THREE.Mesh(geometry, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.scale.setScalar(data.size);
      mesh.userData.creationId = data.id;
      pivot.add(mesh);
      c.mesh = mesh;
      c.data.aspect = aspect;
      if (opts.celebrate) this.burst(root.position.clone().add(new THREE.Vector3(0, data.size / 2, 0)));
    } catch (err) {
      console.warn("Could not load drawing", data.id, err);
    }
  }

  remove(id: string) {
    const c = this.list.get(id);
    if (!c) return;
    this.scene.remove(c.root);
    c.tag.element.remove();
    c.mesh?.geometry.dispose();
    const mat = c.mesh?.material as THREE.MeshStandardMaterial | undefined;
    mat?.map?.dispose();
    mat?.dispose();
    this.list.delete(id);
  }

  meshes(): THREE.Object3D[] {
    return [...this.list.values()].flatMap((c) => (c.mesh ? [c.mesh] : []));
  }

  react(id: string) {
    const c = this.list.get(id);
    if (!c) return;
    c.reactT = 1;
    c.bubbleUntil = performance.now() + 4000;
    this.burst(c.root.position.clone().add(new THREE.Vector3(0, c.data.size * 0.8, 0)), 30);
  }

  get(id: string) {
    return this.list.get(id);
  }

  private burst(at: THREE.Vector3, n = 70) {
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const vel = new Float32Array(n * 3);
    const palette = ["#ffd54a", "#ffffff", "#ff8fab", "#4cc9f0", "#c77dff"].map((c) => new THREE.Color(c));
    for (let i = 0; i < n; i++) {
      pos.set([at.x, at.y, at.z], i * 3);
      const a = Math.random() * Math.PI * 2, e = Math.random() * Math.PI - Math.PI / 2;
      const s = rand(2, 5);
      vel.set([Math.cos(a) * Math.cos(e) * s, Math.abs(Math.sin(e)) * s + 2, Math.sin(a) * Math.cos(e) * s], i * 3);
      const c = palette[i % palette.length]!;
      col.set([c.r, c.g, c.b], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const points = new THREE.Points(
      geo,
      new THREE.PointsMaterial({ size: 0.45, map: glowTexture(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    points.frustumCulled = false;
    this.scene.add(points);
    this.sparkles.push({ points, vel, life: 1.4 });
  }

  private pickTarget(c: Creature) {
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2, r = rand(2, 7);
      const x = c.home.x + Math.cos(a) * r, z = c.home.z + Math.sin(a) * r;
      if (!blockedPoint(x, z, this.colliders)) {
        c.target.set(x, 0, z);
        return;
      }
    }
    c.target.set(c.home.x, 0, c.home.z);
  }

  update(dt: number, t: number, player: THREE.Vector3, camera: THREE.Camera) {
    const now = performance.now();
    for (const c of this.list.values()) {
      const d = c.data;
      const root = c.root;
      let moving = 0;

      if (d.behavior === "walker" || d.behavior === "hopper") {
        if (c.wait > 0) {
          c.wait -= dt;
          if (c.wait <= 0) this.pickTarget(c);
        } else {
          const dx = c.target.x - root.position.x, dz = c.target.z - root.position.z;
          const dist = Math.hypot(dx, dz);
          if (dist < 0.3) {
            c.wait = rand(1, 4);
          } else {
            const hopping = d.behavior === "hopper";
            const sp = c.speed * (hopping ? 1.6 : 1) * Math.max(0.7, Math.min(1.6, d.size));
            const step = hopping ? (c.hopT > 0 ? sp * dt : 0) : sp * dt;
            root.position.x += (dx / dist) * step;
            root.position.z += (dz / dist) * step;
            c.heading = angleLerp(c.heading, Math.atan2(dx, dz), Math.min(1, dt * 4));
            moving = 1;
            if (hopping && c.hopT <= 0) c.hopT = 0.55;
          }
        }
        root.position.y = groundHeight(root.position.x, root.position.z);
      } else if (d.behavior === "flyer") {
        c.orbit += dt * 0.35 * c.speed;
        const r = 4 + Math.sin(c.phase) * 1.5;
        const x = c.home.x + Math.cos(c.orbit) * r, z = c.home.z + Math.sin(c.orbit) * r;
        const fly = Math.min(1, c.spawnT * 1.2);
        root.position.set(x, groundHeight(x, z) + fly * (2.6 + Math.sin(t * 1.3 + c.phase) * 0.6), z);
        c.heading = Math.atan2(-Math.sin(c.orbit), Math.cos(c.orbit));
        moving = 1;
      } else if (d.behavior === "vehicle") {
        const lane = RING_RADIUS + (c.phase % 1 > 0.5 ? 0.6 : -0.6);
        c.orbit += (dt * 3.2 * c.speed) / lane;
        const x = Math.cos(c.orbit) * lane, z = Math.sin(c.orbit) * lane;
        root.position.set(x, groundHeight(x, z) + Math.abs(Math.sin(t * 9 + c.phase)) * 0.04, z);
        c.heading = Math.atan2(-Math.sin(c.orbit), Math.cos(c.orbit));
        moving = 1;
      } else {
        // "still": face the village centre-ish and idle.
        c.heading = Math.atan2(-root.position.x, -root.position.z);
      }

      // Pivot animation.
      const p = c.pivot;
      p.position.set(0, 0, 0);
      p.rotation.set(0, 0, 0);
      p.scale.setScalar(1);
      if (d.behavior === "walker") {
        p.rotation.z = Math.sin(t * 8 + c.phase) * 0.09 * moving;
        p.position.y = Math.abs(Math.sin(t * 8 + c.phase)) * 0.08 * moving;
      } else if (d.behavior === "hopper") {
        if (c.hopT > 0) {
          c.hopT -= dt;
          const k = 1 - c.hopT / 0.55;
          p.position.y = Math.sin(k * Math.PI) * 0.7 * Math.max(0.6, d.size);
          p.scale.set(0.95, 1.08, 0.95);
        } else {
          p.scale.set(1.06, 0.92, 1.06);
        }
      } else if (d.behavior === "flyer") {
        p.rotation.z = Math.sin(t * 2 + c.phase) * 0.15;
        p.rotation.x = Math.sin(t * 6 + c.phase) * 0.05;
      } else if (d.behavior === "still") {
        p.scale.y = 1 + Math.sin(t * 2 + c.phase) * 0.025;
        p.rotation.z = Math.sin(t * 1.1 + c.phase) * 0.03;
      }

      // Tap reaction: hop and spin.
      if (c.reactT > 0) {
        c.reactT = Math.max(0, c.reactT - dt * 1.4);
        const k = 1 - c.reactT;
        p.position.y += Math.sin(k * Math.PI) * 1.0;
        p.rotation.y += k * Math.PI * 2;
      }

      // Spawn: pop in with an elastic overshoot.
      if (c.spawnT < 1) {
        c.spawnT = Math.min(1, c.spawnT + dt * 0.9);
        const s = c.spawnT;
        const e = s === 1 ? 1 : 1 - Math.pow(2, -10 * s) * Math.cos(s * Math.PI * 4.5);
        p.scale.multiplyScalar(Math.max(0.001, e));
        p.rotation.y += (1 - s) * Math.PI * 3;
      }

      root.rotation.y = c.heading + FORWARD_OFFSET[d.facing];

      // Name tag and greeting.
      const dist = root.position.distanceTo(player);
      if (dist < 3.2 && now - c.greetedAt > 20000) {
        c.greetedAt = now;
        c.bubbleUntil = now + 5000;
        this.onGreet(d);
      }
      const el = c.tag.element;
      el.classList.toggle("near", dist < 14);
      el.classList.toggle("talking", now < c.bubbleUntil);
      c.tag.position.y = (c.mesh ? d.size : 1) + 0.3 + (d.behavior === "hopper" ? p.position.y : 0);
    }
    void camera;

    // Sparkle bursts.
    for (let i = this.sparkles.length - 1; i >= 0; i--) {
      const s = this.sparkles[i]!;
      s.life -= dt;
      const pos = s.points.geometry.attributes.position as THREE.BufferAttribute;
      const arr = pos.array as Float32Array;
      for (let k = 0; k < arr.length; k += 3) {
        s.vel[k + 1]! -= 6 * dt;
        arr[k] += s.vel[k]! * dt;
        arr[k + 1] += s.vel[k + 1]! * dt;
        arr[k + 2] += s.vel[k + 2]! * dt;
      }
      pos.needsUpdate = true;
      (s.points.material as THREE.PointsMaterial).opacity = Math.max(0, s.life / 1.4);
      if (s.life <= 0) {
        this.scene.remove(s.points);
        s.points.geometry.dispose();
        (s.points.material as THREE.Material).dispose();
        this.sparkles.splice(i, 1);
      }
    }
  }
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image failed: ${url}`));
    img.src = url;
  });
}
