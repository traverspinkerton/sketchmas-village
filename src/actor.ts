/**
 * Acting for drawings with a puppet body: walking, waving, flapping, blinking,
 * talking and the dangly bits that follow along. Only parts the child really
 * drew ever move; nothing is added except googly eyes on faceless creatures.
 */
import * as THREE from "three";
import { createCartoonBodyMaterial, getShared, makeEyeUnit, mergePainted, paintGeoPart, type CartoonLodThresholds, type EyeUnit } from "./cartoon.ts";
import { buildPuppet, skin, type Bone, type Puppet, type PuppetOptions } from "./puppet.ts";
import type { Creation, Rig } from "./shared.ts";

type Img = CanvasImageSource & { width: number; height: number };

export interface ActorInput {
  dt: number;
  t: number;
  now: number;
  /** 0 standing, 1 walking. */
  moving: number;
  /** 0 on the ground, 1 at the top of a hop. */
  air: number;
  flying: boolean;
  talking: boolean;
  /** 1 -> 0 while waving hello. */
  wave: number;
  /** 1 -> 0 while jumping for joy. */
  joy: number;
  /** Turning speed, so loose parts swing outward. */
  spin: number;
  distSq: number;
  /** False when far off-screen: the pose is kept as it is. */
  seen: boolean;
  /** Player's head in the actor's own space (height 1). */
  playerX: number;
  playerY: number;
  playerZ: number;
}

const damp = (from: number, to: number, rate: number, dt: number) => from + (to - from) * (1 - Math.exp(-rate * dt));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

let mouthGeo: THREE.BufferGeometry | null = null;
/** A little open mouth (ink rim, dark inside, tongue) for drawings whose own mouth is just a line. */
function getMouthGeo(): THREE.BufferGeometry {
  mouthGeo ??= mergePainted([
    paintGeoPart(new THREE.SphereGeometry(1, 14, 10), "#191222", 0, 0, -0.06, 1.16, 1.16, 0.2),
    paintGeoPart(new THREE.SphereGeometry(1, 14, 10), "#6d1f33", 0, 0, 0, 0.98, 0.96, 0.22),
    paintGeoPart(new THREE.SphereGeometry(1, 10, 8), "#ff8fa3", 0, -0.46, 0.06, 0.58, 0.42, 0.2),
  ]);
  return mouthGeo;
}

export class Actor {
  readonly group = new THREE.Group();
  readonly bodyMesh: THREE.Mesh;
  readonly shadow: THREE.Mesh;
  readonly shadowX: number;
  readonly shadowZ: number;
  readonly puppet: Puppet;
  /** Has legs to walk on; everyone else hops along. */
  readonly hasLegs: boolean;
  private outline: THREE.Mesh;
  private face = new THREE.Group();
  private googly: EyeUnit[] = [];
  private mouth: THREE.Mesh | null = null;
  private head: Bone;
  private waver: Bone | null = null;
  private waveTurn = 0;
  private nextBlink = performance.now() + 1500 + Math.random() * 3000;
  private blinkT = 0;
  private talk = 0;
  private frame = Math.floor(Math.random() * 8);
  private phase = Math.random() * 10;
  private lag = 0;
  private lagV = 0;

  constructor(private data: Creation, image: Img, rig: Rig, opts: PuppetOptions) {
    const res = getShared();
    const p = (this.puppet = buildPuppet(image, rig, opts));
    this.group.scale.setScalar(data.size);
    this.bodyMesh = new THREE.Mesh(p.geometry, createCartoonBodyMaterial(p.texture));
    this.bodyMesh.castShadow = true;
    this.bodyMesh.userData.creationId = data.id;
    this.outline = new THREE.Mesh(p.geometry, res.outlineMat);
    this.group.add(this.bodyMesh, this.outline, this.face);
    this.face.matrixAutoUpdate = false;

    this.hasLegs = p.bones.some((b) => b.role === "leg");
    this.head = p.bones.find((b) => b.role === "head") ?? p.bones[0]!;

    // Wave with the freest arm (or wing), swinging it up and outward.
    const hands = p.bones.filter((b) => (b.role === "arm" || b.role === "wing") && b.freedom > 0.3);
    hands.sort((a, b) => b.freedom - a.freedom || b.side - a.side);
    this.waver = hands[0] ?? null;
    if (this.waver) {
      const now = Math.atan2(this.waver.dy, this.waver.dx);
      const up = this.waver.side > 0 ? 0.95 : Math.PI - 0.95;
      this.waveTurn = Math.max(-2, Math.min(2, wrap(up - now))) * Math.min(1, 0.35 + this.waver.freedom * 0.65);
    }

    if (data.googlyEyes && rig.eyes.length === 0) {
      const s = p.faceSpot;
      const sides = data.facing === "front" ? [1] : [1, -1];
      for (const z of sides) {
        for (const x of [-1, 1]) {
          const eye = makeEyeUnit(res, new THREE.Vector3(s.x + x * s.r * 1.08, s.y, (s.z + s.r * 0.1) * z), z > 0 ? 0 : Math.PI, s.r, 0);
          this.face.add(eye.group);
          this.googly.push(eye);
        }
      }
    }
    if (p.mouth && !p.mouth.open && data.facing === "front" && p.mouth.w > 0.035) {
      this.mouth = new THREE.Mesh(getMouthGeo(), res.vertexBasicMat);
      this.mouth.position.set(p.mouth.x, p.mouth.y, p.mouth.z);
      this.mouth.visible = false;
      this.mouth.scale.setScalar(0.01); // share cards measure hidden parts too
      this.face.add(this.mouth);
    }

    this.shadow = new THREE.Mesh(res.shadowGeo, data.behavior === "flyer" ? res.flyerShadowMat : res.shadowMat);
    this.shadowX = Math.max(0.6, p.aspect * 1.1) * data.size;
    this.shadowZ = Math.max(0.55, p.depth * 3.4) * data.size;
    this.shadow.scale.set(this.shadowX, 1, this.shadowZ);
    this.shadow.position.y = 0.028;
  }

