/** Types and constants shared by the browser client and the Worker. */

export const BEHAVIORS = ["walker", "hopper", "flyer", "still", "vehicle"] as const;
export type Behavior = (typeof BEHAVIORS)[number];

export const FACINGS = ["left", "right", "front"] as const;
export type Facing = (typeof FACINGS)[number];

/** A point on the cutout image, 0-1000 of its width and height from the top left. */
export type RigPoint = [number, number];
export interface RigBone {
  from: RigPoint;
  to: RigPoint;
}
export interface RigSpot {
  c: RigPoint;
  w: number;
  h: number;
}
/** Where the moving parts of a drawing are, so it can walk, wave, blink and talk. */
export interface Rig {
  eyes: RigSpot[];
  mouth: (RigSpot & { open: boolean }) | null;
  /** Where the head joins the body. */
  neck: RigPoint | null;
  arms: RigBone[];
  legs: RigBone[];
  wings: RigBone[];
  tails: RigBone[];
  /** Ears, ponytails, hat tips and other dangly bits. */
  floppy: RigBone[];
}

export interface Creation {
  id: string;
  /** Cute given name, e.g. "Twinkle". */
  name: string;
  /** What the drawing depicts, e.g. "reindeer". */
  kind: string;
  behavior: Behavior;
  /** Which way the subject faces in the drawing, so it walks the right way. */
  facing: Facing;
  /** Height in world meters. */
  size: number;
  /** Something short and cheerful it says when you walk up. */
  greeting: string;
  /** First name of the child who drew it, if they gave one. */
  artist?: string;
  /** Spawn position on the ground plane. */
  x: number;
  z: number;
  /** Width / height of the cutout image. */
  aspect: number;
  createdAt: number;
  /**
   * Whether the character gets cartoon googly eyes. False when the child already
   * drew eyes or chose "no googly eyes". Missing on older drawings, which means yes.
   */
  googlyEyes?: boolean;
  /** Present on drawings that came to life with their own moving parts. */
  rig?: Rig;
}

const rigNumber = (v: unknown, max = 1000) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(Math.max(0, Math.min(max, n))) : null;
};

function rigPoint(raw: unknown): RigPoint | null {
  if (!Array.isArray(raw) || raw.length < 2) return null;
  const x = rigNumber(raw[0]);
  const y = rigNumber(raw[1]);
  return x === null || y === null ? null : [x, y];
}

function rigSpot(raw: unknown): RigSpot | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const c = rigPoint(r.c);
  const w = rigNumber(r.w);
  const h = rigNumber(r.h);
  return c && w && h ? { c, w, h } : null;
}

function rigBones(raw: unknown, max: number): RigBone[] {
  if (!Array.isArray(raw)) return [];
  const out: RigBone[] = [];
  for (const item of raw) {
    const from = rigPoint((item as Record<string, unknown> | null)?.from);
    const to = rigPoint((item as Record<string, unknown> | null)?.to);
    if (from && to && Math.hypot(to[0] - from[0], to[1] - from[1]) > 12) out.push({ from, to });
    if (out.length >= max) break;
  }
  return out;
}

export const emptyRig = (): Rig => ({ eyes: [], mouth: null, neck: null, arms: [], legs: [], wings: [], tails: [], floppy: [] });

/** Keeps only well-formed, bounded rig data. Never throws. */
export function sanitizeRig(raw: unknown): Rig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const mouth = rigSpot(r.mouth);
  return {
    eyes: (Array.isArray(r.eyes) ? r.eyes : []).slice(0, 6).map(rigSpot).filter((e) => e !== null),
    mouth: mouth ? { ...mouth, open: (r.mouth as Record<string, unknown>).open === true } : null,
    neck: rigPoint(r.neck),
    arms: rigBones(r.arms, 6),
    legs: rigBones(r.legs, 8),
    wings: rigBones(r.wings, 4),
    tails: rigBones(r.tails, 3),
    floppy: rigBones(r.floppy, 8),
  };
}

export const CHARACTER_IDS = ["penguin", "bunny", "bear", "fox", "cat", "frog"] as const;
export type CharacterId = (typeof CHARACTER_IDS)[number];

export const DEFAULT_CHARACTER_ID: CharacterId = "penguin";

export function sanitizeCharacterId(raw: unknown): CharacterId {
  return typeof raw === "string" && (CHARACTER_IDS as readonly string[]).includes(raw)
    ? (raw as CharacterId)
    : DEFAULT_CHARACTER_ID;
}

