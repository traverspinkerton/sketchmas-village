import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { WalkRoute, type Waypoint } from "./walk-route.ts";
import { Actor } from "./actor.ts";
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
  /** Body grid and texture size for drawings with moving parts. */
  puppetRes: number;
  puppetTex: number;
}

const TIER_CONFIG: Record<CreatureQualityTier, TierConfig> = {
  high: {
    inflateRes: 56,
    texMaxSize: 512,
    puppetRes: 78,
    puppetTex: 640,
    bleedPasses: 6,
    outlineDistSq: 30 * 30,
    faceDistSq: 24 * 24,
    limbDistSq: 28 * 28,
    shadowCastDistSq: 24 * 24,
  },
  medium: {
    inflateRes: 50,
    texMaxSize: 384,
    puppetRes: 66,
    puppetTex: 512,
    bleedPasses: 6,
    outlineDistSq: 18 * 18,
    faceDistSq: 16 * 16,
    limbDistSq: 20 * 20,
    shadowCastDistSq: 16 * 16,
  },
  low: {
    inflateRes: 46,
    texMaxSize: 320,
    puppetRes: 56,
    puppetTex: 384,
    bleedPasses: 5,
    outlineDistSq: 11 * 11,
    faceDistSq: 12 * 12,
    limbDistSq: 14 * 14,
    shadowCastDistSq: 0,
  },
};

const SPARKLE_PALETTE = ["#ffd54a", "#ffffff", "#ff8fab", "#4cc9f0", "#c77dff"].map((c) => new THREE.Color(c));
const _burstPos = new THREE.Vector3();
const _fwd = new THREE.Vector3();

interface Creature {
  data: Creation;
  root: THREE.Group;
  pivot: THREE.Group;
  mesh: THREE.Mesh | null;
  rig: CartoonRig | null;
  /** Drawings with their own moving parts; older ones use `rig`. */
  actor: Actor | null;
  arrival: Arrival | null;
  lastYaw: number;
  /** Faces the player until this time. */
  lookAt: number;
  /** 0..1: squashed down because it is standing in front of the camera. */
  duck: number;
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
  /** Which way round it goes when something is in its path: 1 or -1. */
  side: number;
  /** Seconds spent on the current walk. */
  walked: number;
  groundY: number;
  isNear: boolean;
  isTalking: boolean;
  labelVisible: boolean;
}

/** The sheet of paper a new drawing steps out of. */
interface Arrival {
  paper: THREE.Mesh;
  t: number;
  yaw: number;
  /** Where the drawing starts: on the paper, a step behind its spot. */
  popped: boolean;
}
/** Seconds: paper lands, rustles, drawing puffs up and steps out, paper whooshes off. */
const PAPER_IN = 0.55, PAPER_RUSTLE = 1.35, STEP_OUT = 2.15, PAPER_GONE = 2.9;
const STEP_BACK = 0.95;

const FORWARD_OFFSET = { front: 0, right: -Math.PI / 2, left: Math.PI / 2 } as const;

/**
 * Drawings look best from the front, not edge-on. Turns a character a little toward the
 * camera, hurrying through the angles where you would only see its thin side. While it is
 * standing around it always shows its face.
 */
function flatteringYaw(yaw: number, toCamera: number, facing: Creation["facing"], resting: boolean): number {
  let off = Math.atan2(Math.sin(yaw - toCamera), Math.cos(yaw - toCamera));
  let base = toCamera;
  if (facing !== "front" && Math.abs(off) > Math.PI / 2) {
    // Side-view drawings look the same from both sides.
    base += Math.PI;
    off = Math.atan2(Math.sin(yaw - base), Math.cos(yaw - base));
  }
  const a = Math.abs(off);
  if (resting) return base + 0.6 * Math.sin(off);
  const limit = facing === "front" ? 1.95 : Math.PI / 2;
  // 0..limit is squeezed into 0..54 degrees; the rest is stretched over the thin side to the back.
  const most = 0.95;
  const squeezed = a < limit ? most * Math.sin((a / limit) * (Math.PI / 2)) : most + ((a - limit) / (Math.PI - limit)) * (Math.PI - most);
  return base + Math.sign(off) * squeezed;
}

