/** Types and constants shared by the browser client and the Worker. */

export const BEHAVIORS = ["walker", "hopper", "flyer", "still", "vehicle"] as const;
export type Behavior = (typeof BEHAVIORS)[number];

export const FACINGS = ["left", "right", "front"] as const;
export type Facing = (typeof FACINGS)[number];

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
}

export interface PlayerState {
  id: string;
  color: string;
  x: number;
  z: number;
  ry: number;
  moving: boolean;
}

export type ServerMessage =
  | { t: "hello"; you: string; color: string; players: PlayerState[] }
  | { t: "creation"; creation: Creation }
  | { t: "removed"; id: string }
  | { t: "player"; p: PlayerState }
  | { t: "left"; id: string };

export type ClientMessage = { t: "move"; x: number; z: number; ry: number; moving: boolean };

export const WORLD_ID_RE = /^[a-z0-9][a-z0-9-]{2,39}$/;
export const MAX_CREATIONS_PER_WORLD = 150;
export const MAX_IMAGE_BYTES = 1_500_000;
export const MAX_ARTIST_LENGTH = 24;

/** Keeps a typed-in name to plain, short, single-line text. */
export function cleanName(raw: unknown, max = MAX_ARTIST_LENGTH): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f<>{}"`\\]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
}

export const imageUrl = (world: string, id: string) => `/api/worlds/${world}/images/${id}.png`;
