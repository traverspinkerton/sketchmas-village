/**
 * Social sharing: types, URLs and privacy helpers shared by the browser client
 * (src/share.ts, src/sharecard.ts) and the Worker (worker/share.ts).
 *
 * Privacy model (this is a kids' game):
 *  - Nothing is public until someone taps Share on one specific drawing (or the village).
 *  - The artist's first name is left out of cards, link previews and share text
 *    unless the sharer ticks "show the artist's first name".
 *  - A shared drawing gets public URLs under /api/share/<world>/<id>/…; every
 *    other drawing in the village stays behind the village's own access rules.
 */

export const BRAND = "Sketch Village";

/** Share cards are standard Open Graph size. */
export const SHARE_CARD_W = 1200;
export const SHARE_CARD_H = 630;
export const MAX_SHARE_CARD_BYTES = 1_200_000;

export const CREATION_ID_RE = /^[0-9a-f-]{36}$/;

/** Public info about one shared drawing (served by GET /api/share/:world/:id). */
export interface SharedCharacter {
  world: string;
  id: string;
  name: string;
  kind: string;
  /** Only present when it doesn't mention the artist, or the sharer opted in. */
  greeting?: string;
  /** Only present when the sharer ticked "show the artist's first name". */
  artist?: string;
  village: string;
  behavior: string;
  facing: string;
  size: number;
  aspect: number;
  sharedAt: number;
  /** Paths relative to the site origin. */
  card: string;
  drawing: string;
}

export const sharePagePath = (world: string, id: string) => `/s/${world}/${id}`;
export const villagePagePath = (world: string) => `/w/${world}`;
export const shareInfoPath = (world: string, id: string) => `/api/share/${world}/${id}`;
export const shareCardPath = (world: string, id: string) => `/api/share/${world}/${id}/card.png`;
export const shareDrawingPath = (world: string, id: string) => `/api/share/${world}/${id}/drawing.png`;
export const villageCardPath = (world: string) => `/api/share/${world}/village.png`;
export const DEFAULT_CARD_PATH = "/og-default.png";

/** "jolly-elf-42" → "Jolly Elf 42". Used until villages have a real name. */
export function prettyVillageName(code: string): string {
  return code
    .split("-")
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when `text` mentions the artist's first name (whole word, any case). */
export function mentionsArtist(text: string, artist: string | undefined): boolean {
  const a = artist?.trim();
  if (!a || a.length < 2) return false;
  return new RegExp(`(^|[^\\p{L}])${escapeRe(a)}($|[^\\p{L}])`, "iu").test(text);
}

const capitalize = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

/**
 * The text that may appear publicly for a drawing. When the artist isn't shown,
 * anything that mentions their name (AI names like "Emma's Reindeer", greetings
 * like "Thanks, Emma!") is replaced or dropped.
 */
export function publicText(
  c: { name: string; kind: string; greeting: string; artist?: string },
  showArtist: boolean,
): { name: string; kind: string; greeting?: string; artist?: string } {
  if (showArtist && c.artist) return { name: c.name, kind: c.kind, greeting: c.greeting, artist: c.artist };
  const kind = mentionsArtist(c.kind, c.artist) ? "drawing" : c.kind;
  const name = mentionsArtist(c.name, c.artist) ? capitalize(kind) : c.name;
  const greeting = c.greeting && !mentionsArtist(c.greeting, c.artist) ? c.greeting : undefined;
  return { name, kind, ...(greeting ? { greeting } : {}) };
}

export const SHARE_VILLAGE_TEXT = "Come see the village we drew! ✏️ Make your own Sketch Village";
export const shareCharacterText = (name: string, village: string) =>
  `Meet ${name}! A drawing that came to life in ${village}. ✏️ Draw your own in Sketch Village`;
