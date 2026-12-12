import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Theme } from "./theme.ts";
import { DEFAULT_CHARACTER_ID, sanitizeCharacterId, type CharacterId } from "./shared.ts";
import { graphicsUniforms } from "./graphics.ts";

export interface CharacterMeta {
  id: CharacterId;
  label: string;
  emoji: string;
  /** Soft card tint used in the character picker UI. */
  swatch: string;
  /** Short friendly dance toast when no nearby friends wave back. */
  danceToast: string;
}

export const CHARACTERS: readonly CharacterMeta[] = [
  { id: "penguin", label: "Penguin", emoji: "🐧", swatch: "#dbe9ff", danceToast: "🐧 Happy penguin dance!" },
  { id: "bunny", label: "Bunny", emoji: "🐰", swatch: "#ffe4ee", danceToast: "🐰 Happy bunny hop!" },
  { id: "bear", label: "Bear", emoji: "🐻", swatch: "#f7e5cf", danceToast: "🐻 Cozy bear wiggle!" },
  { id: "fox", label: "Fox", emoji: "🦊", swatch: "#ffe5d1", danceToast: "🦊 Playful fox spin!" },
  { id: "cat", label: "Cat", emoji: "🐱", swatch: "#e6e8fb", danceToast: "🐱 Purr-fect kitty dance!" },
  { id: "frog", label: "Frog", emoji: "🐸", swatch: "#ddf6df", danceToast: "🐸 Ribbit boogie!" },
] as const;

export const SCARF_SWATCHES: readonly { hex: string; label: string }[] = [
  { hex: "#e63946", label: "Berry Red" },
  { hex: "#ff9f1c", label: "Sunny Orange" },
  { hex: "#ffbe0b", label: "Buttercup" },
  { hex: "#2a9d8f", label: "Pine Teal" },
  { hex: "#3a86ff", label: "Sky Blue" },
  { hex: "#8e5cd9", label: "Grape Purple" },
  { hex: "#ff70a6", label: "Bubblegum Pink" },
  { hex: "#06d6a0", label: "Mint Green" },
];

export function getCharacterMeta(id: CharacterId): CharacterMeta {
  return CHARACTERS.find((c) => c.id === id) ?? CHARACTERS[0]!;
}

export function loadSavedCharacter(): CharacterId {
  try {
    return sanitizeCharacterId(localStorage.getItem("character"));
  } catch {
    return DEFAULT_CHARACTER_ID;
  }
}

export function saveCharacter(id: CharacterId): void {
  try {
    localStorage.setItem("character", id);
  } catch {}
}

export function loadSavedScarf(fallback: string): string {
  try {
    const raw = localStorage.getItem("scarf");
    if (raw && /^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  } catch {}
  return fallback;
}

export function saveScarf(hex: string): void {
  try {
    localStorage.setItem("scarf", hex.toLowerCase());
  } catch {}
}

// ---------------------------------------------------------------------------
// Shared geometry helpers (local player + visitors reuse geometries & 1 material)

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
  const g = geo;
  _pv3.set(px, py, pz);
  _pe.set(rx, ry, rz);
  _pq.setFromEuler(_pe);
  _ps3.set(sx, sy, sz);
  _pm4.compose(_pv3, _pq, _ps3);
  g.applyMatrix4(_pm4);
  _pcol.set(color);
  const n = g.attributes.position!.count;
  const arr = new Float32Array(n * 3);
  const r = _pcol.r,
    gr = _pcol.g,
    b = _pcol.b;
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

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false)!;
  for (let i = 0; i < parts.length; i++) parts[i]!.dispose();
  merged.computeBoundingSphere();
  return merged;
}

/** Expressive glossy cartoon eyes with double white catchlights. */
function addCuteEyes(
  parts: THREE.BufferGeometry[],
  ex: number,
  ey: number,
  ez: number,
  er = 0.062,
  eyeColor = "#171926",
) {
  const white = "#ffffff";
  for (const side of [-1, 1] as const) {
    const x = side * ex;
    // Slight inward/outward tilt is unnecessary for flattened domes facing +Z;
    // keep them crisp and facing forward so both catchlights read cleanly.
    parts.push(
      paintPart(new THREE.SphereGeometry(er, 14, 10), eyeColor, x, ey, ez, 0, 0, 0, 0.95, 1.08, 0.62),
      // Main sparkle (upper-right)
      paintPart(
        new THREE.SphereGeometry(er * 0.36, 10, 8),
        white,
        x + er * 0.28,
        ey + er * 0.32,
        ez + er * 0.56,
        0,
        0,
        0,
        1,
        1,
        0.5,
      ),
      // Tiny secondary sparkle (lower-left)
      paintPart(
        new THREE.SphereGeometry(er * 0.16, 8, 6),
        white,
        x - er * 0.26,
        ey - er * 0.24,
        ez + er * 0.58,
        0,
        0,
        0,
        1,
        1,
        0.5,
      ),
    );
  }
}

function addRosyCheeks(
  parts: THREE.BufferGeometry[],
  color: string,
  cx: number,
  cy: number,
  cz: number,
  yaw = 0.48,
  sx = 1.12,
  sy = 0.74,
) {
  parts.push(
    paintPart(new THREE.SphereGeometry(0.056, 10, 8), color, -cx, cy, cz, 0, -yaw, 0, sx, sy, 0.38),
    paintPart(new THREE.SphereGeometry(0.056, 10, 8), color, cx, cy, cz, 0, yaw, 0, sx, sy, 0.38),
  );
}

