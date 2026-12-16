import type { Env } from "../alchemy.run.ts";
import {
  BEHAVIORS,
  cleanName,
  FACINGS,
  MAX_IMAGE_BYTES,
  MAX_PASSWORD_LENGTH,
  MAX_VILLAGE_NAME_LENGTH,
  sanitizeRig,
  sanitizeThemeSettings,
  WORLD_ID_RE,
  type Behavior,
  type Creation,
  type Facing,
} from "../src/shared.ts";
import { clean, FESTIVE_NAMES, greetingFor, guessBehavior, identifyDrawing, pick, polishDrawing, quickKind, SIZES, type Identity } from "./ai.ts";
import { COST, spend } from "./limits.ts";
import { liftDrawing, lookAtPhoto } from "./magic.ts";
import { extractToken } from "./world.ts";
import { deleteShareCards, handleShare } from "./share.ts"; // [share]

export { World } from "./world.ts";

const json = (body: unknown, status = 200, extraHeaders?: Record<string, string>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...extraHeaders },
  });

const error = (status: number, message: string, extra?: Record<string, unknown>, extraHeaders?: Record<string, string>) =>
  json({ error: message, ...extra }, status, extraHeaders);

const lockedError = () => error(401, "This village is password-protected.", { code: "LOCKED" });

const restingError = () => error(429, "The magic is resting. Try again tomorrow!", { code: "RESTING" });

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];
const JPEG_MAGIC = [0xff, 0xd8, 0xff];
const startsWith = (bytes: Uint8Array, magic: number[]) => magic.every((b, i) => bytes[i] === b);