export interface PlayerState {
  id: string;
  color: string;
  character?: CharacterId;
  x: number;
  z: number;
  ry: number;
  moving: boolean;
}

export const THEME_IDS = ["christmas", "winter", "spring", "summer", "autumn", "halloween"] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export const PARTICLE_KINDS = ["snow", "petals", "fireflies", "leaves", "none"] as const;
export type ParticleKind = (typeof PARTICLE_KINDS)[number];

export interface ThemeSettings {
  preset: ThemeId;
  skyTop?: string;
  ground?: string;
  accent?: string;
  particles?: ParticleKind;
}

export const DEFAULT_THEME_SETTINGS: ThemeSettings = { preset: "christmas" };

export interface WorldInfo {
  id: string;
  name: string;
  theme: ThemeSettings;
  locked: boolean;
  exists: boolean;
  createdAt?: number;
}

// Short-lived social actions. Only allow preset gestures, never arbitrary chat.
export type Gesture =
  | { action: "wave" | "jump" | "rally" | "star" }
  | { action: "greet"; drawing: string };

export type ServerMessage =
  | { t: "gesture"; id: string; gesture: Gesture }
  | { t: "hello"; you: string; color: string; players: PlayerState[] }
  | { t: "creation"; creation: Creation }
  | { t: "removed"; id: string }
  | { t: "player"; p: PlayerState }
  | { t: "left"; id: string }
  | {
      t: "settings";
      name: string;
      theme: ThemeSettings;
      locked: boolean;
      themeChanged?: boolean;
      authChanged?: boolean;
    };

export type ClientMessage = { t: "gesture"; gesture: Gesture } | {
  t: "move";
  x: number;
  z: number;
  ry: number;
  moving: boolean;
  character?: CharacterId;
  color?: string;
};

export const WORLD_ID_RE = /^[a-z0-9][a-z0-9-]{2,39}$/;
export const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
export const MAX_CREATIONS_PER_WORLD = 150;
export const MAX_IMAGE_BYTES = 1_500_000;
export const MAX_ARTIST_LENGTH = 24;
export const MAX_VILLAGE_NAME_LENGTH = 40;
export const MAX_PASSWORD_LENGTH = 128;

/** Keeps a typed-in name to plain, short, single-line text. */
export function cleanName(raw: unknown, max = MAX_ARTIST_LENGTH): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f<>{}"`\\]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Validates and strips unknown fields from a village's theme settings. */
export function sanitizeThemeSettings(raw: unknown): ThemeSettings {
  if (!raw || typeof raw !== "object") return { preset: "christmas" };
  const obj = raw as Record<string, unknown>;
  const preset =
    typeof obj.preset === "string" && (THEME_IDS as readonly string[]).includes(obj.preset)
      ? (obj.preset as ThemeId)
      : "christmas";
  const out: ThemeSettings = { preset };
  if (typeof obj.skyTop === "string" && HEX_COLOR_RE.test(obj.skyTop.trim())) {
    out.skyTop = obj.skyTop.trim().toLowerCase();
  }
  if (typeof obj.ground === "string" && HEX_COLOR_RE.test(obj.ground.trim())) {
    out.ground = obj.ground.trim().toLowerCase();
  }
  if (typeof obj.accent === "string" && HEX_COLOR_RE.test(obj.accent.trim())) {
    out.accent = obj.accent.trim().toLowerCase();
  }
  if (typeof obj.particles === "string" && (PARTICLE_KINDS as readonly string[]).includes(obj.particles)) {
    out.particles = obj.particles as ParticleKind;
  }
  return out;
}

const CODE_CHARS = "abcdefghjkmnpqrstuvwxyz23456789";

/** Builds a URL-safe village code from a name plus a short random suffix. */
export function makeVillageCode(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28)
    .replace(/-+$/, "");
  const base = slug.length >= 2 ? slug : "village";
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let suffix = "";
  for (const b of bytes) suffix += CODE_CHARS[b % CODE_CHARS.length];
  return `${base}-${suffix}`;
}

let imageKeyProvider: ((world: string) => string | null) | null = null;

/** Registers a client-side token lookup used by imageUrl when no explicit key is passed. */
export function setImageKeyProvider(provider: ((world: string) => string | null) | null): void {
  imageKeyProvider = provider;
}

export function imageUrl(world: string, id: string, key?: string | null): string {
  const token = key !== undefined ? key : (imageKeyProvider?.(world) ?? null);
  const base = `/api/worlds/${encodeURIComponent(world)}/images/${id}.png`;
  return token ? `${base}?key=${encodeURIComponent(token)}` : base;
}