/** A thin oval sewn onto an ellipsoid. Keeps the tummy edge clean at any angle. */
function tummy(color: string, y: number, rx: number, ry: number, rz: number) {
  const g = new THREE.RingGeometry(0, 1, 32, 6);
  const pos = g.getAttribute("position");
  const normal = g.getAttribute("normal");
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i) * 0.69;
    const v = pos.getY(i) * 0.74 - 0.08;
    const w = Math.sqrt(1 - u * u - v * v);
    pos.setXYZ(i, u * rx, v * ry, w * rz + 0.012);
    _pv3.set(u / rx, v / ry, w / rz).normalize();
    normal.setXYZ(i, _pv3.x, _pv3.y, _pv3.z);
  }
  return paintPart(g, color, 0, y);
}

function addScarf(parts: THREE.BufferGeometry[], scarf: string, y = 1) {
  parts.push(
    paintPart(new THREE.TorusGeometry(0.358, 0.09, 10, 24), scarf, 0, y - 0.03, 0.01, Math.PI / 2, 0.08),
    paintPart(new THREE.TorusGeometry(0.35, 0.064, 8, 24), scarf, 0, y + 0.037, 0.01, Math.PI / 2, -0.08),
    paintPart(new THREE.SphereGeometry(0.105, 12, 8), scarf, 0.29, y - 0.04, -0.28),
    paintPart(new THREE.SphereGeometry(0.064, 12, 8), "#ffb71a", 0, y - 0.088, 0.437),
    paintPart(new THREE.SphereGeometry(0.018, 8, 5), "#fffbd8", -0.022, y - 0.065, 0.49),
  );
}

/** Knit scarf with a cream stripe and individual tassels. Local origin is the knot. */
function scarfEnd(scarf: string) {
  const parts = [
    paintPart(new THREE.SphereGeometry(1, 12, 10), scarf, 0, -0.26, 0, 0, 0, 0, 0.118, 0.36, 0.047),
    paintPart(new THREE.SphereGeometry(1, 10, 6), "#fff4cd", 0, -0.47, 0, 0, 0, 0, 0.105, 0.052, 0.045),
  ];
  for (let i = -2; i <= 2; i++) {
    parts.push(paintPart(new THREE.SphereGeometry(0.022, 6, 5), scarf, i * 0.037, -0.602, 0, 0, 0, i * 0.09, 1, 3.1, 1));
  }
  return mergeParts(parts);
}

function addHat(
  parts: THREE.BufferGeometry[],
  hat: Theme["hat"],
  scarf: string,
  opts?: { y?: number; z?: number; scale?: number },
) {
  const y = opts?.y ?? 0;
  const z = opts?.z ?? 0;
  const s = opts?.scale ?? 1;

  if (hat === "santa") {
    // Round cap with a folded crown that tips to one side, and a fluffy pom.
    const red = "#ee3448";
    parts.push(
      paintPart(new THREE.SphereGeometry(0.317 * s, 18, 12), red, 0, 1.557 + y, z - 0.028, 0, 0, -0.2, 1.02, 0.98, 1),
      paintPart(new THREE.SphereGeometry(0.147 * s, 14, 10), red, 0.139 * s, 1.77 + y, z - 0.083, 0, 0, -1, 0.88, 1.41, 1),
      paintPart(new THREE.SphereGeometry(0.109 * s, 14, 10), "#fffaf1", 0.312 * s, 1.766 + y, z - 0.185 * s),
      paintPart(new THREE.TorusGeometry(0.31 * s, 0.079 * s, 10, 24), "#fffaf1", 0, 1.536 + y, z, Math.PI / 2 - 0.18, -0.07),
    );
    // Tiny knit diamonds around the crown.
    for (let i = 0; i < 12; i++) {
      const a = i * Math.PI / 6;
      const h = 0.12 + Math.cos(a) * 0.04;
      const r = Math.sqrt(Math.max(0, (0.316 * s) ** 2 - h ** 2));
      parts.push(paintPart(new THREE.BoxGeometry(0.045, 0.045, 0.012), "#fff2d4",
        r * Math.sin(a), 1.557 + y + h, z - 0.028 + r * Math.cos(a), 0, a, Math.PI / 4));
    }
  } else if (hat === "beanie") {
    parts.push(
      paintPart(new THREE.SphereGeometry(0.339 * s, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2), scarf, 0, 1.5 + y, z),
      paintPart(new THREE.TorusGeometry(0.332 * s, 0.064 * s, 8, 22), scarf, 0, 1.51 + y, z, Math.PI / 2),
      paintPart(new THREE.TorusGeometry(0.319 * s, 0.018 * s, 6, 22), "#fff2d4", 0, 1.61 + y, z, Math.PI / 2),
      paintPart(new THREE.SphereGeometry(0.098 * s, 12, 8), "#fffaf1", 0, 1.51 + 0.37 * s + y, z),
    );
  } else if (hat === "sunhat") {
    parts.push(
      paintPart(new THREE.CylinderGeometry(0.48 * s, 0.5 * s, 0.045 * s, 18), "#f2d16b", 0, 1.56 + y, z),
      paintPart(new THREE.CylinderGeometry(0.26 * s, 0.31 * s, 0.22 * s, 14), "#f2d16b", 0, 1.68 + y, z),
      paintPart(new THREE.CylinderGeometry(0.315 * s, 0.318 * s, 0.065 * s, 14), scarf, 0, 1.61 + y, z),
    );
  } else if (hat === "witch") {
    parts.push(
      paintPart(new THREE.CylinderGeometry(0.55 * s, 0.56 * s, 0.045 * s, 18), "#4a2d6b", 0, 1.56 + y, z),
      paintPart(new THREE.ConeGeometry(0.29 * s, 0.72 * s, 14), "#4a2d6b", 0, 1.93 + y, z, 0, 0, 0.14),
      paintPart(new THREE.CylinderGeometry(0.285 * s, 0.30 * s, 0.06 * s, 14), scarf, 0, 1.61 + y, z),
    );
  }
}

// ---------------------------------------------------------------------------
// Per-character builders

