import {
  setImageKeyProvider,
  type Behavior,
  type ClientMessage,
  type Creation,
  type Facing,
  type Rig,
  type ServerMessage,
  type ThemeSettings,
  type WorldInfo,
} from "./shared.ts";

const TOKEN_PREFIX = "village-token:";
const memoryTokens = new Map<string, string | null>();

export function getWorldToken(world: string): string | null {
  if (memoryTokens.has(world)) return memoryTokens.get(world) ?? null;
  try {
    const stored = localStorage.getItem(`${TOKEN_PREFIX}${world}`);
    memoryTokens.set(world, stored);
    return stored;
  } catch {
    return null;
  }
}

export function setWorldToken(world: string, token: string | null): void {
  if (!token) {
    clearWorldToken(world);
    return;
  }
  memoryTokens.set(world, token);
  try {
    localStorage.setItem(`${TOKEN_PREFIX}${world}`, token);
  } catch {}
}

export function clearWorldToken(world: string): void {
  memoryTokens.set(world, null);
  try {
    localStorage.removeItem(`${TOKEN_PREFIX}${world}`);
  } catch {}
}

// Wire imageUrl(world, id) so places that don't pass an explicit key (e.g. Creatures) still attach the token.
setImageKeyProvider(getWorldToken);

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export class AuthError extends ApiError {
  constructor(message = "This village is password-protected.") {
    super(message, 401, "LOCKED");
    this.name = "AuthError";
  }
}

function authHeaders(world: string, key?: string | null): HeadersInit {
  const token = key !== undefined ? key : getWorldToken(world);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function readError(res: Response, fallback: string): Promise<ApiError> {
  let msg = fallback;
  let code: string | undefined;
  let retryAfterSeconds: number | undefined;
  try {
    const body = (await res.json()) as { error?: string; code?: string; retryAfterSeconds?: number };
    if (body.error) msg = body.error;
    if (body.code) code = body.code;
    if (typeof body.retryAfterSeconds === "number") retryAfterSeconds = body.retryAfterSeconds;
  } catch {}
  if (res.status === 401) return new AuthError(msg);
  return new ApiError(msg, res.status, code, retryAfterSeconds);
}

export async function getWorldInfo(world: string): Promise<WorldInfo> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(`/api/worlds/${encodeURIComponent(world)}`, { headers: authHeaders(world), signal: ctrl.signal });
    if (!res.ok) throw await readError(res, `Failed to load village (${res.status})`);
    return (await res.json()) as WorldInfo;
  } finally {
    clearTimeout(timer);
  }
}

export async function createWorld(
  world: string,
  body: { name: string; theme: ThemeSettings; password?: string },
): Promise<{ world: WorldInfo; token?: string }> {
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await readError(res, "Could not create village.");
  return (await res.json()) as { world: WorldInfo; token?: string };
}

export async function unlockWorld(
  world: string,
  password: string,
): Promise<{ world: WorldInfo; token?: string }> {
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}/unlock`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) throw await readError(res, "Wrong password.");
  return (await res.json()) as { world: WorldInfo; token?: string };
}

export async function updateWorldSettings(
  world: string,
  body: { name?: string; theme?: ThemeSettings; password?: string | null },
  key?: string | null,
): Promise<{ world: WorldInfo; token?: string }> {
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}/settings`, {
    method: "PATCH",
    headers: { "content-type": "application/json", ...authHeaders(world, key) },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await readError(res, "Could not save settings.");
  return (await res.json()) as { world: WorldInfo; token?: string };
}

export async function listCreations(world: string, key?: string | null): Promise<Creation[]> {
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}/creations`, {
    headers: authHeaders(world, key),
  });
  if (!res.ok) throw await readError(res, `list failed: ${res.status}`);
  return ((await res.json()) as { creations: Creation[] }).creations;
}

export interface Arrival {
  creation: Creation;
  archivedId: string | null;
}

export async function listArchive(world: string, before: string | null): Promise<{ creations: Creation[]; next: string | null }> {
  const query = before === null ? "" : "?before=" + encodeURIComponent(before);
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}/archive${query}`, {
    headers: authHeaders(world),
    cache: "no-store",
  });
  if (!res.ok) throw await readError(res, "Could not load saved drawings.");
  return res.json();
}

export async function restoreCreation(world: string, id: string): Promise<Arrival> {
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}/archive/${encodeURIComponent(id)}/restore`, {
    method: "POST",
    headers: authHeaders(world),
  });
  if (!res.ok) throw await readError(res, "Could not restore this drawing.");
  return res.json();
}

export async function uploadCreation(
  world: string,
  body: { image: Blob; preview: Blob; hint: string; artist: string; holiday: string; x: number; z: number; aspect: number; identity?: object | null; rig?: Rig | null },
  key?: string | null,
): Promise<Arrival> {
  const form = new FormData();
  form.set("image", body.image, "drawing.png");
  form.set("preview", body.preview, "preview.jpg");
  form.set("hint", body.hint);
  form.set("artist", body.artist);
  form.set("holiday", body.holiday);
  form.set("x", String(body.x));
  form.set("z", String(body.z));
  form.set("aspect", String(body.aspect));
  if (body.identity) form.set("identity", JSON.stringify(body.identity));
  if (body.rig) form.set("rig", JSON.stringify(body.rig));
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}/creations`, {
    method: "POST",
    headers: authHeaders(world, key),
    body: form,
  });
  if (!res.ok) throw await readError(res, "Upload failed");
  return res.json();
}

