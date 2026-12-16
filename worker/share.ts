/**
 * Social sharing on the Worker side.
 *
 *  POST /api/worlds/:id/share-cards       upload a share card PNG (needs the same access as the village)
 *  GET  /api/share/:world/:id             public info about ONE explicitly shared drawing
 *  GET  /api/share/:world/:id/card.png    its share card (the og:image)
 *  GET  /api/share/:world/:id/drawing.png its original flat cutout (so the landing page can show it)
 *  GET  /api/share/:world/village.png     the village's share card (public villages only)
 *  GET  /s/:world/:id, /w/:world, /       the SPA's index.html with Open Graph / Twitter meta injected
 *
 * R2 layout (bucket DRAWINGS; "_" can't start a world code, so no clash with `<world>/<id>.png`):
 *  _share/<world>/<creationId>.png   character card, customMetadata.info = JSON of the public fields
 *  _share/<world>/village.png        village card,   customMetadata.village = display name
 *
 * A drawing is public only while its card exists. Deleting or evicting the drawing deletes the card.
 */
import type { Env } from "../alchemy.run.ts";
import { WORLD_ID_RE, type WorldInfo } from "../src/shared.ts";
import {
  BRAND,
  CREATION_ID_RE,
  DEFAULT_CARD_PATH,
  MAX_SHARE_CARD_BYTES,
  prettyVillageName,
  publicText,
  SHARE_CARD_H,
  SHARE_CARD_W,
  shareCardPath,
  shareDrawingPath,
  villageCardPath,
  type SharedCharacter,
} from "../src/shareTypes.ts";

type ShareEnv = Env & { ASSETS: Fetcher };

const cardKey = (world: string, id: string) => `_share/${world}/${id}.png`;
const villageKey = (world: string) => `_share/${world}/village.png`;

const json = (body: unknown, status = 200, cache = "no-store") =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": cache } });
const error = (status: number, message: string) => json({ error: message }, status);

// ---------------------------------------------------------------------------
// Access rules (villages/password feature: the World DO's `meta` table is the source of truth).

const worldInfo = (env: Env, world: string): Promise<WorldInfo> => env.WORLD.getByName(world).getInfo(world);

/**
 * May this village's own link get a rich public preview and a public village card?
 * No for password-locked villages (and for codes that were never created). Locked villages
 * can still share single drawings explicitly; only the village itself stays private.
 */
export async function canPubliclyShare(env: Env, world: string, info?: WorldInfo): Promise<boolean> {
  const i = info ?? (await worldInfo(env, world));
  return i.exists && !i.locked;
}

/** Display name for a village, from the DO `meta` table (never the name a client sends). */
function displayName(world: string, info: WorldInfo): string {
  // Villages from before named villages have no meta row; their "name" is just the code.
  return info.name && info.name !== world ? info.name : prettyVillageName(world);
}

// ---------------------------------------------------------------------------
// Upload limits: card size/type/dimensions, plus per-IP, per-world and per-card throttles.

const hits = new Map<string, number[]>();
function overLimit(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) {
    hits.set(key, list);
    return true;
  }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) hits.clear(); // keep the isolate's memory bounded
  return false;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
function pngSize(bytes: Uint8Array): { w: number; h: number } | null {
  if (bytes.length < 24 || !PNG_MAGIC.every((b, i) => bytes[i] === b)) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { w: dv.getUint32(16), h: dv.getUint32(20) };
}

/**
 * POST /api/worlds/:world/share-cards  (multipart: card=PNG, creationId?, showArtist=1?)
 * index.ts only routes here after the village's access check, so locked villages need their token.
 */