interface CharacterGeometry {
  torso: THREE.BufferGeometry;
  head: THREE.BufferGeometry;
  eyes: THREE.BufferGeometry;
  eyeY: number;
  tail?: THREE.BufferGeometry;
}

const HEAD_Y = 1.29;
const TAIL_Y = 0.33;
const TAIL_Z = -0.38;

function assemble(
  torso: THREE.BufferGeometry[], face: THREE.BufferGeometry[], eyeX: number, eyeY: number,
  eyeZ: number, radius: number, tail?: THREE.BufferGeometry[],
): CharacterGeometry {
  const eyes: THREE.BufferGeometry[] = [];
  addCuteEyes(eyes, eyeX, 0, eyeZ, radius);
  return {
    torso: mergeParts(torso),
    head: mergeParts(face).translate(0, -HEAD_Y, 0),
    eyes: mergeParts(eyes),
    eyeY: eyeY - HEAD_Y,
    tail: tail && mergeParts(tail).translate(0, -TAIL_Y, -TAIL_Z),
  };
}

interface CharacterSpec {
  armPos: [number, number, number];
  footPos: [number, number, number];
  buildBody: (hat: Theme["hat"], scarf: string) => CharacterGeometry;
  buildArm: () => THREE.BufferGeometry;
  buildFoot: () => THREE.BufferGeometry;
}

