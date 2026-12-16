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
import { moderateContent, type ModerationInput } from "./moderation.ts";
import { extractToken } from "./world.ts";
import { deleteShareCards, handleShare, uploadShareCard } from "./share.ts"; // [share]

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

async function enforceModeration(
  env: Env,
  input: ModerationInput,
  subject: "drawing" | "village_name",
): Promise<Response | null> {
  const verdict = await moderateContent(env.OPENROUTER_API_KEY, input);
  if (verdict.allowed) return null;
  if (verdict.status === "blocked") {
    console.warn("moderation blocked", { context: input.context, flagged: verdict.flagged, refused: verdict.refused });
    const message =
      subject === "village_name"
        ? "Let’s keep village names friendly for kids! Please choose a different name."
        : "Let’s keep our village friendly for kids! Please try a different drawing.";
    return error(422, message, { code: "MODERATION_BLOCKED" });
  }
  return error(503, "Our safety helper is taking a quick nap. Please try again in a moment!", {
    code: "MODERATION_UNAVAILABLE",
  });
}

/**
 * Runs moderation in parallel with an async AI step. Fails fast if moderation
 * blocks or errors, and never exposes the work's result until moderation allows it.
 */
async function runWithModeration<T>(
  moderation: Promise<Response | null>,
  work: () => Promise<T>,
): Promise<{ blocked: Response } | { blocked: null; value: T }> {
  const workPromise = work();
  workPromise.catch(() => {});
  const blocked = await moderation;
  if (blocked) return { blocked };
  return { blocked: null, value: await workPromise };
}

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