const num = (v: File | string | null, min: number, max: number, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function fileBytes(form: FormData, field: string): Promise<Uint8Array | null> {
  const entry = form.get(field);
  if (!entry || typeof entry === "string") return null;
  const file = entry as Blob;
  if (file.size === 0 || file.size > MAX_IMAGE_BYTES) return null;
  return new Uint8Array(await file.arrayBuffer());
}

const holidayOf = (form: FormData) =>
  String(form.get("holiday") ?? "Christmas").replace(/[^\w ']/g, "").slice(0, 24) || "Christmas";

/** Identity the client already got from /look, re-checked because clients can send anything. */
function knownIdentity(form: FormData, artist: string): (Identity & { alive: boolean }) | null {
  const raw = form.get("identity");
  if (typeof raw !== "string" || raw.length > 4000) return null;
  try {
    const r = JSON.parse(raw) as Record<string, unknown> | null;
    if (!r || typeof r !== "object") return null;
    const kind = clean(r.kind, 40) || "doodle friend";
    const size = Number(r.size);
    return {
      kind,
      name: clean(r.name, 28) || pick(FESTIVE_NAMES),
      behavior: BEHAVIORS.includes(r.behavior as Behavior) ? (r.behavior as Behavior) : guessBehavior(kind),
      facing: FACINGS.includes(r.facing as Facing) ? (r.facing as Facing) : "front",
      size: Number.isFinite(size) ? Math.max(SIZES.tiny!, Math.min(SIZES.huge!, size)) : SIZES.medium!,
      greeting: clean(r.greeting, 110) || greetingFor(artist),
      hasEyes: typeof r.hasEyes === "boolean" ? r.hasEyes : null,
      alive: r.alive !== false,
      source: "vision",
    };
  } catch {
    return null;
  }
}

/** Asks the models who this is, or makes something up once today's AI allowance is used: saving always works. */
async function nameDrawing(request: Request, env: Env, world: string, jpeg: Uint8Array, opts: { hint: string; holiday: string; artist: string }): Promise<Identity> {
  if (await spend(env, request, world, COST.name)) return identifyDrawing(env.AI, jpeg, opts);
  const kind = clean(opts.hint, 40) || "doodle friend";
  return { kind, name: pick(FESTIVE_NAMES), behavior: guessBehavior(kind), facing: "front", size: SIZES.medium!, greeting: greetingFor(opts.artist), hasEyes: null, source: "fallback" };
}

function knownRig(form: FormData): Creation["rig"] {
  const raw = form.get("rig");
  if (typeof raw !== "string" || raw.length > 8000) return undefined;
  try {
    return sanitizeRig(JSON.parse(raw)) ?? undefined;
  } catch {
    return undefined;
  }
}

async function createCreation(request: Request, env: Env, world: string): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return error(400, "Expected multipart form data.");
  }
  const [png, jpeg] = await Promise.all([fileBytes(form, "image"), fileBytes(form, "preview")]);
  if (!png || !startsWith(png, PNG_MAGIC)) return error(400, "image must be a PNG under 1.5 MB.");
  if (!jpeg || !startsWith(jpeg, JPEG_MAGIC)) return error(400, "preview must be a JPEG under 1.5 MB.");

  const hint = String(form.get("hint") ?? "").slice(0, 60);
  const artist = ""; // Ignore artist fields sent by prelaunch clients.
  // "auto" adds googly eyes only when the drawing has none of its own; "off" never adds them.
  const eyesChoice = form.get("eyes") === "off" ? "off" : "auto";
  const holiday = holidayOf(form);
  const id = crypto.randomUUID();
  const known = knownIdentity(form, artist);
  const rig = knownRig(form);

  const [identity] = await Promise.all([
    known ?? nameDrawing(request, env, world, jpeg, { hint, holiday, artist }),
    env.DRAWINGS.put(`${world}/${id}.png`, png, {
      httpMetadata: { contentType: "image/png", cacheControl: "private, no-store" },
    }),
  ]);

  const creation: Creation = {
    id,
    name: identity.name,
    kind: identity.kind,
    behavior: identity.behavior,
    facing: identity.facing,
    size: identity.size,
    greeting: identity.greeting,
    x: num(form.get("x"), -60, 60, 0),
    z: num(form.get("z"), -60, 60, 0),
    aspect: num(form.get("aspect"), 0.1, 10, 1),
    createdAt: Date.now(),
    // Things that aren't alive (houses, cupcakes) stay things.
    googlyEyes: eyesChoice !== "off" && identity.hasEyes !== true && known?.alive !== false,
    ...(rig ? { rig } : {}),
  };

  const stub = env.WORLD.getByName(world);
  const archivedId = await stub.add(creation);
  return json({ creation, archivedId, ai: identity.source }, 201);
}

/** Finds the drawing in a photo and works out who is in it. `subjects: null` means the models are unavailable. */
async function lookAtDrawing(request: Request, env: Env, world: string): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return error(400, "Expected multipart form data.");
  }
  const jpeg = await fileBytes(form, "photo");
  if (!jpeg || !startsWith(jpeg, JPEG_MAGIC)) return error(400, "photo must be a JPEG under 1.5 MB.");
  if (!(await spend(env, request, world, COST.look))) return restingError();
  // Family names and earlier drawings are unnecessary for image recognition.
  return json({ subjects: await lookAtPhoto(env.AI, jpeg, { holiday: holidayOf(form), artist: "", taken: [] }) });
}

/** Lifts one character off the paper. `lifted: null` means the client should use a plain cutout. */
async function liftCreation(request: Request, env: Env, world: string): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return error(400, "Expected multipart form data.");
  }
  const crop = await fileBytes(form, "crop");
  if (!crop || !startsWith(crop, JPEG_MAGIC)) return error(400, "crop must be a JPEG under 1.5 MB.");
  const kind = clean(form.get("kind"), 40) || "doodle";
  if (!(await spend(env, request, world, COST.lift))) return restingError();
  const lifted = await liftDrawing(env.AI, crop, {
    kind,
    look: clean(form.get("look"), 900) || kind,
    hidden: clean(form.get("hidden"), 160),
    aspect: num(form.get("aspect"), 0.1, 10, 1),
  });
  return json({ lifted });
}

/**
 * "Magic polish": redraws a drawing (JPEG preview on white) as a cleaner,
 * completed picture-book character. The client cuts the result out and
 * uploads it like any other drawing. Responds 200 with `{ image: null }`
 * when the model is unavailable so the client keeps the original.
 */
