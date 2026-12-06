import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { imageUrl, type Creation } from "./shared.ts";
import { cutoutTexture, inflate } from "./inflate.ts";
import {
  animateCartoonRig,
  applyCartoonLod,
  buildCartoonRig,
  createCartoonBodyMaterial,
  setCartoonFullDetail,
  type CartoonLodThresholds,
  type CartoonRig,
} from "./cartoon.ts";
import { angleLerp } from "./player.ts";
import { glowTexture, groundHeight, POND, RING_RADIUS, WORLD_RADIUS, type Collider } from "./world.ts";

/** Brings drawings to life: builds their cartoon plush rigs and moves them around. */

export type CreatureQualityTier = "high" | "medium" | "low";

const HOP_DURATION = 0.56;
const GREET_DIST_SQ = 3.4 * 3.4;
const NEAR_DIST_SQ = 14 * 14;
/** Keep a finished greeting bubble rendered long enough for its CSS fade-out. */
const BUBBLE_FADE_MS = 400;

interface TierConfig extends CartoonLodThresholds {
  inflateRes: number;
  texMaxSize: number;
  bleedPasses: number;
}

const TIER_CONFIG: Record<CreatureQualityTier, TierConfig> = {
  high: {
    inflateRes: 56,
    texMaxSize: 512,
    bleedPasses: 6,
    outlineDistSq: 30 * 30,
    faceDistSq: 24 * 24,
    limbDistSq: 28 * 28,
    shadowCastDistSq: 24 * 24,
  },
  medium: {
    inflateRes: 50,
    texMaxSize: 384,
    bleedPasses: 6,
    outlineDistSq: 18 * 18,
    faceDistSq: 16 * 16,
    limbDistSq: 20 * 20,
    shadowCastDistSq: 16 * 16,
  },
  low: {
    inflateRes: 46,
    texMaxSize: 320,
    bleedPasses: 5,
    outlineDistSq: 11 * 11,
    faceDistSq: 12 * 12,
    limbDistSq: 14 * 14,
    shadowCastDistSq: 0,
  },
};

const SPARKLE_PALETTE = ["#ffd54a", "#ffffff", "#ff8fab", "#4cc9f0", "#c77dff"].map((c) => new THREE.Color(c));
const _burstPos = new THREE.Vector3();

interface Creature {
  data: Creation;
  root: THREE.Group;
  pivot: THREE.Group;
  mesh: THREE.Mesh | null;
  rig: CartoonRig | null;
  tag: CSS2DObject;
  bubble: HTMLElement;
  home: THREE.Vector3;
  target: THREE.Vector3;
  heading: number;
  wait: number;
  phase: number;
  spawnT: number;
  hopT: number;
  landT: number;
  reactT: number;
  greetT: number;
  greetedAt: number;
  bubbleUntil: number;
  speed: number;
  orbit: number;
  isNear: boolean;
  isTalking: boolean;
  labelVisible: boolean;
}

const FORWARD_OFFSET = { front: 0, right: -Math.PI / 2, left: Math.PI / 2 } as const;

function rand(min: number, max: number) {
  return min + Math.random() * (max - min);
}

const WORLD_LIMIT_SQ = (WORLD_RADIUS - 2) * (WORLD_RADIUS - 2);
const POND_R_SQ = POND.r * POND.r;

function blockedPoint(x: number, z: number, colliders: Collider[]) {
  if (x * x + z * z > WORLD_LIMIT_SQ) return true;
  const pdx = x - POND.x, pdz = z - POND.z;
  if (pdx * pdx + pdz * pdz < POND_R_SQ) return true;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i]!;
    const dx = c.x - x, dz = c.z - z;
    const min = c.r + 0.8;
    if (dx * dx + dz * dz < min * min) return true;
  }
  return false;
}