  dispose() {
    this.puppet.geometry.dispose();
    this.puppet.texture.dispose();
    (this.bodyMesh.material as THREE.Material).dispose();
  }

  /** Everything switched on, e.g. before a photo. */
  fullDetail() {
    this.outline.visible = true;
    this.face.visible = true;
  }

  lod(distSq: number, lod: CartoonLodThresholds) {
    this.outline.visible = distSq < lod.outlineDistSq;
    this.face.visible = distSq < lod.faceDistSq;
    this.bodyMesh.castShadow = lod.shadowCastDistSq > 0 && distSq < lod.shadowCastDistSq;
  }

  update(i: ActorInput) {
    const p = this.puppet, { dt, t } = i;
    const f = this.phase;
    const side = this.data.facing !== "front";

    // Blink: the child's own eyes squeeze shut.
    if (this.blinkT > 0) this.blinkT = Math.max(0, this.blinkT - dt * 6);
    else if (i.now >= this.nextBlink) {
      this.blinkT = 1;
      this.nextBlink = i.now + (Math.random() < 0.2 ? 350 : 2200 + Math.random() * 3600);
    }
    p.blink = this.blinkT > 0 ? Math.min(1, Math.sin(this.blinkT * Math.PI) * 1.35) : i.joy > 0.25 && i.joy < 0.85 ? 0.8 : 0;

    // Talk: syllables, not a metronome.
    this.talk = damp(this.talk, i.talking ? 1 : 0, 12, dt);
    const syllable = Math.max(0, Math.sin(t * 17 + f) * 0.6 + Math.sin(t * 10.3 + f * 2) * 0.5);
    p.jawOpen = this.talk * (syllable * 1.1 - 0.45) + i.joy * 0.3;
    if (this.mouth && p.mouth) {
      const open = Math.max(this.talk * syllable, i.joy > 0.2 ? 0.8 : 0);
      this.mouth.visible = open > 0.08;
      const w = Math.min(0.09, p.mouth.w * 0.42);
      this.mouth.scale.set(w * (1 - open * 0.15), w * (0.18 + open * 0.75), w);
    }

    // Loose parts trail behind whatever the body does.
    const pull = i.spin * 0.35 + (i.moving > 0 ? Math.sin(t * 9.5 + f) * 0.16 : 0) - i.air * 0.25;
    this.lagV += ((pull - this.lag) * 90 - this.lagV * 9) * dt;
    this.lag = Math.max(-0.7, Math.min(0.7, this.lag + this.lagV * dt));

    const step = t * 9.5 + f;
    const breathe = Math.sin(t * 2.2 + f);
    for (const b of p.bones) {
      const free = b.freedom;
      let turn = 0, fold = 0;
      switch (b.role) {
        case "head":
          turn = Math.sin(t * 0.9 + f) * 0.06 + this.talk * Math.sin(t * 7 + f) * 0.05 + i.wave * 0.13 * (this.waver?.side ?? 1);
          if (i.moving > 0) turn += Math.sin(step) * 0.055;
          fold = this.talk * (syllable - 0.4) * 0.1 - i.joy * 0.12;
          break;
        case "leg": {
          const gait = Math.sin(step + (b.order % 4 === 1 || b.order % 4 === 2 ? Math.PI : 0));
          const amp = 0.45 + free * 0.4;
          if (side) turn = gait * 0.55 * (0.4 + free * 0.6) * i.moving;
          else {
            fold = gait * amp * i.moving;
            turn = b.side * 0.05 * i.moving;
          }
          if (i.air > 0) {
            fold -= i.air * 0.5;
            turn += b.side * i.air * 0.22 * free;
          }
          if (i.flying) {
            turn += Math.sin(t * 3 + f + b.order) * 0.14;
            fold -= 0.3;
          }
          break;
        }
        case "arm": {
          const swing = Math.sin(step + (b.order % 2 ? 0 : Math.PI));
          turn = b.side * breathe * 0.07 * free;
          if (side) turn += swing * 0.4 * free * i.moving;
          else fold = swing * (0.25 + free * 0.45) * i.moving;
          turn += b.side * (i.air * 0.6 + i.joy * 1.15 * Math.abs(Math.sin(i.joy * 12))) * free;
          if (i.flying) turn += b.side * Math.sin(t * 2.6 + f) * 0.22 * free;
          if (this.talk > 0.05 && i.wave <= 0) turn += b.side * Math.sin(t * 5 + b.order * 2) * 0.2 * free * this.talk;
          break;
        }
        case "wing": {
          const busy = i.flying || i.joy > 0 || i.air > 0;
          const flap = Math.sin(t * (busy ? 13 : 2.4) + f);
          if (side) turn = flap * (busy ? 0.5 : 0.08) * b.side;
          else {
            fold = flap * (busy ? 0.75 : 0.12) * (0.45 + free * 0.55) - (busy ? 0.15 : 0.05);
            turn = -b.side * flap * (busy ? 0.16 : 0.03);
          }
          break;
        }
        case "tail":
          turn = Math.sin(t * (i.moving || i.wave || i.joy ? 7 : 3.2) + f) * (0.12 + free * 0.2) + this.lag * 0.4;
          fold = Math.cos(t * 2.6 + f) * 0.18 * free;
          break;
        case "floppy":
          turn = (this.lag * 0.85 + Math.sin(t * 1.7 + f + b.order * 1.3) * 0.07) * (0.35 + free * 0.65);
          fold = Math.sin(t * 2.1 + b.order) * 0.07 * free - i.air * 0.2;
          break;
        default:
          break;
      }
      if (b === this.waver && i.wave > 0) {
        // Up, wiggle-wiggle-wiggle, down.
        const up = Math.min(1, Math.min(1 - i.wave, i.wave) * 6);
        const wiggle = Math.sin(t * 13) * 0.34 * up;
        turn = this.waveTurn * up + wiggle;
        fold = 0.25 * up;
      }
      const rate = b.role === "wing" || b.role === "leg" ? 40 : 14;
      b._turn = damp(b._turn, turn, rate, dt);
      b._fold = damp(b._fold, fold, rate, dt);
    }
    // Things without moving parts (cupcakes, trees, presents) dance with their whole body.
    const stiff = p.bones.length < 2 ? 1 : 0.25;
    p.bend = (Math.sin(t * 1.7 + f) * 0.05 + this.lag * 0.18 + this.talk * Math.sin(t * 8 + f) * 0.06 + i.joy * Math.sin(t * 16) * 0.12) * stiff;

    for (const eye of this.googly) {
      eye.group.scale.y = eye.group.scale.x * (1 - Math.min(0.92, p.blink));
      const dx = i.playerX - eye.anchor.x, dy = i.playerY - eye.anchor.y, dz = i.playerZ - eye.anchor.z;
      const l = Math.hypot(dx, dy, dz) || 1;
      const look = eye.pupilPivot.position;
      look.x = damp(look.x, Math.max(-0.26, Math.min(0.26, ((dx * eye.right.x + dz * eye.right.z) / l) * 0.36)), 8, dt);
      look.y = damp(look.y, Math.max(-0.22, Math.min(0.22, (dy / l) * 0.3)), 8, dt);
    }

    // Far-away friends are drawn with fewer poses per second.
    this.frame++;
    const every = i.distSq < 144 ? 1 : i.distSq < 500 ? 2 : i.distSq < 1200 ? 4 : 9;
    if (!i.seen || this.frame % every !== 0) return;
    skin(p);
    const m = this.head.m;
    this.face.matrix.set(m[0]!, m[1]!, m[2]!, m[3]!, m[4]!, m[5]!, m[6]!, m[7]!, m[8]!, m[9]!, m[10]!, m[11]!, 0, 0, 0, 1);
    this.face.matrixWorldNeedsUpdate = true;
  }
}