const CHARACTER_SPECS: Record<CharacterId, CharacterSpec> = {
  penguin: {
    armPos: [0.45, 0.80, 0.02],
    footPos: [0.18, 0.055, 0.12],
    buildBody(hat, scarf) {
      const navy = "#262c47",
        white = "#fcfdff",
        beakTop = "#ff9d1c",
        beakBot = "#f07c14",
        cheek = "#ff8fa3";
      const torso: THREE.BufferGeometry[] = [
        // Plump torso, bright belly & little tail stub
        paintPart(new THREE.SphereGeometry(0.49, 20, 14), navy, 0, 0.59, 0, 0, 0, 0, 1.0, 1.12, 0.94),
        tummy(white, 0.59, 0.49, 0.549, 0.461),
        paintPart(new THREE.ConeGeometry(0.11, 0.22, 10), navy, 0, 0.34, -0.46, -1.25),
      ];
      const parts: THREE.BufferGeometry[] = [
        // Head dome (slightly back so the heart-shaped white face mask sits cleanly proud with zero bleed-through)
        paintPart(new THREE.SphereGeometry(0.365, 22, 16), navy, 0, 1.29, -0.01, 0, 0, 0, 1.03, 0.96, 0.95),
        // Classic heart-shaped white face mask (left lobe, right lobe, lower cheek/chin fill)
        paintPart(new THREE.SphereGeometry(0.205, 16, 12), white, -0.112, 1.29, 0.245, 0, 0, 0, 0.94, 1.04, 0.62),
        paintPart(new THREE.SphereGeometry(0.205, 16, 12), white, 0.112, 1.29, 0.245, 0, 0, 0, 0.94, 1.04, 0.62),
        paintPart(new THREE.SphereGeometry(0.25, 18, 12), white, 0, 1.185, 0.235, 0, 0, 0, 1.12, 0.70, 0.58),
        // Sculpted cute rounded two-part bill (smiling & friendly instead of a pointy cone)
        paintPart(new THREE.SphereGeometry(0.082, 14, 10), beakTop, 0, 1.232, 0.405, 0.14, 0, 0, 1.22, 0.54, 1.32),
        paintPart(new THREE.SphereGeometry(0.064, 12, 8), beakBot, 0, 1.198, 0.388, -0.10, 0, 0, 1.02, 0.44, 0.95),
      ];
      addRosyCheeks(parts, cheek, 0.215, 1.215, 0.335, 0.45, 1.12, 0.75);
      addScarf(torso, scarf, 1.0);
      addHat(parts, hat, scarf);
      return assemble(torso, parts, 0.132, 1.315, 0.362, 0.062);
    },
    buildArm() {
      return paintPart(new THREE.SphereGeometry(0.20, 14, 10), "#262c47", 0, -0.17, 0, 0, 0, 0, 0.43, 1.34, 0.71);
    },
    buildFoot() {
      return paintPart(new THREE.SphereGeometry(0.13, 10, 8), "#ff9818", 0, 0, 0, 0, 0, 0, 1.05, 0.42, 1.48);
    },
  },

  bunny: {
    armPos: [0.43, 0.79, 0.02],
    footPos: [0.18, 0.058, 0.12],
    buildBody(hat, scarf) {
      const fur = "#fcf7f2",
        belly = "#ffffff",
        pink = "#ffb3c6",
        nose = "#ff7aa2",
        cheek = "#ff9ebb";
      const torso: THREE.BufferGeometry[] = [
        // Cozy torso, bright tummy & fluffy cotton-ball tail
        paintPart(new THREE.SphereGeometry(0.47, 20, 14), fur, 0, 0.58, 0, 0, 0, 0, 0.98, 1.10, 0.94),
        tummy(belly, 0.58, 0.461, 0.517, 0.442),
        paintPart(new THREE.SphereGeometry(0.15, 12, 10), belly, 0, 0.36, -0.45),
      ];
      const parts: THREE.BufferGeometry[] = [
        // Round bunny head
        paintPart(new THREE.SphereGeometry(0.37, 22, 16), fur, 0, 1.29, 0, 0, 0, 0, 1.04, 0.95, 0.96),
        // Tall twin bunny ears (spaced gently outward so seasonal hats sit cutely between them)
        paintPart(new THREE.SphereGeometry(0.115, 12, 10), fur, -0.20, 1.78, -0.02, 0.08, 0, 0.20, 0.85, 2.35, 0.52),
        paintPart(new THREE.SphereGeometry(0.078, 10, 8), pink, -0.20, 1.77, 0.015, 0.08, 0, 0.20, 0.72, 2.0, 0.36),
        paintPart(new THREE.SphereGeometry(0.115, 12, 10), fur, 0.205, 1.77, -0.02, 0.08, 0, -0.26, 0.85, 2.35, 0.52),
        paintPart(new THREE.SphereGeometry(0.078, 10, 8), pink, 0.205, 1.76, 0.015, 0.08, 0, -0.26, 0.72, 2.0, 0.36),
        // Soft bunny muzzle puffs & pink button nose
        paintPart(new THREE.SphereGeometry(0.095, 12, 10), belly, -0.068, 1.21, 0.345, 0, 0, 0, 1.05, 0.82, 0.72),
        paintPart(new THREE.SphereGeometry(0.095, 12, 10), belly, 0.068, 1.21, 0.345, 0, 0, 0, 1.05, 0.82, 0.72),
        paintPart(new THREE.SphereGeometry(0.052, 10, 8), nose, 0, 1.255, 0.395, 0, 0, 0, 1.18, 0.80, 0.75),
      ];
      addRosyCheeks(parts, cheek, 0.225, 1.225, 0.305, 0.52, 1.10, 0.72);
      addScarf(torso, scarf, 1.0);
      addHat(parts, hat, scarf, { y: 0.02, scale: 0.78, z: -0.04 });
      return assemble(torso, parts, 0.142, 1.325, 0.332, 0.062);
    },
    buildArm() {
      return paintPart(new THREE.SphereGeometry(0.17, 12, 10), "#fcf7f2", 0, -0.14, 0, 0, 0, 0, 0.52, 1.15, 0.58);
    },
    buildFoot() {
      return paintPart(new THREE.SphereGeometry(0.135, 10, 8), "#fcf7f2", 0, 0, 0, 0, 0, 0, 0.95, 0.45, 1.55);
    },
  },

  bear: {
    armPos: [0.47, 0.79, 0.02],
    footPos: [0.19, 0.062, 0.11],
    buildBody(hat, scarf) {
      const fur = "#a86c43",
        muzzle = "#f5dfc4",
        innerEar = "#d9a97c",
        nose = "#2a1e1a",
        cheek = "#f28482";
      const torso: THREE.BufferGeometry[] = [
        // Chunky teddy torso, cream tummy & little pom tail
        paintPart(new THREE.SphereGeometry(0.50, 20, 14), fur, 0, 0.58, 0, 0, 0, 0, 1.02, 1.08, 0.96),
        tummy(muzzle, 0.58, 0.51, 0.54, 0.48),
        paintPart(new THREE.SphereGeometry(0.11, 10, 8), fur, 0, 0.35, -0.47),
      ];
      const parts: THREE.BufferGeometry[] = [
        // Round teddy head
        paintPart(new THREE.SphereGeometry(0.38, 22, 16), fur, 0, 1.29, 0, 0, 0, 0, 1.04, 0.96, 0.96),
        // Round teddy ears
        paintPart(new THREE.SphereGeometry(0.145, 12, 10), fur, -0.328, 1.56, -0.02, 0, 0, 0, 1.0, 1.0, 0.65),
        paintPart(new THREE.SphereGeometry(0.145, 12, 10), fur, 0.328, 1.56, -0.02, 0, 0, 0, 1.0, 1.0, 0.65),
        paintPart(new THREE.SphereGeometry(0.082, 10, 8), innerEar, -0.328, 1.56, 0.03, 0, 0, 0, 1.0, 1.0, 0.50),
        paintPart(new THREE.SphereGeometry(0.082, 10, 8), innerEar, 0.328, 1.56, 0.03, 0, 0, 0, 1.0, 1.0, 0.50),
        // Cozy cream snout, espresso button nose & tiny teddy smile line
        paintPart(new THREE.SphereGeometry(0.155, 16, 12), muzzle, 0, 1.215, 0.325, 0, 0, 0, 1.12, 0.82, 0.78),
        paintPart(new THREE.SphereGeometry(0.056, 12, 8), nose, 0, 1.258, 0.435, 0, 0, 0, 1.25, 0.85, 0.75),
        paintPart(new THREE.SphereGeometry(0.022, 8, 6), nose, 0, 1.212, 0.436, 0, 0, 0, 0.55, 1.1, 0.4),
      ];
      addRosyCheeks(parts, cheek, 0.235, 1.24, 0.305, 0.55, 1.05, 0.72);
      addScarf(torso, scarf, 1.0);
      addHat(parts, hat, scarf, { y: 0.02, scale: 0.78, z: -0.04 });
      return assemble(torso, parts, 0.145, 1.34, 0.340, 0.058);
    },
    buildArm() {
      return paintPart(new THREE.SphereGeometry(0.18, 12, 10), "#a86c43", 0, -0.14, 0, 0, 0, 0, 0.62, 1.15, 0.64);
    },
    buildFoot() {
      return paintPart(new THREE.SphereGeometry(0.14, 10, 8), "#a86c43", 0, 0, 0, 0, 0, 0, 1.02, 0.48, 1.35);
    },
  },

  fox: {
    armPos: [0.43, 0.79, 0.02],
    footPos: [0.18, 0.056, 0.12],
    buildBody(hat, scarf) {
      const orange = "#eb6e2d",
        cream = "#fff6eb",
        dark = "#2d2226",
        cheek = "#ff8fa3";
      const torso: THREE.BufferGeometry[] = [
        // Sleek-cute body & cream belly
        paintPart(new THREE.SphereGeometry(0.47, 20, 14), orange, 0, 0.58, 0, 0, 0, 0, 0.96, 1.10, 0.94),
        tummy(cream, 0.58, 0.451, 0.517, 0.442),
      ];
      const tail: THREE.BufferGeometry[] = [
        // Big fluffy white-tipped fox tail
        paintPart(new THREE.SphereGeometry(0.18, 14, 10), orange, 0, 0.44, -0.56, 0.55, 0, 0, 0.85, 0.85, 1.95),
        paintPart(new THREE.SphereGeometry(0.145, 12, 10), cream, 0, 0.57, -0.82, 0.55, 0, 0, 0.88, 0.88, 1.25),
      ];
      const parts: THREE.BufferGeometry[] = [
        // Fox head
        paintPart(new THREE.SphereGeometry(0.365, 22, 16), orange, 0, 1.29, -0.01, 0, 0, 0, 1.06, 0.94, 0.96),
        // Classic white flared fox cheek ruffs & pointed snout
        paintPart(new THREE.SphereGeometry(0.19, 14, 10), cream, -0.175, 1.195, 0.195, 0, 0, 0, 1.18, 0.72, 0.82),
        paintPart(new THREE.SphereGeometry(0.19, 14, 10), cream, 0.175, 1.195, 0.195, 0, 0, 0, 1.18, 0.72, 0.82),
        paintPart(new THREE.SphereGeometry(0.125, 14, 10), cream, 0, 1.21, 0.355, 0, 0, 0, 1.05, 0.76, 1.15),
        paintPart(new THREE.SphereGeometry(0.050, 10, 8), dark, 0, 1.235, 0.488, 0, 0, 0, 1.12, 0.85, 0.85),
        // Pointy dark-tipped fox ears with cream insides
        paintPart(new THREE.ConeGeometry(0.14, 0.34, 10), orange, -0.285, 1.64, 0.028, 0, 0, 0.26),
        paintPart(new THREE.ConeGeometry(0.14, 0.34, 10), orange, 0.285, 1.64, 0.028, 0, 0, -0.26),
        paintPart(new THREE.ConeGeometry(0.068, 0.14, 10), dark, -0.322, 1.75, 0.028, 0, 0, 0.26),
        paintPart(new THREE.ConeGeometry(0.068, 0.14, 10), dark, 0.322, 1.75, 0.028, 0, 0, -0.26),
        paintPart(new THREE.ConeGeometry(0.085, 0.22, 8), cream, -0.296, 1.62, 0.105, 0, 0, 0.26, 0.9, 0.9, 0.45),
        paintPart(new THREE.ConeGeometry(0.085, 0.22, 8), cream, 0.296, 1.62, 0.105, 0, 0, -0.26, 0.9, 0.9, 0.45),
      ];
      addRosyCheeks(parts, cheek, 0.23, 1.225, 0.347, 0.50, 1.05, 0.72);
      addScarf(torso, scarf, 1.0);
      addHat(parts, hat, scarf, { y: 0.02, scale: 0.78, z: -0.04 });
      return assemble(torso, parts, 0.138, 1.325, 0.324, 0.060, tail);
    },
    buildArm() {
      return mergeParts([
        paintPart(new THREE.SphereGeometry(0.165, 12, 10), "#eb6e2d", 0, -0.12, 0, 0, 0, 0, 0.50, 1.12, 0.56),
        paintPart(new THREE.SphereGeometry(0.082, 10, 8), "#2d2226", 0, -0.27, 0, 0, 0, 0, 0.95, 0.92, 0.95),
      ]);
    },
    buildFoot() {
      return paintPart(new THREE.SphereGeometry(0.13, 10, 8), "#2d2226", 0, 0, 0, 0, 0, 0, 0.98, 0.45, 1.42);
    },
  },

  cat: {
    armPos: [0.43, 0.79, 0.02],
    footPos: [0.18, 0.056, 0.12],
    buildBody(hat, scarf) {
      const fur = "#8e99ba",
        stripe = "#687396",
        cream = "#fffaf5",
        pink = "#ff9ebb",
        nose = "#ff7aa2",
        cheek = "#ff9eb8";
      const torso: THREE.BufferGeometry[] = [
        // Cozy periwinkle-gray kitty torso & cream tummy
        paintPart(new THREE.SphereGeometry(0.46, 20, 14), fur, 0, 0.58, 0, 0, 0, 0, 0.96, 1.10, 0.94),
        tummy(cream, 0.58, 0.442, 0.506, 0.432),
      ];
      const tail: THREE.BufferGeometry[] = [
        // Curved upright kitty tail with cream tip
        paintPart(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
          new THREE.Vector3(0, 0.34, -0.33), new THREE.Vector3(0.04, 0.42, -0.56),
          new THREE.Vector3(0.18, 0.61, -0.66), new THREE.Vector3(0.18, 0.82, -0.61),
          new THREE.Vector3(0.12, 0.89, -0.57),
        ]), 12, 0.077, 8), fur),
        paintPart(new THREE.SphereGeometry(0.085, 10, 8), cream, 0.12, 0.89, -0.57),
      ];
      const parts: THREE.BufferGeometry[] = [
        // Rounded kitty head
        paintPart(new THREE.SphereGeometry(0.37, 22, 16), fur, 0, 1.29, 0, 0, 0, 0, 1.07, 0.94, 0.95),
        // Subtle tabby forehead marks
        paintPart(new THREE.SphereGeometry(0.04, 8, 6), stripe, 0, 1.47, 0.295, 0, 0, 0, 0.45, 1.6, 0.4),
        paintPart(new THREE.SphereGeometry(0.036, 8, 6), stripe, -0.075, 1.46, 0.285, 0, 0, 0.18, 0.4, 1.35, 0.4),
        paintPart(new THREE.SphereGeometry(0.036, 8, 6), stripe, 0.075, 1.46, 0.285, 0, 0, -0.18, 0.4, 1.35, 0.4),
        // Pointed kitty ears with pink insides
        paintPart(new THREE.ConeGeometry(0.14, 0.34, 10), fur, -0.305, 1.61, 0.03, 0, 0, 0.32),
        paintPart(new THREE.ConeGeometry(0.14, 0.34, 10), fur, 0.305, 1.61, 0.03, 0, 0, -0.32),
        paintPart(new THREE.ConeGeometry(0.085, 0.22, 8), pink, -0.311, 1.60, 0.115, 0, 0, 0.32, 0.9, 0.9, 0.45),
        paintPart(new THREE.ConeGeometry(0.085, 0.22, 8), pink, 0.311, 1.60, 0.115, 0, 0, -0.32, 0.9, 0.9, 0.45),
        // Twin :3 muzzle puffs & pink nose
        paintPart(new THREE.SphereGeometry(0.095, 12, 10), cream, -0.072, 1.205, 0.342, 0, 0, 0, 1.10, 0.78, 0.68),
        paintPart(new THREE.SphereGeometry(0.095, 12, 10), cream, 0.072, 1.205, 0.342, 0, 0, 0, 1.10, 0.78, 0.68),
        paintPart(new THREE.SphereGeometry(0.044, 10, 8), nose, 0, 1.248, 0.388, 0, 0, 0, 1.18, 0.78, 0.75),
        // Cute little whiskers
        paintPart(new THREE.CylinderGeometry(0.009, 0.009, 0.12, 6), stripe, -0.34, 1.235, 0.23, 0, -0.25, Math.PI / 2 - 0.12),
        paintPart(new THREE.CylinderGeometry(0.009, 0.009, 0.11, 6), stripe, -0.34, 1.185, 0.22, 0, -0.25, Math.PI / 2 + 0.14),
        paintPart(new THREE.CylinderGeometry(0.009, 0.009, 0.12, 6), stripe, 0.34, 1.235, 0.23, 0, 0.25, Math.PI / 2 + 0.12),
        paintPart(new THREE.CylinderGeometry(0.009, 0.009, 0.11, 6), stripe, 0.34, 1.185, 0.22, 0, 0.25, Math.PI / 2 - 0.14),
      ];
      addRosyCheeks(parts, cheek, 0.23, 1.22, 0.302, 0.52, 1.05, 0.70);
      addScarf(torso, scarf, 1.0);
      addHat(parts, hat, scarf, { y: 0.02, scale: 0.78, z: -0.04 });
      return assemble(torso, parts, 0.145, 1.32, 0.332, 0.062, tail);
    },
    buildArm() {
      return mergeParts([
        paintPart(new THREE.SphereGeometry(0.165, 12, 10), "#8e99ba", 0, -0.12, 0, 0, 0, 0, 0.50, 1.12, 0.56),
        paintPart(new THREE.SphereGeometry(0.082, 10, 8), "#fffaf5", 0, -0.27, 0, 0, 0, 0, 0.95, 0.92, 0.95),
      ]);
    },
    buildFoot() {
      return paintPart(new THREE.SphereGeometry(0.13, 10, 8), "#fffaf5", 0, 0, 0, 0, 0, 0, 0.98, 0.45, 1.40);
    },
  },

  frog: {
    armPos: [0.46, 0.77, 0.02],
    footPos: [0.20, 0.052, 0.12],
    buildBody(hat, scarf) {
      const green = "#59ba5e",
        belly = "#f3f4bf",
        cheek = "#ff8fa3",
        mouth = "#2b5932",
        white = "#ffffff";
      const torso: THREE.BufferGeometry[] = [
        // Round bouncy frog torso & sunny cream belly
        paintPart(new THREE.SphereGeometry(0.49, 20, 14), green, 0, 0.57, 0, 0, 0, 0, 1.04, 1.04, 0.96),
        tummy(belly, 0.57, 0.51, 0.51, 0.47),
      ];
      const parts: THREE.BufferGeometry[] = [
        // Wide cheerful frog head & soft chin highlight
        paintPart(new THREE.SphereGeometry(0.37, 22, 16), green, 0, 1.25, 0, 0, 0, 0, 1.12, 0.86, 0.96),
        paintPart(new THREE.SphereGeometry(0.28, 16, 10), belly, 0, 1.15, 0.22, 0, 0, 0, 1.05, 0.48, 0.62),
        // Iconic perched pop-up frog eye mounds + bright white eyeballs
        paintPart(new THREE.SphereGeometry(0.145, 16, 12), green, -0.195, 1.54, 0.11),
        paintPart(new THREE.SphereGeometry(0.145, 16, 12), green, 0.195, 1.54, 0.11),
        paintPart(new THREE.SphereGeometry(0.112, 14, 10), white, -0.195, 1.545, 0.175, 0, 0, 0, 0.95, 1.0, 0.72),
        paintPart(new THREE.SphereGeometry(0.112, 14, 10), white, 0.195, 1.545, 0.175, 0, 0, 0, 0.95, 1.0, 0.72),
        // Wide happy frog smile curving cleanly along the face
        paintPart(
          new THREE.TorusGeometry(0.135, 0.017, 8, 18, Math.PI * 0.76),
          mouth,
          0,
          1.35,
          0.335,
          -0.25,
          0,
          Math.PI * 1.12,
        ),
      ];
      addRosyCheeks(parts, cheek, 0.255, 1.245, 0.305, 0.55, 1.18, 0.76);
      addScarf(torso, scarf, 0.98);
      // Perch hat jauntily behind Frog's big pop-up eyes
      addHat(parts, hat, scarf, { y: 0.103, z: -0.115, scale: 0.66 });
      return assemble(torso, parts, 0.195, 1.548, 0.232, 0.068);
    },
    buildArm() {
      return paintPart(new THREE.SphereGeometry(0.165, 12, 10), "#59ba5e", 0, -0.14, 0, 0, 0, 0, 0.52, 1.14, 0.56);
    },
    buildFoot() {
      return paintPart(new THREE.SphereGeometry(0.145, 10, 8), "#43994b", 0, 0, 0, 0, 0, 0, 1.18, 0.36, 1.48);
    },
  },
};