export async function uploadShareCard(request: Request, env: Env, world: string): Promise<Response> {
  const ip = request.headers.get("cf-connecting-ip") ?? "local";
  if (overLimit(`ip:${ip}`, 20, 10 * 60_000) || overLimit(`world:${world}`, 60, 10 * 60_000)) {
    return error(429, "That's a lot of sharing! Try again in a few minutes.");
  }
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_SHARE_CARD_BYTES + 16_000) return error(413, "Share card is too big.");

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return error(400, "Expected multipart form data.");
  }
  const entry = form.get("card");
  if (!entry || typeof entry === "string") return error(400, "card must be a PNG.");
  const file = entry as Blob;
  if (file.size === 0 || file.size > MAX_SHARE_CARD_BYTES) return error(413, "Share card is too big.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const size = pngSize(bytes);
  if (!size) return error(400, "card must be a PNG.");
  if (size.w !== SHARE_CARD_W || size.h !== SHARE_CARD_H) return error(400, `card must be ${SHARE_CARD_W}×${SHARE_CARD_H}.`);

  const creationId = String(form.get("creationId") ?? "");
  const httpMetadata = { contentType: "image/png", cacheControl: "public, max-age=300" };

  if (!creationId) {
    const meta = await worldInfo(env, world);
    const village = displayName(world, meta);
    if (!(await canPubliclyShare(env, world, meta))) {
      return error(403, "This village is private, so it has no public village card. You can still share single drawings.");
    }
    await env.DRAWINGS.put(villageKey(world), bytes, { httpMetadata, customMetadata: { village } });
    return json({ url: `/w/${world}`, image: `${villageCardPath(world)}?v=${Date.now()}` }, 201);
  }

  if (!CREATION_ID_RE.test(creationId)) return error(400, "Invalid creationId.");
  const stub = env.WORLD.getByName(world);
  const [meta, creation, prev] = await Promise.all([
    stub.getInfo(world),
    stub.getCreation(creationId),
    env.DRAWINGS.head(cardKey(world, creationId)),
  ]);
  const village = displayName(world, meta);
  if (!creation) return error(404, "No such drawing.");
  if (prev && Date.now() - prev.uploaded.getTime() < 3000) return error(429, "Just shared! Give it a moment.");

  const showArtist = form.get("showArtist") === "1";
  const text = publicText(creation, showArtist);
  const now = Date.now();
  const info: Omit<SharedCharacter, "card" | "drawing"> = {
    world,
    id: creationId,
    ...text,
    village,
    behavior: creation.behavior,
    facing: creation.facing,
    size: creation.size,
    aspect: creation.aspect,
    sharedAt: now,
  };
  await env.DRAWINGS.put(cardKey(world, creationId), bytes, { httpMetadata, customMetadata: { info: JSON.stringify(info) } });
  return json({ url: `/s/${world}/${creationId}`, image: `${shareCardPath(world, creationId)}?v=${now}` }, 201);
}

/** Call when drawings are deleted or evicted so their public cards go too. */
export async function deleteShareCards(env: Env, world: string, ids: string[]): Promise<void> {
  if (ids.length) await env.DRAWINGS.delete(ids.map((id) => cardKey(world, id)));
}

async function sharedInfo(env: Env, world: string, id: string): Promise<SharedCharacter | null> {
  const head = await env.DRAWINGS.head(cardKey(world, id));
  if (!head?.customMetadata?.info) return null;
  try {
    const info = JSON.parse(head.customMetadata.info) as SharedCharacter;
    const v = head.uploaded.getTime();
    return { ...info, card: `${shareCardPath(world, id)}?v=${v}`, drawing: shareDrawingPath(world, id) };
  } catch {
    return null;
  }
}

function servePng(object: R2Object | R2ObjectBody, cache: string): Response {
  if (!("body" in object)) {
    return new Response(null, { status: 304, headers: { "cache-control": cache, etag: object.httpEtag } });
  }
  return new Response(object.body, {
    headers: { "content-type": "image/png", "cache-control": cache, etag: object.httpEtag, "x-content-type-options": "nosniff" },
  });
}

// ---------------------------------------------------------------------------
// Open Graph meta injection

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

interface PageMeta {
  title: string;
  description: string;
  image: string;
  imageAlt: string;
  url: string;
}

function metaTags(m: PageMeta): string {
  const tags: Array<[string, string, string]> = [
    ["name", "description", m.description],
    ["property", "og:site_name", BRAND],
    ["property", "og:type", "website"],
    ["property", "og:title", m.title],
    ["property", "og:description", m.description],
    ["property", "og:url", m.url],
    ["property", "og:image", m.image],
    ["property", "og:image:type", "image/png"],
    ["property", "og:image:width", String(SHARE_CARD_W)],
    ["property", "og:image:height", String(SHARE_CARD_H)],
    ["property", "og:image:alt", m.imageAlt],
    ["name", "twitter:card", "summary_large_image"],
    ["name", "twitter:title", m.title],
    ["name", "twitter:description", m.description],
    ["name", "twitter:image", m.image],
    ["name", "twitter:image:alt", m.imageAlt],
  ];
  return tags.map(([attr, key, value]) => `<meta ${attr}="${key}" content="${escapeHtml(value)}" />`).join("\n    ") + "\n";
}

const GENERIC = {
  title: `${BRAND}: draw it, watch it come to life`,
  description: "Draw something on paper, hold it up to the camera, and watch it come to life in a cozy 3D village. Make your own Sketch Village!",
  imageAlt: "Sketch Village: a crayon drawing that came to life as a puffy 3D character",
};

