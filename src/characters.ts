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

function addScarf(parts: THREE.BufferGeometry[], scarf: string, y = 1.0) {
  parts.push(
    paintPart(new THREE.TorusGeometry(0.325, 0.075, 10, 20), scarf, 0, y, 0.01, Math.PI / 2),
    paintPart(new THREE.BoxGeometry(0.135, 0.33, 0.058), scarf, 0.175, y - 0.19, 0.31, -0.06, 0.08, 0.24),
    paintPart(new THREE.SphereGeometry(0.068, 8, 6), scarf, 0.215, y - 0.34, 0.32, 0, 0, 0, 1.0, 0.55, 0.55),
  );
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
    parts.push(
      paintPart(new THREE.TorusGeometry(0.31 * s, 0.072 * s, 8, 18), "#ffffff", 0, 1.54 + y, z, Math.PI / 2 - 0.18),
      paintPart(new THREE.ConeGeometry(0.31 * s, 0.56 * s, 14), "#e63946", 0, 1.75 + y, z - 0.05 * s, -0.34),
      paintPart(new THREE.SphereGeometry(0.095 * s, 10, 8), "#ffffff", 0, 1.98 + y, z - 0.22 * s),
    );
  } else if (hat === "beanie") {
    parts.push(
      paintPart(new THREE.SphereGeometry(0.372 * s, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), scarf, 0, 1.38 + y, z),
      paintPart(new THREE.TorusGeometry(0.355 * s, 0.056 * s, 8, 18), scarf, 0, 1.40 + y, z, Math.PI / 2),
      paintPart(new THREE.SphereGeometry(0.095 * s, 10, 8), "#ffffff", 0, 1.77 + y, z),
    );
  } else if (hat === "sunhat") {
    parts.push(
      paintPart(new THREE.CylinderGeometry(0.55 * s, 0.57 * s, 0.045 * s, 18), "#f2d16b", 0, 1.56 + y, z),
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

interface CharacterSpec {
  armPos: [number, number, number];
  footPos: [number, number, number];
  buildBody: (hat: Theme["hat"], scarf: string) => THREE.BufferGeometry;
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
      const parts: THREE.BufferGeometry[] = [
        // Plump torso, bright belly & little tail stub
        paintPart(new THREE.SphereGeometry(0.49, 20, 14), navy, 0, 0.59, 0, 0, 0, 0, 1.0, 1.12, 0.94),
        paintPart(new THREE.SphereGeometry(0.42, 20, 14), white, 0, 0.55, 0.22, 0, 0, 0, 0.88, 0.98, 0.68),
        paintPart(new THREE.ConeGeometry(0.11, 0.22, 10), navy, 0, 0.34, -0.46, -1.25),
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
      addCuteEyes(parts, 0.132, 1.315, 0.362, 0.062);
      addRosyCheeks(parts, cheek, 0.215, 1.215, 0.335, 0.45, 1.12, 0.75);
      addScarf(parts, scarf, 1.0);
      addHat(parts, hat, scarf);
      return mergeParts(parts);
    },
    buildArm() {
      return paintPart(new THREE.SphereGeometry(0.19, 12, 10), "#262c47", 0, -0.15, 0, 0, 0, 0, 0.36, 1.20, 0.65);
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
      const parts: THREE.BufferGeometry[] = [
        // Cozy torso, bright tummy & fluffy cotton-ball tail
        paintPart(new THREE.SphereGeometry(0.47, 20, 14), fur, 0, 0.58, 0, 0, 0, 0, 0.98, 1.10, 0.94),
        paintPart(new THREE.SphereGeometry(0.39, 18, 12), belly, 0, 0.55, 0.21, 0, 0, 0, 0.86, 0.96, 0.66),
        paintPart(new THREE.SphereGeometry(0.15, 12, 10), belly, 0, 0.36, -0.45),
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
      addCuteEyes(parts, 0.142, 1.325, 0.332, 0.062);
      addRosyCheeks(parts, cheek, 0.225, 1.225, 0.305, 0.52, 1.10, 0.72);
      addScarf(parts, scarf, 1.0);
      addHat(parts, hat, scarf);
      return mergeParts(parts);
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
      const parts: THREE.BufferGeometry[] = [
        // Chunky teddy torso, cream tummy & little pom tail
        paintPart(new THREE.SphereGeometry(0.50, 20, 14), fur, 0, 0.58, 0, 0, 0, 0, 1.02, 1.08, 0.96),
        paintPart(new THREE.SphereGeometry(0.39, 18, 12), muzzle, 0, 0.55, 0.24, 0, 0, 0, 0.86, 0.92, 0.65),
        paintPart(new THREE.SphereGeometry(0.11, 10, 8), fur, 0, 0.35, -0.47),
        // Round teddy head
        paintPart(new THREE.SphereGeometry(0.38, 22, 16), fur, 0, 1.29, 0, 0, 0, 0, 1.04, 0.96, 0.96),
        // Round teddy ears
        paintPart(new THREE.SphereGeometry(0.13, 12, 10), fur, -0.28, 1.56, -0.02, 0, 0, 0, 1.0, 1.0, 0.65),
        paintPart(new THREE.SphereGeometry(0.13, 12, 10), fur, 0.28, 1.56, -0.02, 0, 0, 0, 1.0, 1.0, 0.65),
        paintPart(new THREE.SphereGeometry(0.082, 10, 8), innerEar, -0.28, 1.56, 0.03, 0, 0, 0, 1.0, 1.0, 0.50),
        paintPart(new THREE.SphereGeometry(0.082, 10, 8), innerEar, 0.28, 1.56, 0.03, 0, 0, 0, 1.0, 1.0, 0.50),
        // Cozy cream snout, espresso button nose & tiny teddy smile line
        paintPart(new THREE.SphereGeometry(0.155, 16, 12), muzzle, 0, 1.215, 0.325, 0, 0, 0, 1.12, 0.82, 0.78),
        paintPart(new THREE.SphereGeometry(0.056, 12, 8), nose, 0, 1.258, 0.435, 0, 0, 0, 1.25, 0.85, 0.75),
        paintPart(new THREE.SphereGeometry(0.022, 8, 6), nose, 0, 1.212, 0.436, 0, 0, 0, 0.55, 1.1, 0.4),
      ];
      addCuteEyes(parts, 0.145, 1.34, 0.340, 0.058);
      addRosyCheeks(parts, cheek, 0.235, 1.24, 0.305, 0.55, 1.05, 0.72);
      addScarf(parts, scarf, 1.0);
      addHat(parts, hat, scarf, { y: 0.02 });
      return mergeParts(parts);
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
      const parts: THREE.BufferGeometry[] = [
        // Sleek-cute body & cream belly
        paintPart(new THREE.SphereGeometry(0.47, 20, 14), orange, 0, 0.58, 0, 0, 0, 0, 0.96, 1.10, 0.94),
        paintPart(new THREE.SphereGeometry(0.38, 18, 12), cream, 0, 0.56, 0.22, 0, 0, 0, 0.84, 0.96, 0.66),
        // Big fluffy white-tipped fox tail
        paintPart(new THREE.SphereGeometry(0.18, 14, 10), orange, 0, 0.44, -0.56, 0.55, 0, 0, 0.85, 0.85, 1.95),
        paintPart(new THREE.SphereGeometry(0.145, 12, 10), cream, 0, 0.57, -0.82, 0.55, 0, 0, 0.88, 0.88, 1.25),
        // Fox head
        paintPart(new THREE.SphereGeometry(0.365, 22, 16), orange, 0, 1.29, -0.01, 0, 0, 0, 1.06, 0.94, 0.96),
        // Classic white flared fox cheek ruffs & pointed snout
        paintPart(new THREE.SphereGeometry(0.19, 14, 10), cream, -0.175, 1.195, 0.195, 0, 0, 0, 1.18, 0.72, 0.82),
        paintPart(new THREE.SphereGeometry(0.19, 14, 10), cream, 0.175, 1.195, 0.195, 0, 0, 0, 1.18, 0.72, 0.82),
        paintPart(new THREE.SphereGeometry(0.125, 14, 10), cream, 0, 1.21, 0.355, 0, 0, 0, 1.05, 0.76, 1.15),
        paintPart(new THREE.SphereGeometry(0.050, 10, 8), dark, 0, 1.235, 0.488, 0, 0, 0, 1.12, 0.85, 0.85),
        // Pointy dark-tipped fox ears with cream insides
        paintPart(new THREE.ConeGeometry(0.14, 0.34, 10), orange, -0.24, 1.65, -0.02, 0, 0, 0.26),
        paintPart(new THREE.ConeGeometry(0.14, 0.34, 10), orange, 0.24, 1.65, -0.02, 0, 0, -0.26),
        paintPart(new THREE.ConeGeometry(0.068, 0.14, 10), dark, -0.266, 1.76, -0.02, 0, 0, 0.26),
        paintPart(new THREE.ConeGeometry(0.068, 0.14, 10), dark, 0.266, 1.76, -0.02, 0, 0, -0.26),
        paintPart(new THREE.ConeGeometry(0.085, 0.22, 8), cream, -0.232, 1.63, 0.035, 0, 0, 0.26, 0.9, 0.9, 0.45),
        paintPart(new THREE.ConeGeometry(0.085, 0.22, 8), cream, 0.232, 1.63, 0.035, 0, 0, -0.26, 0.9, 0.9, 0.45),
      ];
      addCuteEyes(parts, 0.138, 1.325, 0.324, 0.060);
      addRosyCheeks(parts, cheek, 0.23, 1.225, 0.315, 0.50, 1.05, 0.72);
      addScarf(parts, scarf, 1.0);
      addHat(parts, hat, scarf);
      return mergeParts(parts);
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
      const parts: THREE.BufferGeometry[] = [
        // Cozy periwinkle-gray kitty torso & cream tummy
        paintPart(new THREE.SphereGeometry(0.46, 20, 14), fur, 0, 0.58, 0, 0, 0, 0, 0.96, 1.10, 0.94),
        paintPart(new THREE.SphereGeometry(0.38, 18, 12), cream, 0, 0.55, 0.22, 0, 0, 0, 0.85, 0.95, 0.66),
        // Curved upright kitty tail with cream tip
        paintPart(new THREE.SphereGeometry(0.078, 10, 8), fur, 0, 0.38, -0.47),
        paintPart(new THREE.SphereGeometry(0.074, 10, 8), fur, 0, 0.52, -0.57),
        paintPart(new THREE.SphereGeometry(0.070, 10, 8), fur, 0, 0.68, -0.60),
        paintPart(new THREE.SphereGeometry(0.076, 10, 8), cream, 0, 0.82, -0.55),
        // Rounded kitty head
        paintPart(new THREE.SphereGeometry(0.37, 22, 16), fur, 0, 1.29, 0, 0, 0, 0, 1.07, 0.94, 0.95),
        // Subtle tabby forehead marks
        paintPart(new THREE.SphereGeometry(0.04, 8, 6), stripe, 0, 1.47, 0.295, 0, 0, 0, 0.45, 1.6, 0.4),
        paintPart(new THREE.SphereGeometry(0.036, 8, 6), stripe, -0.075, 1.46, 0.285, 0, 0, 0.18, 0.4, 1.35, 0.4),
        paintPart(new THREE.SphereGeometry(0.036, 8, 6), stripe, 0.075, 1.46, 0.285, 0, 0, -0.18, 0.4, 1.35, 0.4),
        // Pointed kitty ears with pink insides
        paintPart(new THREE.ConeGeometry(0.13, 0.27, 10), fur, -0.24, 1.61, -0.01, 0, 0, 0.32),
        paintPart(new THREE.ConeGeometry(0.13, 0.27, 10), fur, 0.24, 1.61, -0.01, 0, 0, -0.32),
        paintPart(new THREE.ConeGeometry(0.08, 0.18, 8), pink, -0.232, 1.59, 0.04, 0, 0, 0.32, 0.9, 0.9, 0.45),
        paintPart(new THREE.ConeGeometry(0.08, 0.18, 8), pink, 0.232, 1.59, 0.04, 0, 0, -0.32, 0.9, 0.9, 0.45),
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
      addCuteEyes(parts, 0.145, 1.32, 0.332, 0.062);
      addRosyCheeks(parts, cheek, 0.23, 1.22, 0.302, 0.52, 1.05, 0.70);
      addScarf(parts, scarf, 1.0);
      addHat(parts, hat, scarf);
      return mergeParts(parts);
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
      const parts: THREE.BufferGeometry[] = [
        // Round bouncy frog torso & sunny cream belly
        paintPart(new THREE.SphereGeometry(0.49, 20, 14), green, 0, 0.57, 0, 0, 0, 0, 1.04, 1.04, 0.96),
        paintPart(new THREE.SphereGeometry(0.41, 18, 12), belly, 0, 0.54, 0.23, 0, 0, 0, 0.90, 0.92, 0.66),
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
      addCuteEyes(parts, 0.195, 1.548, 0.232, 0.068);
      addRosyCheeks(parts, cheek, 0.255, 1.245, 0.305, 0.55, 1.18, 0.76);
      addScarf(parts, scarf, 0.98);
      // Perch hat jauntily behind Frog's big pop-up eyes
      addHat(parts, hat, scarf, { y: 0.04, z: -0.10, scale: 0.80 });
      return mergeParts(parts);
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
const bodyGeoCache = new Map<string, THREE.BufferGeometry>();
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
  return { mat: sharedMat, bodyGeo, armGeo, footGeo, spec };
}

export interface CharacterModel {
  character: CharacterId;
  root: THREE.Group;
  body: THREE.Group;
  flippers: THREE.Mesh[];
  feet: THREE.Mesh[];
  idlePose?: boolean;
}

/** Builds one of the controllable 3D characters with a scarf and seasonal hat. */
export function makeCharacter(character: CharacterId, theme: Theme, scarf: string): CharacterModel {
  const id = sanitizeCharacterId(character);
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const { mat, bodyGeo, armGeo, footGeo, spec } = getCharacterResources(id, theme.hat, scarf);
  const bodyMesh = new THREE.Mesh(bodyGeo, mat);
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
  footL.position.set(-fx, fy, fz);
  footR.position.set(fx, fy, fz);

  body.add(bodyMesh, fL, fR);
  root.add(footL, footR);
  return { character: id, root, body, flippers: [fL, fR], feet: [footL, footR] };
}

/** Backward-compatible helper for creating the default penguin character. */
export function makePenguin(theme: Theme, scarf: string): CharacterModel {
  return makeCharacter("penguin", theme, scarf);
}

/** Animates a character's walk/waddle/hop given how fast it's moving. */
export function waddle(p: CharacterModel, t: number, moving: number, airborne: boolean) {
  if (moving === 0 && !airborne) {
    if (p.idlePose) return;
    p.body.rotation.z = 0;
    p.body.position.y = 0;
    p.flippers[0]!.rotation.z = -0.30;
    p.flippers[1]!.rotation.z = 0.30;
    p.flippers[0]!.rotation.x = 0;
    p.flippers[1]!.rotation.x = 0;
    p.feet[0]!.position.z = 0.12;
    p.feet[1]!.position.z = 0.12;
    p.idlePose = true;
    return;
  }
  p.idlePose = false;
  const phase = t * 11;
  const s = Math.sin(phase);
  const bouncy = p.character === "bunny" || p.character === "frog";
  p.body.rotation.z = s * (bouncy ? 0.08 : 0.13) * moving;
  p.body.position.y = Math.abs(s) * (bouncy ? 0.11 : 0.06) * moving;

  if (airborne) {
    p.flippers[0]!.rotation.z = -0.30 - 1.15;
    p.flippers[1]!.rotation.z = 0.30 + 1.15;
    p.flippers[0]!.rotation.x = 0;
    p.flippers[1]!.rotation.x = 0;
  } else if (p.character === "penguin") {
    const flap = s * 0.36 * moving;
    p.flippers[0]!.rotation.z = -0.30 - flap;
    p.flippers[1]!.rotation.z = 0.30 + flap;
    p.flippers[0]!.rotation.x = 0;
    p.flippers[1]!.rotation.x = 0;
  } else {
    // Cheerful arm swing + gentle outward bounce for quadruped-turned-chibi friends
    p.flippers[0]!.rotation.z = -0.30 - Math.abs(s) * 0.14 * moving;
    p.flippers[1]!.rotation.z = 0.30 + Math.abs(s) * 0.14 * moving;
    p.flippers[0]!.rotation.x = -s * 0.42 * moving;
    p.flippers[1]!.rotation.x = s * 0.42 * moving;
  }

  p.feet[0]!.position.z = 0.12 + s * 0.12 * moving;
  p.feet[1]!.position.z = 0.12 - s * 0.12 * moving;
}