// ---------------------------------------------------------------------------
// Resource cache & character factory

let sharedMat: THREE.MeshStandardMaterial | null = null;
const bodyGeoCache = new Map<string, CharacterGeometry>();
const scarfGeoCache = new Map<string, THREE.BufferGeometry>();
const armGeoCache = new Map<CharacterId, THREE.BufferGeometry>();
const footGeoCache = new Map<CharacterId, THREE.BufferGeometry>();

function getCharacterResources(character: CharacterId, hat: Theme["hat"], scarf: string) {
  if (!sharedMat) {
    sharedMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62, metalness: 0.02 });
    sharedMat.onBeforeCompile = (shader) => {
      shader.uniforms.uStyleAmount = graphicsUniforms.uStyleAmount;
      shader.uniforms.uRimStrength = graphicsUniforms.uRimStrength;
      shader.uniforms.uGrainStrength = graphicsUniforms.uGrainStrength;
      shader.uniforms.uWrapStrength = graphicsUniforms.uWrapStrength;
      shader.uniforms.uRimColor = graphicsUniforms.uRimColor;

      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vCharPos;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvCharPos = position;");

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform float uStyleAmount;
          uniform float uRimStrength;
          uniform float uGrainStrength;
          uniform float uWrapStrength;
          uniform vec3 uRimColor;
          varying vec3 vCharPos;
          float chHash(vec3 p) {
            p = fract(p * 0.3183099 + 0.1);
            p *= 17.0;
            return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
          }`,
        )
        .replace(
          "#include <opaque_fragment>",
          `if (uStyleAmount > 0.01) {
            vec3 chN = normalize(normal);
            vec3 chV = normalize(vViewPosition);
            float chRim = pow(1.0 - max(dot(chN, chV), 0.0), 2.5);
            float chFuzz = (chHash(floor(vCharPos * 55.0)) - 0.5) * uGrainStrength * 0.9;
            outgoingLight *= 1.0 + chFuzz * uStyleAmount;
            outgoingLight += mix(diffuseColor.rgb, uRimColor, 0.55) * chRim * uRimStrength * 0.7;
            outgoingLight += diffuseColor.rgb * uWrapStrength * 0.14;
          }
          #include <opaque_fragment>`,
        );
    };
    sharedMat.customProgramCacheKey = () => "sv-character-plush-v1";
  }
  const spec = CHARACTER_SPECS[character];
  let armGeo = armGeoCache.get(character);
  if (!armGeo) {
    armGeo = spec.buildArm();
    armGeo.computeBoundingSphere();
    armGeoCache.set(character, armGeo);
  }
  let footGeo = footGeoCache.get(character);
  if (!footGeo) {
    footGeo = spec.buildFoot();
    footGeo.computeBoundingSphere();
    footGeoCache.set(character, footGeo);
  }
  const key = `${character}|${hat}|${scarf}`;
  let bodyGeo = bodyGeoCache.get(key);
  if (!bodyGeo) {
    bodyGeo = spec.buildBody(hat, scarf);
    bodyGeoCache.set(key, bodyGeo);
  }
  let scarfGeo = scarfGeoCache.get(scarf);
  if (!scarfGeo) {
    scarfGeo = scarfEnd(scarf);
    scarfGeoCache.set(scarf, scarfGeo);
  }
  return { mat: sharedMat, bodyGeo, armGeo, footGeo, scarfGeo, spec };
}