async function createCreation(request: Request, env: Env, ctx: ExecutionContext, world: string): Promise<Response> {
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
  const artist = cleanName(form.get("artist"));
  // "auto" adds googly eyes only when the drawing has none of its own; "off" never adds them.
  const eyesChoice = form.get("eyes") === "off" ? "off" : "auto";
  const holiday = holidayOf(form);
  const id = crypto.randomUUID();
  const known = knownIdentity(form, artist);
  const rig = knownRig(form);

  // Moderate the exact PNG cutout that will be stored in R2 (plus user-supplied text).
  const moderation = enforceModeration(
    env,
    {
      context: "Child's drawing cutout and name being added to a village",
      images: [{ bytes: png, mimeType: "image/png" }],
      texts: {
        hint,
        artist,
        name: known?.name,
        kind: known?.kind,
        greeting: known?.greeting,
      },
    },
    "drawing",
  );

  let identity: Identity;
  if (known) {
    const blocked = await moderation;
    if (blocked) return blocked;
    identity = known;
  } else {
    const outcome = await runWithModeration(moderation, () =>
      nameDrawing(request, env, world, jpeg, { hint, holiday, artist }),
    );
    if (outcome.blocked) return outcome.blocked;
    identity = outcome.value;
  }

  await env.DRAWINGS.put(`${world}/${id}.png`, png, {
    httpMetadata: { contentType: "image/png", cacheControl: "public, max-age=31536000, immutable" },
  });

  const creation: Creation = {
    id,
    name: identity.name,
    kind: identity.kind,
    behavior: identity.behavior,
    facing: identity.facing,
    size: identity.size,
    greeting: identity.greeting,
    ...(artist ? { artist } : {}),
    x: num(form.get("x"), -60, 60, 0),
    z: num(form.get("z"), -60, 60, 0),
    aspect: num(form.get("aspect"), 0.1, 10, 1),
    createdAt: Date.now(),
    // Things that aren't alive (houses, cupcakes) stay things.
    googlyEyes: eyesChoice !== "off" && identity.hasEyes !== true && known?.alive !== false,
    ...(rig ? { rig } : {}),
  };

  const stub = env.WORLD.getByName(world);
  const evicted = await stub.add(creation);
  if (evicted.length > 0) {
    ctx.waitUntil(
      Promise.all([
        env.DRAWINGS.delete(evicted.map((old) => `${world}/${old}.png`)),
        deleteShareCards(env, world, evicted), // [share] evicted drawings stop being public
      ]),
    );
  }
  return json({ creation, ai: identity.source }, 201);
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
  const artist = cleanName(form.get("artist"));
  const holiday = holidayOf(form);
  if (!(await spend(env, request, world, COST.look))) return restingError();
  const moderation = enforceModeration(
    env,
    {
      context: "Uploaded photo of a child's drawing",
      images: [{ bytes: jpeg, mimeType: "image/jpeg" }],
      texts: { artist },
    },
    "drawing",
  );
  const outcome = await runWithModeration(moderation, async () => {
    const neighbours = await env.WORLD.getByName(world).list();
    const taken = [...new Set(neighbours.slice(-40).map((c) => clean(c.name, 28)))];
    return lookAtPhoto(env.AI, jpeg, { holiday, artist, taken });
  });
  if (outcome.blocked) return outcome.blocked;
  return json({ subjects: outcome.value });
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
  const look = clean(form.get("look"), 900) || kind;
  const hidden = clean(form.get("hidden"), 160);
  if (!(await spend(env, request, world, COST.lift))) return restingError();
  const moderation = enforceModeration(
    env,
    {
      context: "Cropped photo of a child's drawing being turned into a character",
      images: [{ bytes: crop, mimeType: "image/jpeg" }],
      texts: { kind, look, hidden },
    },
    "drawing",
  );
  const outcome = await runWithModeration(moderation, () =>
    liftDrawing(env.AI, crop, {
      kind,
      look,
      hidden,
      aspect: num(form.get("aspect"), 0.1, 10, 1),
    }),
  );
  if (outcome.blocked) return outcome.blocked;
  return json({ lifted: outcome.value });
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
  const seedRaw = form.get("seed");
  const seed = seedRaw === null ? undefined : Math.floor(num(seedRaw, 0, 2 ** 31 - 1, 0));
  const moderation = enforceModeration(
    env,
    {
      context: "Drawing submitted for picture-book polish",
      images: [{ bytes: jpeg, mimeType: "image/jpeg" }],
      texts: { hint },
    },
    "drawing",
  );
  const outcome = await runWithModeration(moderation, async () => {
    const kind = hint || (await quickKind(env.AI, jpeg));
    const polished = await polishDrawing(env.AI, jpeg, { kind, holiday, aspect, seed });
    return { kind, polished };
  });
  if (outcome.blocked) return outcome.blocked;
  const { kind, polished } = outcome.value;
  if (!polished) return json({ image: null, kind });
  return json({ image: `data:image/jpeg;base64,${polished}`, kind });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    // [share] public share routes (/api/share/*) and HTML pages with link-preview meta (/, /s/*, /w/*).
    const shared = await handleShare(request, env, url);
    if (shared) return shared;

    const m = path.match(/^\/api\/worlds\/([^/]+)(\/.*)?$/);
    if (!m) return error(404, "Not found");
    const world = decodeURIComponent(m[1]!);
    const rest = m[2] ?? "";
    if (!WORLD_ID_RE.test(world)) return error(400, "Invalid village code.");
    const stub = env.WORLD.getByName(world);

    // Public village info
    if ((rest === "" || rest === "/") && method === "GET") {
      return json(await stub.getInfo(world));
    }

    // Create a new village
    if ((rest === "" || rest === "/") && method === "POST") {
      const body = await readJsonBody(request);
      if (!body) return error(400, "Expected JSON body.");
      const name = cleanName(body.name, MAX_VILLAGE_NAME_LENGTH);
      if (!name) return error(400, "Please give your village a name.");
      const theme = sanitizeThemeSettings(body.theme);
      let password: string | undefined;
      if (body.password !== undefined && body.password !== null && body.password !== "") {
        if (typeof body.password !== "string" || body.password.length > MAX_PASSWORD_LENGTH) {
          return error(400, `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`);
        }
        password = body.password;
      }
      const moderated = await enforceModeration(
        env,
        { context: "New village name", texts: { "Village name": name } },
        "village_name",
      );
      if (moderated) return moderated;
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
        stub.checkAccess(token),
        env.DRAWINGS.get(`${world}/${img[1]}.png`, { onlyIf: request.headers }),
      ]);
      if (!access.allowed) {
        if (object && "body" in object) void object.body.cancel();
        return lockedError();
      }
      if (!object) return error(404, "No such image.");
      const cacheControl = access.locked ? "private, no-store" : "public, max-age=31536000, immutable";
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
        if (body.password === null || body.password === "") {
          patch.password = null;
        } else if (typeof body.password === "string") {
          if (body.password.length > MAX_PASSWORD_LENGTH) {
            return error(400, `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`);
          }
          patch.password = body.password;
        } else {
          return error(400, "Invalid password value.");
        }
      }
      if (patch.name !== undefined) {
        const moderated = await enforceModeration(
          env,
          { context: "Updated village name", texts: { "Village name": patch.name } },
          "village_name",
        );
        if (moderated) return moderated;
      }
      const result = await stub.updateSettings(world, patch);
      return json({ world: result.world, ...(result.token ? { token: result.token } : {}) });
    }

    if (rest === "/creations" && method === "GET") {
      return json({ creations: await stub.list() });
    }
    if (rest === "/creations" && method === "POST") {
      return createCreation(request, env, ctx, world);
    }
    if (rest === "/look" && method === "POST") return lookAtDrawing(request, env, world);
    if (rest === "/lift" && method === "POST") return liftCreation(request, env, world);
    if (rest === "/polish" && method === "POST") return polishCreation(request, env, world);
    // [share] upload a share card; must sit behind the village's access check.
    if (rest === "/share-cards" && method === "POST") return uploadShareCard(request, env, world);

    const del = rest.match(/^\/creations\/([0-9a-f-]{36})$/);
    if (del && method === "DELETE") {
      const removed = await stub.remove(del[1]!);
      if (!removed) return error(404, "No such creation.");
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