/** Someone (or something) the server spotted in a photo of a drawing. */
export interface Subject {
  kind: string;
  role: "star" | "friend";
  /** x0, y0, x1, y1 in 0-1000 of the photo. */
  box: [number, number, number, number];
  look: string;
  hidden: string;
  name: string;
  greeting: string;
  behavior: Behavior;
  size: number;
  alive: boolean;
  /** Wild scribbles keep their real strokes instead of being lifted. */
  scribble: boolean;
}

export interface Lifted {
  image: string;
  faithful: number | null;
  facing: Facing;
  rig: Rig | null;
}

async function askMagic<T>(world: string, path: "look" | "lift", form: FormData, ms: number): Promise<T> {
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}/${path}`, {
    method: "POST",
    headers: authHeaders(world),
    body: form,
    signal: AbortSignal.timeout(ms),
  });
  if (!res.ok) throw await readError(res, "The magic fizzled");
  return (await res.json()) as T;
}

/** Who is in this photo? Empty when there is no drawing; null when the models are unavailable. */
export async function lookAtPhoto(world: string, body: { photo: Blob; holiday: string; artist: string }): Promise<Subject[] | null> {
  const form = new FormData();
  form.set("photo", body.photo, "photo.jpg");
  form.set("holiday", body.holiday);
  form.set("artist", body.artist);
  return (await askMagic<{ subjects: Subject[] | null }>(world, "look", form, 60_000)).subjects;
}

/** Lifts one subject off the paper. Null when the models are unavailable. */
export async function liftDrawing(world: string, body: { crop: Blob; aspect: number; subject: Subject }): Promise<Lifted | null> {
  const form = new FormData();
  form.set("crop", body.crop, "crop.jpg");
  form.set("aspect", String(body.aspect));
  form.set("kind", body.subject.kind);
  form.set("look", body.subject.look);
  form.set("hidden", body.subject.hidden);
  return (await askMagic<{ lifted: Lifted | null }>(world, "lift", form, 120_000)).lifted;
}

export async function deleteCreation(world: string, id: string, from: "active" | "archive" = "active"): Promise<void> {
  const query = from === "archive" ? "?archived=1" : "";
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}/creations/${encodeURIComponent(id)}${query}`, {
    method: "DELETE",
    headers: authHeaders(world),
  });
  if (!res.ok && (from === "archive" || res.status !== 404)) throw await readError(res, "Delete failed");
}

/** Live connection to the village: new drawings, settings updates, and visitors' penguins. Reconnects on its own. */
export class Live {
  private ws: WebSocket | null = null;
  private retry = 500;
  private closed = false;
  private retryTimer: number | null = null;
  private waitingVisible = false;
  private key: string | null;
  private onAuthError?: () => void;
  private onDisconnect?: () => void;
  private onVisibility = () => {
    if (!document.hidden && this.waitingVisible && !this.closed) {
      this.waitingVisible = false;
      this.retry = 500;
      this.connect();
    }
  };

  constructor(
    private world: string,
    private onMessage: (m: ServerMessage) => void,
    opts?: { key?: string | null; onAuthError?: () => void; onDisconnect?: () => void },
  ) {
    this.key = opts?.key !== undefined ? opts.key : getWorldToken(world);
    this.onAuthError = opts?.onAuthError;
    this.onDisconnect = opts?.onDisconnect;
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibility);
    }
    this.connect();
  }

  private connect() {
    if (this.closed) return;
    if (typeof document !== "undefined" && document.hidden) {
      this.waitingVisible = true;
      return;
    }
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const token = this.key ?? getWorldToken(this.world);
    const qs = token ? `?key=${encodeURIComponent(token)}` : "";
    const ws = new WebSocket(`${proto}://${location.host}/api/worlds/${encodeURIComponent(this.world)}/ws${qs}`);
    this.ws = ws;
    ws.onopen = () => (this.retry = 500);
    ws.onmessage = (e) => {
      if (ws !== this.ws || this.closed) return;
      try {
        this.onMessage(JSON.parse(e.data as string) as ServerMessage);
      } catch {}
    };
    ws.onclose = (e) => {
      if (this.ws === ws) this.ws = null;
      if (this.closed) return;
      this.onDisconnect?.();
      if (e.code === 4001) {
        this.onAuthError?.();
        return;
      }
      if (typeof document !== "undefined" && document.hidden) {
        this.waitingVisible = true;
        return;
      }
      this.retryTimer = window.setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(10000, this.retry * 2);
    };
  }

  setKey(key: string | null) {
    this.key = key;
    this.waitingVisible = false;
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retry = 500;
    const prev = this.ws;
    this.ws = null;
    if (prev) {
      prev.onclose = null;
      try {
        prev.close(1000, "reconnect");
      } catch {}
    }
    if (!this.closed) this.connect();
  }

  close() {
    this.closed = true;
    this.waitingVisible = false;
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibility);
    }
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    try {
      this.ws?.close(1000, "bye");
    } catch {}
    this.ws = null;
  }

  get connected() { return this.ws?.readyState === WebSocket.OPEN; }

  send(msg: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }
}