/** Turns to try, in order, when the straight way is blocked. */
const AROUND = [0, 0.5, 1, 1.5, 2, -0.5, -1, -1.5];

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

/** Steady pseudo-random number from an id, the same on every visit and device. */
function hash(id: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10007) / 10007;
}

/**
 * Drawings all arrive right in front of someone; later each gets its own patch of the village.
 * The fuller the village, the further out they spread.
 */
function homeOf(d: Creation, colliders: Collider[], crowd: number): THREE.Vector3 {
  const home = new THREE.Vector3(d.x, 0, d.z);
  if (!d.rig || d.behavior === "still" || d.behavior === "vehicle") return home;
  for (let i = 0; i < 12; i++) {
    const a = hash(d.id, i * 2 + 1) * Math.PI * 2, r = 2 + Math.sqrt(hash(d.id, i * 2 + 2)) * Math.min(17, 4 + crowd * 0.5);
    const x = d.x + Math.cos(a) * r, z = d.z + Math.sin(a) * r;
    if (!blockedPoint(x, z, colliders)) return home.set(x, 0, z);
  }
  return home;
}

export class Creatures {
  list = new Map<string, Creature>();
  visibleLabelCount = 0;
  private sparkles: Array<{ points: THREE.Points; vel: Float32Array; life: number }> = [];
  private sparkleMatPool: THREE.PointsMaterial[] = [];
  private _meshes: THREE.Object3D[] = [];
  private _meshesDirty = true;
  private tier: CreatureQualityTier;
  private coarse: boolean;
  private navigator?: WalkRoute;
  private companion?: { friend: Creature; time: number; nextPlan: number; route: Waypoint[] };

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
    opts: {
      celebrate?: boolean;
      faceToward?: THREE.Vector3;
      image?: CanvasImageSource & { width: number; height: number };
      /** The photo it was drawn on: the drawing climbs out of this sheet of paper. */
      paper?: HTMLCanvasElement;
    } = {},
  ) {
    if (this.list.has(data.id)) return;
    const root = new THREE.Group();
    const pivot = new THREE.Group();
    root.add(pivot);
    const home = opts.celebrate ? new THREE.Vector3(data.x, 0, data.z) : homeOf(data, this.colliders, this.list.size);
    const { x, z } = home;
    const initGroundY = groundHeight(x, z);
    root.position.set(x, initGroundY, z);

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
    const initialLabelVisible = Boolean(opts.celebrate);
    tag.visible = initialLabelVisible;
    if (initialLabelVisible) this.visibleLabelCount++;
    root.add(tag);

    const c: Creature = {
      data,
      root,
      pivot,
      mesh: null,
      rig: null,
      actor: null,
      arrival: null,
      lastYaw: 0,
      lookAt: 0,
      duck: 0,
      tag,
      bubble,
      home,
      target: root.position.clone(),
      heading: data.behavior === "still" ? Math.atan2(-x, -z) : Math.random() * Math.PI * 2,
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
      walked: 0,
      side: Math.random() < 0.5 ? 1 : -1,
      groundY: initGroundY,
      isNear: false,
      isTalking: false,
      labelVisible: initialLabelVisible,
    };
    if (opts.faceToward) {
      // Arrive facing whoever made it, then wait a moment before wandering off.
      const toward = Math.atan2(opts.faceToward.x - x, opts.faceToward.z - z);
      c.heading = toward - FORWARD_OFFSET[data.facing];
      c.wait = 5;
      if (data.behavior !== "walker" && data.behavior !== "hopper") c.wait = 0;
    }
    this.list.set(data.id, c);
    if (opts.celebrate) {
      // The latest few stay close to play; when a whole stack of drawings arrives, the earlier ones make room.
      this.newcomers.push(c);
      const settled = this.newcomers.length > 4 ? this.newcomers.shift()! : null;
      if (settled && settled.data.behavior !== "flyer") settled.home = homeOf(settled.data, this.colliders, this.list.size);
    }
    this.scene.add(root);

    try {
      const img = opts.image ?? (await loadImage(imageUrl(this.world, data.id)));
      if (!this.list.has(data.id)) return;
      const cfg = TIER_CONFIG[this.tier];
      const res = this.coarse ? Math.min(cfg.inflateRes, 48) : cfg.inflateRes;
      const texMax = this.coarse ? Math.min(cfg.texMaxSize, 384) : cfg.texMaxSize;
      if (data.rig) {
        // Building a body takes a moment: one per frame, so a busy village fades in without a stutter.
        if (!opts.celebrate) await this.nextTurn();
        if (!this.list.has(data.id)) return;
        const actor = new Actor(data, img, data.rig, {
          facing: data.facing,
          resolution: this.coarse ? Math.min(cfg.puppetRes, 64) : cfg.puppetRes,
          textureSize: this.coarse ? Math.min(cfg.puppetTex, 512) : cfg.puppetTex,
          anisotropy: this.coarse || this.tier === "low" ? 1 : 4,
        });
        pivot.add(actor.group);
        root.add(actor.shadow);
        c.actor = actor;
        c.mesh = actor.bodyMesh;
        c.data.aspect = actor.puppet.aspect;
        this._meshesDirty = true;
        if (opts.paper) this.startArrival(c, opts.paper);
        else if (opts.celebrate) {
          c.greetT = 1;
          _burstPos.set(root.position.x, root.position.y + data.size / 2, root.position.z);
          this.burst(_burstPos);
        }
        return;
      }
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

  private newcomers: Creature[] = [];
  private turn: Promise<void> = Promise.resolve();
  private nextTurn(): Promise<void> {
    this.turn = this.turn.then(() => new Promise((r) => setTimeout(r, 24)));
    return this.turn;
  }

  remove(id: string) {
    const c = this.list.get(id);
    if (!c) return;
    if (c.labelVisible) this.visibleLabelCount = Math.max(0, this.visibleLabelCount - 1);
    this.scene.remove(c.root);
    c.tag.element.remove();
    if (c.arrival) this.dropPaper(c);
    if (c.actor) {
      c.actor.dispose();
      this._meshesDirty = true;
    } else if (c.mesh) {
      c.mesh.geometry.dispose();
      const mat = c.mesh.material as THREE.MeshToonMaterial;
      mat.map?.dispose();
      // gradientMap is shared across all creatures.
      mat.dispose();
      this._meshesDirty = true;
    }
    this.list.delete(id);
    if (this.companion?.friend === c) this.companion = undefined;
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

  /** Where everyone is standing, so newcomers don't land on a friend. */
  footprints(): Array<{ x: number; z: number; r: number }> {
    return [...this.list.values()].map((c) => ({ x: c.root.position.x, z: c.root.position.z, r: c.data.size * 0.35 }));
  }

  /** Only a direct invitation on this device starts a walk. Remote greetings stay social. */
  inviteAlong(id: string) {
    const friend = this.list.get(id);
    if (!friend || friend.arrival || !["walker", "hopper"].includes(friend.data.behavior)) return false;
    if (this.companion) this.companion.friend.wait = 0.5;
    this.companion = { friend, time: 15, nextPlan: 0, route: [] };
    return true;
  }

  private follow(c: Creature, player: THREE.Vector3, dt: number) {
    const trip = this.companion;
    if (!trip || trip.friend !== c) return false;
    trip.time -= dt;
    if (trip.time <= 0) {
      this.companion = undefined;
      c.wait = 1;
      c.greetT = 1;
      return false;
    }
    const here = c.root.position;
    const gap = Math.hypot(player.x - here.x, player.z - here.z);
    if (gap < 1.6 + c.data.size * 0.38 || c.reactT > 0.4) {
      c.wait = 0.2;
      trip.nextPlan = 0;
      return true;
    }
    trip.nextPlan -= dt;
    if (trip.nextPlan <= 0) {
      this.navigator ??= new WalkRoute([...this.colliders, POND]);
      trip.route = this.navigator.find(here, player);
      trip.nextPlan = 0.55;
    }
    while (trip.route.length && Math.hypot(trip.route[0]!.x - here.x, trip.route[0]!.z - here.z) < 0.36) trip.route.shift();
    const next = trip.route[0];
    if (next) {
      c.target.set(next.x, 0, next.z);
      c.wait = c.walked = 0;
      c.lookAt = 0;
    } else c.wait = 0.2;
    return true;
  }

  react(id: string) {
    const c = this.list.get(id);
    if (!c) return;
    c.reactT = 1;
    c.bubbleUntil = performance.now() + 4000;
    if (c.actor) {
      // Stay put and look at whoever said hello.
      c.wait = Math.max(c.wait, 4);
      c.lookAt = performance.now() + 4000;
    }
    _burstPos.set(c.root.position.x, c.root.position.y + c.data.size * 0.8, c.root.position.z);
    this.burst(_burstPos, 30);
  }

  get(id: string) {
    return this.list.get(id);
  }

  getFullDetail(id: string) {
    const c = this.list.get(id);
    if (c?.rig) setCartoonFullDetail(c.rig);
    c?.actor?.fullDetail();
    return c;
  }

  /** Stands the child's sheet of paper in the snow; the drawing peels off it and steps out. */
  private startArrival(c: Creature, photo: HTMLCanvasElement) {
    const tex = new THREE.CanvasTexture(photo);
    tex.colorSpace = THREE.SRGBColorSpace;
    const h = c.data.size * 1.3;
    const paper = new THREE.Mesh(
      new THREE.PlaneGeometry((h * photo.width) / photo.height, h),
      new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, fog: false }),
    );
    c.arrival = { paper, t: 0, yaw: c.heading + FORWARD_OFFSET[c.data.facing], popped: false };
    c.spawnT = 1;
    c.wait = Math.max(c.wait, PAPER_GONE + 4);
    c.bubbleUntil = 0;
    c.greetedAt = performance.now() + 60_000; // no greeting while still on the paper
    this.quietUntil = performance.now() + 8000; // and the others let it have its moment
    this.scene.add(paper);
  }

  private dropPaper(c: Creature) {
    const m = c.arrival!.paper;
    this.scene.remove(m);
    m.geometry.dispose();
    const mat = m.material as THREE.MeshBasicMaterial;
    mat.map?.dispose();
    mat.dispose();
    c.arrival = null;
  }

  private updateArrival(c: Creature, dt: number, now: number) {
    const a = c.arrival!;
    a.t += dt;
    const t = a.t, size = c.data.size;
    const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
    const ease = (from: number, to: number) => {
      const k = Math.max(0, Math.min(1, (t - from) / (to - from)));
      return k * k * (3 - 2 * k);
    };
    const land = ease(0, PAPER_IN), gone = ease(STEP_OUT, PAPER_GONE), out = ease(PAPER_RUSTLE, STEP_OUT);
    const rustle = t > PAPER_IN && t < PAPER_RUSTLE ? Math.sin(t * 42) * 0.05 * ((t - PAPER_IN) / (PAPER_RUSTLE - PAPER_IN)) : 0;
    const back = size * STEP_BACK;
    a.paper.position.set(
      c.root.position.x - fx * back,
      c.groundY + size * 0.6 + (1 - land) * 5 + gone * gone * 7,
      c.root.position.z - fz * back,
    );
    a.paper.rotation.set(0, a.yaw + (1 - land) * 4 + gone * 9, rustle + (1 - land) * 0.6);
    a.paper.scale.setScalar(Math.max(0.01, 1 - gone));
    // Flat on the paper first, then pop: round, and one step forward.
    const puffed = out <= 0 ? 0.02 : 1 - Math.pow(2, -9 * out) * Math.cos(out * Math.PI * 3.5);
    const shown = t > PAPER_IN * 0.98;
    c.pivot.visible = shown;
    c.pivot.position.set(0, c.pivot.position.y + (1 - out) * size * 0.16 + Math.sin(out * Math.PI) * size * 0.45, -(1 - out) * (back - 0.06));
    c.pivot.rotation.z += rustle;
    c.pivot.scale.x *= 0.86 + out * 0.14;
    c.pivot.scale.y *= 0.86 + out * 0.14;
    c.pivot.scale.z *= Math.max(0.02, puffed);
    if (!a.popped && out > 0.12) {
      a.popped = true;
      _burstPos.set(c.root.position.x - fx * back * 0.6, c.groundY + size * 0.6, c.root.position.z - fz * back * 0.6);
      this.burst(_burstPos, 110);
    }
    if (out >= 1 && c.bubbleUntil === 0) {
      c.bubbleUntil = now + 6500;
      c.greetT = 1;
      c.greetedAt = now;
      this.onGreet(c.data);
    }
    if (gone >= 1) this.dropPaper(c);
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

  celebrateStar(x: number, z: number) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    _burstPos.set(x, groundHeight(x, z) + 1.2, z);
    this.burst(_burstPos, 60);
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

  /** Wanderers keep a little personal space, and everyone makes room for a newcomer. */
  private giveSpace(dt: number, player: THREE.Vector3, camera: THREE.Camera, focus: THREE.Vector3) {
    const all = this._crowd;
    all.length = 0;
    for (const c of this.list.values()) if (c.mesh && c.data.behavior !== "flyer" && c.data.behavior !== "vehicle") all.push(c);
    const k = Math.min(1, dt * 3);
    const roams = (c: Creature) => !c.arrival && (c.data.behavior === "walker" || c.data.behavior === "hopper");
    for (let i = 0; i < all.length; i++) {
      const a = all[i]!;
      if (roams(a)) {
        // Nobody stands on the player's toes or right in front of the lens.
        for (const [p, gap] of [[player, 0.75], [camera.position, 2.8]] as const) {
          const dx = a.root.position.x - p.x, dz = a.root.position.z - p.z;
          const d = Math.hypot(dx, dz), min = gap + a.data.size * 0.35;
          if (d < min && d > 0.01) this.nudge(a, (dx / d) * (min - d) * k, (dz / d) * (min - d) * k);
        }
        if (this.blocksView(a, camera.position, focus)) {
          const fx = focus.x - camera.position.x, fz = focus.z - camera.position.z, len = Math.hypot(fx, fz) || 1;
          const side = (a.root.position.x - camera.position.x) * fz - (a.root.position.z - camera.position.z) * fx > 0 ? 1 : -1;
          this.nudge(a, (fz / len) * side * dt * 1.6, (-fx / len) * side * dt * 1.6);
        }
      }
      const ra = a.data.size * Math.min(0.6, 0.18 + a.data.aspect * 0.3) + (a.arrival ? 1.6 : 0);
      for (let j = i + 1; j < all.length; j++) {
        const b = all[j]!;
        const dx = b.root.position.x - a.root.position.x, dz = b.root.position.z - a.root.position.z;
        const min = ra + b.data.size * Math.min(0.6, 0.18 + b.data.aspect * 0.3) + (b.arrival ? 1.6 : 0);
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min) continue;
        const moveA = roams(a) ? 1 : 0, moveB = roams(b) ? 1 : 0;
        if (moveA + moveB === 0) continue;
        const d = Math.sqrt(d2);
        const push = ((min - d) * k) / (moveA + moveB);
        const nx = d > 0.01 ? dx / d : Math.cos(i), nz = d > 0.01 ? dz / d : Math.sin(i);
        if (moveA) this.nudge(a, -nx * push, -nz * push);
        if (moveB) this.nudge(b, nx * push, nz * push);
      }
    }
  }
  private _crowd: Creature[] = [];
  private quietUntil = 0;

  private nudge(c: Creature, dx: number, dz: number) {
    const x = c.root.position.x + dx, z = c.root.position.z + dz;
    if (blockedPoint(x, z, this.colliders)) return;
    c.root.position.x = x;
    c.root.position.z = z;
    c.groundY = groundHeight(x, z);
    c.root.position.y = c.groundY;
  }

  /** Is this one between the camera and what the camera is looking at? */
  private blocksView(c: Creature, eye: THREE.Vector3, focus: THREE.Vector3): boolean {
    const fx = focus.x - eye.x, fz = focus.z - eye.z;
    const len = Math.hypot(fx, fz) || 1;
    const dx = c.root.position.x - eye.x, dz = c.root.position.z - eye.z;
    const along = (dx * fx + dz * fz) / len, aside = Math.abs(dx * fz - dz * fx) / len;
    const half = c.data.size * Math.min(0.6, 0.15 + c.data.aspect * 0.35);
    if (along < -half || along > len - 0.7 - half * 0.5) return false;
    // Flyers pass overhead; only the ones down at eye level get in the way.
    if (c.root.position.y - c.groundY > eye.y + 0.4) return false;
    // The view widens with distance, so something close to the lens hides much more.
    return aside < half + 0.35 + Math.max(0, 1.6 - along) * 0.3;
  }

  update(dt: number, t: number, player: THREE.Vector3, camera: THREE.Camera, now = performance.now(), focus = player) {
    const cfg = TIER_CONFIG[this.tier];
    camera.getWorldDirection(_fwd);
    this.giveSpace(dt, player, camera, focus);
    for (const c of this.list.values()) {
      const d = c.data;
      const root = c.root;
      let moving = 0;
      let wheelSpeed = 0;
      // A walker drawn without legs bounces along instead.
      const hops = d.behavior === "hopper" || (d.behavior === "walker" && c.actor !== null && !c.actor.hasLegs);
      let groundY = c.groundY;

      if (d.behavior === "walker" || d.behavior === "hopper") {
        const following = this.follow(c, player, dt);
        if (c.wait > 0) {
          c.wait -= dt;
          if (c.wait <= 0) this.pickTarget(c);
        } else {
          const dx = c.target.x - root.position.x, dz = c.target.z - root.position.z;
          const dist = Math.hypot(dx, dz);
          c.walked += dt;
          if (dist < 0.3 || c.walked > 25) {
            // There, or stuck behind something: rest, then go somewhere else.
            c.walked = 0;
            c.wait = rand(1, 4);
          } else {
            const hopping = hops;
            const sp = following ? (hopping ? 8.4 : 6.8) : c.speed * (hopping ? 1.6 : 1) * Math.max(0.7, Math.min(1.6, d.size));
            const step = hopping ? (c.hopT > 0 ? sp * dt : 0) : sp * dt;
            // Walk around the tree, houses and pond, not through them.
            let toward = Math.atan2(dx, dz);
            if (!following && c.actor && !blockedPoint(root.position.x, root.position.z, this.colliders)) {
              for (const turn of AROUND) {
                const a = toward + turn * c.side;
                if (blockedPoint(root.position.x + Math.sin(a) * 0.4, root.position.z + Math.cos(a) * 0.4, this.colliders)) continue;
                toward = a;
                break;
              }
            }
            if (step > 0) {
              root.position.x += Math.sin(toward) * step;
              root.position.z += Math.cos(toward) * step;
              groundY = groundHeight(root.position.x, root.position.z);
              c.groundY = groundY;
              root.position.y = groundY;
            }
            c.heading = angleLerp(c.heading, toward, Math.min(1, dt * 4));
            moving = 1;
            if (hopping && c.hopT <= 0 && c.landT <= 0.15) c.hopT = HOP_DURATION;
          }
        }
      } else if (d.behavior === "flyer") {
        c.orbit += dt * 0.35 * c.speed;
        const r = 4 + Math.sin(c.phase) * 1.5;
        const x = c.home.x + Math.cos(c.orbit) * r, z = c.home.z + Math.sin(c.orbit) * r;
        const fly = Math.min(1, c.spawnT * 1.2);
        groundY = groundHeight(x, z);
        c.groundY = groundY;
        root.position.set(x, groundY + fly * (2.6 + Math.sin(t * 1.5 + c.phase) * 0.65), z);
        c.heading = Math.atan2(-Math.sin(c.orbit), Math.cos(c.orbit));
        moving = 1;
      } else if (d.behavior === "vehicle") {
        const lane = RING_RADIUS + (c.phase % 1 > 0.5 ? 0.6 : -0.6);
        wheelSpeed = 3.2 * c.speed;
        c.orbit += (dt * wheelSpeed) / lane;
        const x = Math.cos(c.orbit) * lane, z = Math.sin(c.orbit) * lane;
        groundY = groundHeight(x, z);
        c.groundY = groundY;
        root.position.set(x, groundY + Math.abs(Math.sin(t * 11 + c.phase)) * 0.035, z);
        c.heading = Math.atan2(-Math.sin(c.orbit), Math.cos(c.orbit));
        moving = 1;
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

      if (d.behavior === "walker" && !hops) {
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
      } else if (hops) {
        if (c.hopT > 0) {
          c.hopT -= dt;
          if (c.hopT <= 0) {
            c.hopT = 0;
            c.landT = 1;
          } else {
            hoppingNow = true;
            hopFrac = 1 - c.hopT / HOP_DURATION;
            p.position.y = Math.sin(hopFrac * Math.PI) * (d.behavior === "hopper" ? 0.6 : 0.34) * Math.max(0.65, Math.min(1.8, d.size));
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

      // Drawings say hello with a swoop, a wheelie, a bow or a jump.
      if (c.reactT > 0) {
        c.reactT = Math.max(0, c.reactT - dt * 1.25);
        const k = 1 - c.reactT;
        const decay = 1 - k;
        const arc = Math.sin(k * Math.PI);
        if (d.behavior === "flyer") {
          p.position.y -= arc * 0.92;
          p.rotation.z += Math.sin(k * Math.PI * 2) * 0.68;
        } else if (d.behavior === "vehicle") {
          p.position.y += arc * 0.32;
          p.rotation.x -= arc * 0.4;
        } else if (d.behavior === "still") {
          p.rotation.x += arc * 0.3;
        } else {
          p.position.y += arc * (hops ? 1.25 : 0.75);
          p.rotation.y += k * k * (3 - 2 * k) * Math.PI * 2;
          p.rotation.z += Math.sin(k * Math.PI * 4) * decay * 0.24;
        }
        const wobble = Math.sin(k * Math.PI * 5) * decay * 0.22;
        sy *= 1 + wobble;
        sx *= 1 - wobble * 0.7;
        sz *= 1 - wobble * 0.7;
      }

      // Standing between the camera and the action? Duck!
      const inTheWay = !c.arrival && this.blocksView(c, camera.position, focus);
      c.duck += ((inTheWay ? 1 : 0) - c.duck) * Math.min(1, dt * 9);
      if (c.duck > 0.01) {
        sx *= 1 - c.duck * 0.45;
        sy *= 1 - c.duck * 0.75;
        sz *= 1 - c.duck * 0.45;
      }

      p.scale.set(sx, sy, sz);

      if (c.arrival) this.updateArrival(c, dt, now);

      // Spawn: pop in with an elastic overshoot.
      if (c.spawnT < 1) {
        c.spawnT = Math.min(1, c.spawnT + dt * 0.9);
        const s = c.spawnT;
        const e = s === 1 ? 1 : 1 - Math.pow(2, -10 * s) * Math.cos(s * Math.PI * 4.5);
        p.scale.multiplyScalar(Math.max(0.001, e));
        p.rotation.y += (1 - s) * Math.PI * 3;
      }

      const yaw = c.heading + FORWARD_OFFSET[d.facing];
      if (c.arrival) root.rotation.y = c.arrival.yaw;
      else if (c.actor) {
        const want = flatteringYaw(yaw, Math.atan2(camera.position.x - root.position.x, camera.position.z - root.position.z), d.facing, moving === 0);
        root.rotation.y = angleLerp(root.rotation.y, want, Math.min(1, dt * 7));
      } else root.rotation.y = yaw;

      // Name tag and greeting (squared distance avoids sqrt per creature).
      const distSq = root.position.distanceToSquared(player);
      if (distSq < GREET_DIST_SQ && now - c.greetedAt > 20000 && now > this.quietUntil) {
        this.quietUntil = now + 2600; // one hello at a time
        c.greetedAt = now;
        c.bubbleUntil = now + 5000;
        c.greetT = 1;
        if (c.actor && (d.behavior === "walker" || d.behavior === "hopper")) {
          // Stop and turn to say hello.
          c.wait = Math.max(c.wait, 4.5);
          c.lookAt = now + 4500;
        }
        this.onGreet(d);
      }
      if (c.actor && now < c.lookAt && !c.arrival) {
        const toward = Math.atan2(player.x - root.position.x, player.z - root.position.z);
        c.heading = angleLerp(c.heading, toward - FORWARD_OFFSET[d.facing], Math.min(1, dt * 5));
      }

      if (c.actor) {
        const a = c.actor;
        a.lod(distSq, cfg);
        const ry = root.rotation.y;
        const spin = dt > 0 ? Math.atan2(Math.sin(ry - c.lastYaw), Math.cos(ry - c.lastYaw)) / Math.max(dt, 1 / 120) : 0;
        c.lastYaw = ry;
        const dx = player.x - root.position.x, dz = player.z - root.position.z;
        const cos = Math.cos(ry), sin = Math.sin(ry);
        a.update({
          dt, t, now,
          moving: hops || d.behavior === "flyer" || d.behavior === "vehicle" ? 0 : moving,
          air: hoppingNow ? Math.sin(hopFrac * Math.PI) : 0,
          flying: d.behavior === "flyer",
          talking: now < c.bubbleUntil - 2600,
          wave: c.greetT,
          joy: c.reactT,
          spin: Math.max(-4, Math.min(4, spin)),
          distSq,
          seen: distSq < 25 || (root.position.x - camera.position.x) * _fwd.x + (root.position.z - camera.position.z) * _fwd.z > -d.size * 2,
          playerX: (dx * cos - dz * sin) / d.size,
          playerY: (player.y + 1.1 - root.position.y) / d.size,
          playerZ: (dx * sin + dz * cos) / d.size,
        });
        const altitude = Math.max(0, root.position.y - groundY + p.position.y);
        const shrink = (c.spawnT < 1 ? Math.min(1, c.spawnT * 1.5) : 1) / (1 + altitude * 0.35);
        a.shadow.visible = !c.arrival;
        a.shadow.position.y = groundY - root.position.y + 0.028;
        a.shadow.scale.set(a.shadowX * shrink, 1, a.shadowZ * shrink);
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
          root.position.x,
          root.position.y,
          root.position.z,
          root.rotation.y,
          p.position.y,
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
        this.visibleLabelCount += showLabel ? 1 : -1;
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