export interface CharacterModel {
  character: CharacterId;
  root: THREE.Group;
  body: THREE.Group;
  flippers: THREE.Mesh[];
  feet: THREE.Mesh[];
  head: THREE.Mesh;
  eyes: THREE.Mesh;
  scarfEnd: THREE.Mesh;
  tail?: THREE.Mesh;
  motion: {
    seed: number;
    lastTime: number;
    stride: number;
    air: number;
    landing: number;
    greeting: number;
    banking: number;
    steps: number;
  };
}

/** Builds one of the controllable 3D characters with a scarf and seasonal hat. */
export function makeCharacter(character: CharacterId, theme: Theme, scarf: string): CharacterModel {
  const id = sanitizeCharacterId(character);
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const { mat, bodyGeo, armGeo, footGeo, scarfGeo, spec } = getCharacterResources(id, theme.hat, scarf);
  const bodyMesh = new THREE.Mesh(bodyGeo.torso, mat);
  const head = new THREE.Mesh(bodyGeo.head, mat);
  head.name = "head";
  head.position.y = HEAD_Y;
  head.scale.setScalar(id === "frog" ? 1.2 : 1.26);
  head.castShadow = true;
  const eyes = new THREE.Mesh(bodyGeo.eyes, mat);
  eyes.name = "eyes";
  eyes.position.y = bodyGeo.eyeY;
  head.add(eyes);
  const scarfEnd = new THREE.Mesh(scarfGeo, mat);
  scarfEnd.name = "scarfEnd";
  scarfEnd.position.set(0.29, 0.96, -0.28);
  scarfEnd.rotation.set(0.72, -0.55, 0.24);
  const tail = bodyGeo.tail ? new THREE.Mesh(bodyGeo.tail, mat) : undefined;
  if (tail) {
    tail.name = "tail";
    tail.position.set(0, TAIL_Y, TAIL_Z);
  }
  bodyMesh.castShadow = true;

  const [ax, ay, az] = spec.armPos;
  const fL = new THREE.Mesh(armGeo, mat);
  const fR = new THREE.Mesh(armGeo, mat);
  fL.position.set(-ax, ay, az);
  fR.position.set(ax, ay, az);
  fL.rotation.z = -0.30;
  fR.rotation.z = 0.30;

  const [fx, fy, fz] = spec.footPos;
  const footL = new THREE.Mesh(footGeo, mat);
  const footR = new THREE.Mesh(footGeo, mat);
  footL.scale.y = footR.scale.y = 1.23;
  footL.position.set(-fx, fy * 1.23, fz);
  footR.position.set(fx, fy * 1.23, fz);

  body.add(bodyMesh, fL, fR, head, scarfEnd);
  if (tail) body.add(tail);
  root.add(footL, footR);
  return {
    character: id, root, body, flippers: [fL, fR], feet: [footL, footR], head, eyes, tail, scarfEnd,
    motion: { seed: Math.random() * 30, lastTime: 0, stride: 0, air: 0, landing: 0, greeting: 0, banking: 0, steps: 0 },
  };
}