export class Creatures {
  list = new Map<string, Creature>();
  private sparkles: Array<{ points: THREE.Points; vel: Float32Array; life: number }> = [];
  private sparkleMatPool: THREE.PointsMaterial[] = [];
  private _meshes: THREE.Object3D[] = [];
  private _meshesDirty = true;
  private tier: CreatureQualityTier;
  private coarse: boolean;

  constructor(
    private scene: THREE.Scene,
    private world: string,
    private colliders: Collider[],
    private onGreet: (c: Creation) => void,
    initialTier: CreatureQualityTier = "high",
  ) {
    this.tier = initialTier;
    this.coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  }

  setQualityTier(tier: CreatureQualityTier) {
    this.tier = tier;
  }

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

    // No floating name tags (they crowded the scene); only the greeting bubble,
    // shown while the drawing is talking. Names live in the ♥ list and toasts.
    const el = document.createElement("div");
    el.className = "tag";
    const bubble = document.createElement("div");
    bubble.className = "tag-bubble";
    bubble.textContent = data.greeting;
    el.append(bubble);
    const tag = new CSS2DObject(el);
    tag.center.set(0.5, 1); // the bubble's tail points down at the anchor above the head
    tag.position.y = data.size + 0.35;
    root.add(tag);

    const c: Creature = {
      data,
      root,
      pivot,
      mesh: null,
      rig: null,
      tag,
      bubble,
      home: root.position.clone(),
      target: root.position.clone(),
      heading: Math.random() * Math.PI * 2,
      wait: rand(0.5, 2),
      phase: Math.random() * 10,
      spawnT: opts.celebrate ? 0 : 1,
      hopT: 0,
      landT: 0,
      reactT: 0,
      greetT: 0,
      greetedAt: opts.celebrate ? performance.now() : -1e9,
      bubbleUntil: opts.celebrate ? performance.now() + 6000 : 0,
      speed: rand(0.8, 1.3),
      orbit: Math.atan2(z, x),
      isNear: false,
      isTalking: false,
      labelVisible: true,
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
      const cfg = TIER_CONFIG[this.tier];
      const res = this.coarse ? Math.min(cfg.inflateRes, 48) : cfg.inflateRes;
      const texMax = this.coarse ? Math.min(cfg.texMaxSize, 384) : cfg.texMaxSize;
      const { geometry, aspect, anatomy } = inflate(img, res);
      const tex = cutoutTexture(img, {
        maxSize: texMax,
        bleedPasses: cfg.bleedPasses,
        anisotropy: this.coarse || this.tier === "low" ? 1 : 2,
      });
      const mat = createCartoonBodyMaterial(tex);
      const cartoon = buildCartoonRig(data, geometry, mat, anatomy);
      pivot.add(cartoon.rig);
      root.add(cartoon.shadow);
      c.mesh = cartoon.bodyMesh;
      c.rig = cartoon;
      c.data.aspect = aspect;
      this._meshesDirty = true;
      if (opts.celebrate) {
        _burstPos.set(root.position.x, root.position.y + data.size / 2, root.position.z);
        this.burst(_burstPos);
      }
    } catch (err) {
      console.warn("Could not load drawing", data.id, err);
    }
  }

  remove(id: string) {
    const c = this.list.get(id);
    if (!c) return;
    this.scene.remove(c.root);
    c.tag.element.remove();
    if (c.mesh) {
      c.mesh.geometry.dispose();
      const mat = c.mesh.material as THREE.MeshToonMaterial;
      mat.map?.dispose();
      // gradientMap is shared across all creatures.
      mat.dispose();
      this._meshesDirty = true;
    }
    this.list.delete(id);
  }

  meshes(): THREE.Object3D[] {
    if (this._meshesDirty) {
      this._meshes.length = 0;
      for (const c of this.list.values()) {
        if (c.mesh) this._meshes.push(c.mesh);
      }
      this._meshesDirty = false;
    }
    return this._meshes;
  }

  react(id: string) {
    const c = this.list.get(id);
    if (!c) return;
    c.reactT = 1;
    c.bubbleUntil = performance.now() + 4000;
    _burstPos.set(c.root.position.x, c.root.position.y + c.data.size * 0.8, c.root.position.z);
    this.burst(_burstPos, 30);
  }

  get(id: string) {
    const c = this.list.get(id);
    if (c?.rig) setCartoonFullDetail(c.rig);
    return c;
  }

  private borrowSparkleMaterial(): THREE.PointsMaterial {
    const recycled = this.sparkleMatPool.pop();
    if (recycled) {
      recycled.opacity = 1;
      return recycled;
    }
    return new THREE.PointsMaterial({
      size: 0.45,
      map: glowTexture(),
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
  }

  private burst(at: THREE.Vector3, n = 70) {
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    const vel = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const k = i * 3;
      pos[k] = at.x; pos[k + 1] = at.y; pos[k + 2] = at.z;
      const a = Math.random() * Math.PI * 2, e = Math.random() * Math.PI - Math.PI / 2;
      const s = rand(2, 5);
      vel[k] = Math.cos(a) * Math.cos(e) * s;
      vel[k + 1] = Math.abs(Math.sin(e)) * s + 2;
      vel[k + 2] = Math.sin(a) * Math.cos(e) * s;
      const c = SPARKLE_PALETTE[i % SPARKLE_PALETTE.length]!;
      col[k] = c.r; col[k + 1] = c.g; col[k + 2] = c.b;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const points = new THREE.Points(geo, this.borrowSparkleMaterial());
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
    const cfg = TIER_CONFIG[this.tier];
    for (const c of this.list.values()) {
      const d = c.data;
      const root = c.root;
      let moving = 0;
      let wheelSpeed = 0;
      let groundY = groundHeight(root.position.x, root.position.z);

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
            if (hopping && c.hopT <= 0 && c.landT <= 0.15) c.hopT = HOP_DURATION;
          }
        }
        groundY = groundHeight(root.position.x, root.position.z);
        root.position.y = groundY;
      } else if (d.behavior === "flyer") {
        c.orbit += dt * 0.35 * c.speed;
        const r = 4 + Math.sin(c.phase) * 1.5;
        const x = c.home.x + Math.cos(c.orbit) * r, z = c.home.z + Math.sin(c.orbit) * r;
        const fly = Math.min(1, c.spawnT * 1.2);
        groundY = groundHeight(x, z);
        root.position.set(x, groundY + fly * (2.6 + Math.sin(t * 1.5 + c.phase) * 0.65), z);
        c.heading = Math.atan2(-Math.sin(c.orbit), Math.cos(c.orbit));
        moving = 1;
      } else if (d.behavior === "vehicle") {
        const lane = RING_RADIUS + (c.phase % 1 > 0.5 ? 0.6 : -0.6);
        wheelSpeed = 3.2 * c.speed;
        c.orbit += (dt * wheelSpeed) / lane;
        const x = Math.cos(c.orbit) * lane, z = Math.sin(c.orbit) * lane;
        groundY = groundHeight(x, z);
        root.position.set(x, groundY + Math.abs(Math.sin(t * 11 + c.phase)) * 0.035, z);
        c.heading = Math.atan2(-Math.sin(c.orbit), Math.cos(c.orbit));
        moving = 1;
      } else {
        // "still": face the village centre-ish and idle.
        c.heading = Math.atan2(-root.position.x, -root.position.z);
      }

      // Pivot animation (volume-preserving squash & stretch + idle breathing).
      const p = c.pivot;
      p.position.set(0, 0, 0);
      p.rotation.set(0, 0, 0);
      let sx = 1, sy = 1, sz = 1;
      let hoppingNow = false;
      let hopFrac = 0;

      // Subtle living idle breathing on every creature.
      const breathAmp = d.behavior === "vehicle" ? 0.015 : 0.032;
      const breath = Math.sin(t * 2.6 + c.phase) * breathAmp;
      sy *= 1 + breath;
      const breathXZ = 1 / Math.sqrt(1 + breath);
      sx *= breathXZ;
      sz *= breathXZ;

      if (d.behavior === "walker") {
        const walkPhase = t * 9.5 + c.phase;
        if (moving > 0) {
          p.rotation.z = Math.sin(walkPhase) * 0.11;
          p.position.y = Math.abs(Math.sin(walkPhase)) * 0.095;
          const stepSquash = Math.cos(walkPhase * 2) * 0.045;
          sy *= 1 - stepSquash;
          sx *= 1 + stepSquash * 0.55;
          sz *= 1 + stepSquash * 0.55;
        } else {
          // Gentle curious sway while resting.
          p.rotation.z = Math.sin(t * 1.4 + c.phase) * 0.035;
        }
      } else if (d.behavior === "hopper") {
        if (c.hopT > 0) {
          c.hopT -= dt;
          if (c.hopT <= 0) {
            c.hopT = 0;
            c.landT = 1;
          } else {
            hoppingNow = true;
            hopFrac = 1 - c.hopT / HOP_DURATION;
            p.position.y = Math.sin(hopFrac * Math.PI) * 0.78 * Math.max(0.65, d.size);
            // Stretch on launch & descent, relax near apex.
            const edge = Math.abs(hopFrac - 0.5) * 2; // 1 at takeoff/landing, 0 at apex
            const stretch = (edge * 0.20 - 0.03);
            sy *= 1 + stretch;
            const xz = 1 / Math.sqrt(1 + stretch);
            sx *= xz;
            sz *= xz;
          }
        }
        if (c.landT > 0) {
          c.landT = Math.max(0, c.landT - dt * 3.8);
          // Damped elastic landing squash-and-rebound.
          const rebound = Math.sin(c.landT * Math.PI * 1.5) * c.landT * 0.22;
          sy *= 1 - rebound;
          const xz = 1 / Math.sqrt(Math.max(0.65, 1 - rebound));
          sx *= xz;
          sz *= xz;
        }
      } else if (d.behavior === "flyer") {
        p.rotation.z = Math.sin(t * 2.2 + c.phase) * 0.16 + 0.08;
        p.rotation.x = Math.cos(t * 1.5 + c.phase) * 0.08;
        const bobSquash = Math.sin(t * 15.5 + c.phase) * 0.03;
        sy *= 1 + bobSquash;
        sx *= 1 - bobSquash * 0.5;
      } else if (d.behavior === "vehicle") {
        // Playful cartoon suspension chug + slight bank into ring road curve.
        const chug = Math.sin(t * 11 + c.phase) * 0.035;
        sy *= 1 + chug;
        sx *= 1 - chug * 0.45;
        sz *= 1 - chug * 0.45;
        p.rotation.z = Math.sin(t * 5.5 + c.phase) * 0.025;
      } else {
        // "still": gentle cozy sway.
        p.rotation.z = Math.sin(t * 1.2 + c.phase) * 0.035;
      }

      // Greeting happy double-bounce.
      if (c.greetT > 0) {
        c.greetT = Math.max(0, c.greetT - dt * 1.35);
        const k = 1 - c.greetT;
        const hops = Math.abs(Math.sin(k * Math.PI * 2));
        const env = 1 - k * 0.35;
        p.position.y += hops * 0.34 * env;
        const gs = (hops - 0.35) * 0.14 * env;
        sy *= 1 + gs;
        const gxz = 1 / Math.sqrt(Math.max(0.7, 1 + gs));
        sx *= gxz;
        sz *= gxz;
        p.rotation.z += Math.sin(k * Math.PI * 4) * 0.14 * (1 - k);
      }

      // Tap reaction: juicy jelly wobble + happy jump & spin.
      if (c.reactT > 0) {
        c.reactT = Math.max(0, c.reactT - dt * 1.25);
        const k = 1 - c.reactT;
        const decay = 1 - k;
        p.position.y += Math.sin(k * Math.PI) * 1.05;
        const smoothK = k * k * (3 - 2 * k);
        p.rotation.y += smoothK * Math.PI * 2;
        p.rotation.z += Math.sin(k * Math.PI * 4) * decay * 0.24;
        const wobble = Math.sin(k * Math.PI * 5) * decay * 0.22;
        sy *= 1 + wobble;
        sx *= 1 - wobble * 0.7;
        sz *= 1 - wobble * 0.7;
      }

      p.scale.set(sx, sy, sz);

      // Spawn: pop in with an elastic overshoot.
      if (c.spawnT < 1) {
        c.spawnT = Math.min(1, c.spawnT + dt * 0.9);
        const s = c.spawnT;
        const e = s === 1 ? 1 : 1 - Math.pow(2, -10 * s) * Math.cos(s * Math.PI * 4.5);
        p.scale.multiplyScalar(Math.max(0.001, e));
        p.rotation.y += (1 - s) * Math.PI * 3;
      }

      root.rotation.y = c.heading + FORWARD_OFFSET[d.facing];

      // Name tag and greeting (squared distance avoids sqrt per creature).
      const distSq = root.position.distanceToSquared(player);
      if (distSq < GREET_DIST_SQ && now - c.greetedAt > 20000) {
        c.greetedAt = now;
        c.bubbleUntil = now + 5000;
        c.greetT = 1;
        this.onGreet(d);
      }

      // Update cartoon rig LOD & animation (blinking, pupil tracking, feet, wings, wheels, contact shadow).
      if (c.rig) {
        applyCartoonLod(c.rig, distSq, cfg);
        animateCartoonRig(
          c.rig,
          dt,
          t,
          now,
          c.phase,
          moving,
          hoppingNow,
          hopFrac,
          player,
          distSq,
          d.size,
          wheelSpeed,
        );

        // Anchor contact shadow to the ground and shrink softly with jump/flight height.
        const altitude = Math.max(0, root.position.y - groundY + p.position.y);
        c.rig.shadow.position.y = groundY - root.position.y + 0.028;
        const shadowShrink = 1 / (1 + altitude * 0.35);
        const spawnScale = c.spawnT < 1 ? Math.min(1, c.spawnT * 1.5) : 1;
        c.rig.shadow.scale.set(
          c.rig.shadowBaseScaleX * shadowShrink * spawnScale,
          1,
          c.rig.shadowBaseScaleZ * shadowShrink * spawnScale,
        );
      }

      // Cache near/talking/visible states so we avoid per-frame DOM classList churn.
      // The bubble is the only label, so CSS2DRenderer skips it unless it is talking
      // (plus a moment afterwards for its fade-out).
      const talking = now < c.bubbleUntil;
      const near = distSq < NEAR_DIST_SQ;
      const showLabel = now < c.bubbleUntil + BUBBLE_FADE_MS;
      if (showLabel !== c.labelVisible) {
        c.labelVisible = showLabel;
        c.tag.visible = showLabel;
      }
      if (near !== c.isNear) {
        c.isNear = near;
        c.tag.element.classList.toggle("near", near);
      }
      if (talking !== c.isTalking) {
        c.isTalking = talking;
        c.tag.element.classList.toggle("talking", talking);
      }
      if (showLabel) {
        const lift = c.rig ? c.rig.bodyLift : 0;
        c.tag.position.y = (c.mesh ? d.size * (1 + lift) : 1) + 0.3 + Math.max(0, p.position.y);
      }
    }
    void camera;

    // Sparkle bursts (recycle PointsMaterial into pool).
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
      const mat = s.points.material as THREE.PointsMaterial;
      mat.opacity = Math.max(0, s.life / 1.4);
      if (s.life <= 0) {
        this.scene.remove(s.points);
        s.points.geometry.dispose();
        if (this.sparkleMatPool.length < 8) {
          this.sparkleMatPool.push(mat);
        } else {
          mat.dispose();
        }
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