async function pageMeta(env: Env, url: URL): Promise<PageMeta> {
  const abs = (p: string) => new URL(p, url.origin).toString();
  const generic: PageMeta = { ...GENERIC, image: abs(DEFAULT_CARD_PATH), url: abs(url.pathname) };

  const s = url.pathname.match(/^\/s\/([a-z0-9-]+)\/([0-9a-f-]{36})\/?$/);
  if (s && WORLD_ID_RE.test(s[1]!)) {
    const info = await sharedInfo(env, s[1]!, s[2]!);
    if (!info) return generic;
    const by = info.artist ? ` by ${info.artist}` : "";
    return {
      title: `Meet ${info.name}! · ${BRAND}`,
      description: `${info.name} the ${info.kind} was drawn on paper${by} and came to life in ${info.village}. Draw your own and watch it come to life!`,
      image: abs(info.card),
      imageAlt: `${info.name} the ${info.kind}: the original drawing next to its puffy 3D self`,
      url: abs(`/s/${info.world}/${info.id}`),
    };
  }

  const w = url.pathname.match(/^\/w\/([a-z0-9-]+)\/?$/);
  if (w && WORLD_ID_RE.test(w[1]!)) {
    const world = w[1]!;
    // Locked (or unknown) villages get the generic preview: no name, no card.
    const [info, card] = await Promise.all([worldInfo(env, world), env.DRAWINGS.head(villageKey(world))]);
    if (!(await canPubliclyShare(env, world, info))) return { ...generic, url: abs(`/w/${world}`) };
    const name = displayName(world, info); // current name, even if renamed since the card was made
    return {
      title: `${name} · ${BRAND}`,
      description: "Come see the village we drew! ✏️ Every character here started as a drawing on paper. Make your own Sketch Village.",
      image: card ? abs(`${villageCardPath(world)}?v=${card.uploaded.getTime()}`) : abs(DEFAULT_CARD_PATH),
      imageAlt: card ? `${name}: a cozy 3D village full of drawings that came to life` : GENERIC.imageAlt,
      url: abs(`/w/${world}`),
    };
  }
  return { ...generic, url: abs("/") };
}

async function servePage(request: Request, env: ShareEnv, url: URL): Promise<Response> {
  const [asset, meta] = await Promise.all([
    env.ASSETS.fetch(new Request(new URL("/", url.origin), { headers: { accept: request.headers.get("accept") ?? "text/html" } })),
    pageMeta(env, new URL("/", url.origin)),
  ]);
  const type = asset.headers.get("content-type") ?? "";
  if (!asset.ok || !type.includes("text/html")) return asset;
  const headers = new Headers(asset.headers);
  headers.set("cache-control", "no-store");
  headers.set("referrer-policy", "no-referrer");
  if (url.pathname !== "/") headers.set("x-robots-tag", "noindex, nofollow");
  headers.delete("content-length");
  headers.delete("etag");
  const page = new Response(asset.body, { status: 200, headers });
  return new HTMLRewriter()
    .on("title", { element: (e) => void e.setInnerContent(meta.title) })
    .on('meta[name="description"], meta[property^="og:"], meta[name^="twitter:"]', { element: (e) => void e.remove() })
    .on("head", { element: (e) => void e.append(metaTags(meta), { html: true }) })
    .transform(page);
}

// ---------------------------------------------------------------------------
// Router hook

/** Handles the public share routes and HTML pages; returns null for anything else. */
export async function handleShare(request: Request, env: Env, url: URL): Promise<Response | null> {
  const path = url.pathname;
  const method = request.method;
  const read = method === "GET" || method === "HEAD";

  if (read && (path === "/" || /^\/[sw]\//.test(path))) {
    if (!(env as Partial<ShareEnv>).ASSETS) return null;
    return servePage(request, env as ShareEnv, url);
  }

  const m = path.match(/^\/api\/share\/([a-z0-9-]+)\/(village\.png|[0-9a-f-]{36})(\/card\.png|\/drawing\.png)?$/);
  if (!path.startsWith("/api/share/")) return null;
  if (!m || !read || !WORLD_ID_RE.test(m[1]!)) return error(404, "Not found");
  const world = m[1]!;

  if (m[2] === "village.png") {
    if (m[3]) return error(404, "Not found");
    const [allowed, obj] = await Promise.all([
      canPubliclyShare(env, world),
      env.DRAWINGS.get(villageKey(world), { onlyIf: request.headers }),
    ]);
    if (!allowed) {
      if (obj && "body" in obj) void obj.body.cancel();
      return error(404, "Not found");
    }
    return obj ? servePng(obj, "public, max-age=300") : error(404, "No village card.");
  }

  const id = m[2]!;
  if (!m[3]) {
    const info = await sharedInfo(env, world, id);
    return info ? json(info, 200, "public, max-age=30") : error(404, "This drawing hasn't been shared.");
  }
  if (m[3] === "/card.png") {
    const card = await env.DRAWINGS.get(cardKey(world, id), { onlyIf: request.headers });
    return card ? servePng(card, "public, max-age=300") : error(404, "This drawing hasn't been shared.");
  }
  // The original cutout is public only because this exact drawing was shared.
  const [hasCard, drawing] = await Promise.all([
    env.DRAWINGS.head(cardKey(world, id)),
    env.DRAWINGS.get(`${world}/${id}.png`, { onlyIf: request.headers }),
  ]);
  if (!hasCard) {
    if (drawing && "body" in drawing) void drawing.body.cancel();
    return error(404, "This drawing hasn't been shared.");
  }
  return drawing ? servePng(drawing, "public, max-age=300") : error(404, "No such drawing.");
}