async function polishCreation(request: Request, env: Env, world: string): Promise<Response> {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return error(400, "Expected multipart form data.");
  }
  const jpeg = await fileBytes(form, "preview");
  if (!jpeg || !startsWith(jpeg, JPEG_MAGIC)) return error(400, "preview must be a JPEG under 1.5 MB.");
  const hint = String(form.get("hint") ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 40);
  const holiday = holidayOf(form);
  const aspect = num(form.get("aspect"), 0.1, 10, 1);
  if (!(await spend(env, request, world, COST.polish))) return json({ image: null, kind: hint || "doodle" });
  const kind = hint || (await quickKind(env.AI, jpeg));
  const seedRaw = form.get("seed");
  const seed = seedRaw === null ? undefined : Math.floor(num(seedRaw, 0, 2 ** 31 - 1, 0));
  const polished = await polishDrawing(env.AI, jpeg, { kind, holiday, aspect, seed });
  if (!polished) return json({ image: null, kind });
  return json({ image: `data:image/jpeg;base64,${polished}`, kind });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (path.startsWith("/api/share/") || path.startsWith("/s/")) return error(404, "Sharing is disabled.");
    // All invites use generic previews, including links from before private villages.
    const shared = await handleShare(request, env, url);
    if (shared) return shared;

    const m = path.match(/^\/api\/worlds\/([^/]+)(\/.*)?$/);
    if (!m) return error(404, "Not found");
    const world = m[1]!;
    const rest = m[2] ?? "";
    if (!WORLD_ID_RE.test(world)) return error(400, "Invalid village code.");
    const stub = env.WORLD.getByName(world);

    // Public village info
    if ((rest === "" || rest === "/") && method === "GET") {
      const info = await stub.getInfo(world);
      if (!info.exists || (await stub.checkAccess(extractToken(request))).allowed) return json(info);
      return json({ id: world, name: "Private village", theme: sanitizeThemeSettings({}), exists: true, locked: true });
    }

    // Create a new village
    if ((rest === "" || rest === "/") && method === "POST") {
      const body = await readJsonBody(request);
      if (!body) return error(400, "Expected JSON body.");
      const name = cleanName(body.name, MAX_VILLAGE_NAME_LENGTH);
      if (!name) return error(400, "Please give your village a name.");
      const theme = sanitizeThemeSettings(body.theme);
      const password = body.password;
      if (typeof password !== "string" || password.trim().length < 8 || password.length > MAX_PASSWORD_LENGTH) {
        return error(400, "Choose a village password with 8 to 128 characters.");
      }
      const result = await stub.createWorld(world, { name, theme, password });
      if (!result.ok) return error(result.status, result.error);
      return json({ world: result.world, ...(result.token ? { token: result.token } : {}) }, 201);
    }

    // Unlock a password-protected village
    if (rest === "/unlock" && method === "POST") {
      const body = await readJsonBody(request);
      if (!body || typeof body.password !== "string") return error(400, "Please enter a password.");
      if (body.password.length > MAX_PASSWORD_LENGTH) return error(400, "Password is too long.");
      const result = await stub.unlock(world, body.password);
      if (!result.ok) {
        const headers = result.retryAfterSeconds ? { "retry-after": String(result.retryAfterSeconds) } : undefined;
        return error(
          result.status,
          result.error,
          result.retryAfterSeconds ? { retryAfterSeconds: result.retryAfterSeconds } : undefined,
          headers,
        );
      }
      return json({ ok: true, world: result.world, ...(result.token ? { token: result.token } : {}) });
    }

    // WebSocket upgrade (auth checked inside World.fetch)
    if (rest === "/ws") return stub.fetch(request);

    // Image GET overlaps DO auth check with R2 fetch + conditional 304 support.
    const img = rest.match(/^\/images\/([0-9a-f-]{36})\.png$/);
    if (img && method === "GET") {
      const token = extractToken(request, url);
      const [access, object] = await Promise.all([
        stub.imageAccess(token, img[1]!),
        env.DRAWINGS.get(`${world}/${img[1]}.png`, { onlyIf: request.headers }),
      ]);
      if (access !== "ok") {
        if (object && "body" in object) void object.body.cancel();
        return access === "locked" ? lockedError() : error(404, "No such image.");
      }
      if (!object) return error(404, "No such image.");
      const cacheControl = "private, no-store";
      if (!("body" in object)) {
        return new Response(null, { status: 304, headers: { "cache-control": cacheControl, etag: object.httpEtag } });
      }
      return new Response(object.body, {
        headers: {
          "content-type": "image/png",
          "cache-control": cacheControl,
          etag: object.httpEtag,
        },
      });
    }

    // Every remaining route requires a valid access token if the village is locked.
    const token = extractToken(request, url);
    const access = await stub.checkAccess(token);
    if (!access.allowed) return lockedError();

    if ((method === "PATCH" || method === "DELETE" || rest.startsWith("/archive")) && !access.owner) {
      return error(403, "Only the device that created this village can make this change.");
    }

    // Update village settings (name, theme, password)
    if (rest === "/settings" && method === "PATCH") {
      const body = await readJsonBody(request);
      if (!body) return error(400, "Expected JSON body.");
      const patch: { name?: string; theme?: ReturnType<typeof sanitizeThemeSettings>; password?: string | null } = {};
      if (body.name !== undefined) {
        const cleaned = cleanName(body.name, MAX_VILLAGE_NAME_LENGTH);
        if (!cleaned) return error(400, "Village name cannot be empty.");
        patch.name = cleaned;
      }
      if (body.theme !== undefined) {
        patch.theme = sanitizeThemeSettings(body.theme);
      }
      if (body.password !== undefined) {
        if (typeof body.password !== "string" || body.password.trim().length < 8 || body.password.length > MAX_PASSWORD_LENGTH) {
          return error(400, "Choose a village password with 8 to 128 characters.");
        }
        patch.password = body.password;
      }
      const result = await stub.updateSettings(world, patch);
      return json({ world: result.world, ...(result.token ? { token: result.token } : {}) });
    }

    if (rest === "/archive" && method === "GET") {
      const cursor = url.searchParams.get("before");
      if (cursor !== null && (!/^[1-9]\d*$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))) {
        return error(400, "Invalid archive page.");
      }
      return json(await stub.listArchive(cursor === null ? Number.MAX_SAFE_INTEGER : Number(cursor)));
    }
    const restore = rest.match(/^\/archive\/([0-9a-f-]{36})\/restore$/);
    if (restore && method === "POST") {
      const result = await stub.restore(restore[1]!);
      if (result === "missing") return error(404, "No such creation.");
      if (result === "active") return error(409, "This friend is already in the village.");
      return json(result);
    }

    if (rest === "/creations" && method === "GET") {
      return json({ creations: await stub.list() });
    }
    if (rest === "/creations" && method === "POST") {
      return createCreation(request, env, world);
    }
    if (rest === "/look" && method === "POST") return lookAtDrawing(request, env, world);
    if (rest === "/lift" && method === "POST") return liftCreation(request, env, world);
    if (rest === "/polish" && method === "POST") return polishCreation(request, env, world);
    // Private invitations do not authorize public publishing.
    if (rest === "/share-cards") return error(403, "Public sharing is disabled.");

    const del = rest.match(/^\/creations\/([0-9a-f-]{36})$/);
    if (del && method === "DELETE") {
      const archived = url.searchParams.get("archived");
      if (archived !== null && archived !== "1") return error(400, "Invalid archive selection.");
      const removed = await stub.remove(del[1]!, archived === "1");
      if (removed === "changed") return error(409, "This friend moved. Refresh the list and try again.");
      if (removed === "missing") return error(404, "No such creation.");
      ctx.waitUntil(
        Promise.all([
          env.DRAWINGS.delete(`${world}/${del[1]}.png`),
          deleteShareCards(env, world, [del[1]!]), // [share]
        ]),
      );
      return json({ ok: true });
    }

    return error(404, "Not found");
  },
};