/** Backward-compatible helper for creating the default penguin character. */
export function makePenguin(theme: Theme, scarf: string): CharacterModel {
  return makeCharacter("penguin", theme, scarf);
}

/** Stride speed, side-to-side roll, and height of each footfall. */
const GAITS: Record<CharacterId, [number, number, number]> = {
  penguin: [12, 0.13, 0.07],
  bunny: [14, 0.04, 0.21],
  frog: [12, 0.06, 0.27],
  bear: [10, 0.09, 0.055],
  fox: [13, 0.055, 0.09],
  cat: [14, 0.07, 0.085],
};

/** Pose using the same skeleton for the local and network players. */
export function waddle(p: CharacterModel, t: number, moving: number, airborne: boolean, elapsed?: number) {
  const m = p.motion;
  const dt = elapsed ?? Math.min(0.1, Math.max(0, t - m.lastTime));
  m.lastTime = t;
  const [tempo, roll, lift] = GAITS[p.character];
  const hop = p.character === "bunny" || p.character === "frog";
  const stride = Math.min(1, moving);
  const run = Math.min(1, Math.max(0, moving - 1) * 1.6);
  if (!airborne && stride > 0.04) {
    const previous = m.stride;
    m.stride += dt * tempo * Math.sqrt(moving);
    const interval = hop ? Math.PI * 2 : Math.PI;
    if (Math.floor(previous / interval) < Math.floor(m.stride / interval)) m.steps++;
  }

  // Feet stay on the ground during the compression, then the head catches up.
  if (airborne) m.air += dt;
  else if (m.air > 0) {
    m.air = 0;
    m.landing = 1;
  }
  const land = Math.sin((1 - m.landing) * 2 * Math.PI) * m.landing;
  m.landing = Math.max(0, m.landing - dt * 3.2);
  const fly = Math.min(1, m.air * 9);
  const leap = Math.sin(Math.min(1, m.air / 0.72) * Math.PI);
  const ground = 1 - fly;
  const s = Math.sin(m.stride);
  const swing = s * stride * ground;
  const bounce = (hop ? 0.5 - 0.5 * Math.cos(m.stride) : Math.abs(s)) * stride * ground;
  const breath = Math.sin(t * 2.6 + m.seed);
  const idle = (1 - stride) * ground;
  const hello = Math.sin(m.greeting * Math.PI);
  m.greeting = Math.max(0, m.greeting - dt / 1.45);
  const squash = 1 + 0.022 * breath * idle + bounce * 0.045 + leap * 0.065 - land * 0.24;
  const width = 1 / Math.sqrt(squash);
  p.body.scale.set(width, squash, width);
  p.body.position.y = bounce * lift;
  p.body.rotation.set(
    (0.065 + run * 0.085) * stride * ground - leap * 0.08 + hello * 0.065,
    swing * 0.095,
    swing * roll + idle * Math.sin(t * 1.6 + m.seed) * 0.025 + m.banking,
  );
  // Short blinks and occasional longer thoughtful glances, staggered among visitors.
  const clock = t + m.seed;
  const glance = Math.max(0, Math.sin(clock * 1.3)) ** 3 * idle;
  const blink = Math.max(0, 1 - Math.abs((clock % 3.64) - 1.5) / 0.095);
  p.eyes.scale.y = 1 - blink * 0.93;
  p.head.rotation.set(
    -0.1 - breath * idle * 0.025 + land * 0.14 - leap * 0.11 + hello * Math.sin(m.greeting * 13) * 0.14,
    Math.sin(clock * 0.63) * glance * 0.48 - m.banking * 1.4,
    -p.body.rotation.z * 0.58 + 0.1 * glance + hello * 0.16,
  );
  p.scarfEnd.rotation.x = 0.7 + stride * 0.6 + leap * 0.58 + Math.sin(t * 15) * stride * 0.14 - land * 0.38;
  p.scarfEnd.rotation.y = -0.51 + Math.sin(t * 4.8 + m.seed) * 0.19 - m.banking * 2;
  if (p.tail) {
    p.tail.rotation.y = Math.sin(clock * (hello > 0 ? 12 : 4.5)) * (0.56 + hello * 0.34);
    p.tail.rotation.x = 0.15 + Math.sin(clock * 3) * 0.18 + leap * 0.24 - swing * 0.22;
  }

  const [, fy, fz] = CHARACTER_SPECS[p.character].footPos;
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const arm = p.flippers[i]!;
    const foot = p.feet[i]!;
    const flap = p.character === "penguin" ? 0.35 * bounce : 0.12 * bounce;
    const wave = i === 0 ? hello * (1.6 + Math.sin(m.greeting * 23) * 0.4) : 0;
    arm.rotation.z = side * (0.35 + 0.06 * breath + flap + fly * 1.08 + wave);
    arm.rotation.x = hop ? -bounce * 0.8 : side * swing * 0.57;
    const up = hop ? bounce : Math.max(0, side * swing);
    foot.position.y = fy * 1.23 + up * (hop ? lift + 0.04 : 0.12) + leap * (0.12 + side * 0.055);
    foot.position.z = fz + (hop ? 0.16 * bounce : -Math.cos(m.stride) * side * 0.195 * stride * ground) + leap * side * 0.18;
    foot.rotation.x = -0.34 * up - leap * side * 0.52;
    foot.rotation.y = side * (0.16 + leap * 0.25);
  }
}
