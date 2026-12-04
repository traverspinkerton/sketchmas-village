import {
  setImageKeyProvider,
  type ClientMessage,
  type Creation,
  type ServerMessage,
  type ThemeSettings,
  type WorldInfo,
} from "./shared.ts";

const TOKEN_PREFIX = "village-token:";
const memoryTokens = new Map<string, string>();

export function getWorldToken(world: string): string | null {
  try {
    const stored = localStorage.getItem(`${TOKEN_PREFIX}${world}`);
    if (stored) {
      memoryTokens.set(world, stored);
      return stored;
    }
  } catch {}
  return memoryTokens.get(world) ?? null;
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
  memoryTokens.delete(world);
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
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}`);
  if (!res.ok) throw await readError(res, `Failed to load village (${res.status})`);
  return (await res.json()) as WorldInfo;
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

export async function uploadCreation(
  world: string,
  body: { image: Blob; preview: Blob; hint: string; artist: string; holiday: string; x: number; z: number; aspect: number; eyes?: "auto" | "off" },
  key?: string | null,
): Promise<Creation> {
  const form = new FormData();
  form.set("image", body.image, "drawing.png");
  form.set("preview", body.preview, "preview.jpg");
  form.set("hint", body.hint);
  form.set("artist", body.artist);
  form.set("holiday", body.holiday);
  form.set("x", String(body.x));
  form.set("z", String(body.z));
  form.set("aspect", String(body.aspect));
  form.set("eyes", body.eyes ?? "auto");
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}/creations`, {
    method: "POST",
    headers: authHeaders(world, key),
    body: form,
  });
  if (!res.ok) throw await readError(res, "Upload failed");
  return ((await res.json()) as { creation: Creation }).creation;
}

/**
 * Asks the server to "magic polish" a drawing: an image model redraws it as a
 * cleaner, completed picture-book character on white. `image` is null when
 * the model is unavailable.
 */
export async function polishDrawing(
  world: string,
  body: { preview: Blob; hint: string; holiday: string; aspect: number },
  opts?: { key?: string | null; signal?: AbortSignal },
): Promise<{ image: string | null; kind: string }> {
  const form = new FormData();
  form.set("preview", body.preview, "preview.jpg");
  form.set("hint", body.hint);
  form.set("holiday", body.holiday);
  form.set("aspect", String(body.aspect));
  // A fresh seed every call, so "Try again" draws a different version.
  form.set("seed", String(Math.floor(Math.random() * 2 ** 31)));
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}/polish`, {
    method: "POST",
    headers: authHeaders(world, opts?.key),
    body: form,
    signal: opts?.signal,
  });
  if (!res.ok) throw await readError(res, "Polish failed");
  return (await res.json()) as { image: string | null; kind: string };
}

export async function deleteCreation(world: string, id: string, key?: string | null): Promise<void> {
  const res = await fetch(`/api/worlds/${encodeURIComponent(world)}/creations/${id}`, {
    method: "DELETE",
    headers: authHeaders(world, key),
  });
  if (!res.ok && res.status !== 404) throw await readError(res, "Delete failed");
}

/** Live connection to the village: new drawings, settings updates, and visitors' penguins. Reconnects on its own. */
export class Live {
  private ws: WebSocket | null = null;
  private retry = 500;
  private closed = false;
  private retryTimer: number | null = null;
  private key: string | null;
  private onAuthError?: () => void;

  constructor(
    private world: string,
    private onMessage: (m: ServerMessage) => void,
    opts?: { key?: string | null; onAuthError?: () => void },
  ) {
    this.key = opts?.key !== undefined ? opts.key : getWorldToken(world);
    this.onAuthError = opts?.onAuthError;
    this.connect();
  }

  private connect() {
    if (this.closed) return;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const token = this.key ?? getWorldToken(this.world);
    const qs = token ? `?key=${encodeURIComponent(token)}` : "";
    const ws = new WebSocket(`${proto}://${location.host}/api/worlds/${encodeURIComponent(this.world)}/ws${qs}`);
    this.ws = ws;
    ws.onopen = () => (this.retry = 500);
    ws.onmessage = (e) => {
      try {
        this.onMessage(JSON.parse(e.data as string) as ServerMessage);
      } catch {}
    };
    ws.onclose = (e) => {
      if (this.ws === ws) this.ws = null;
      if (this.closed) return;
      if (e.code === 4001) {
        this.onAuthError?.();
        return;
      }
      this.retryTimer = window.setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(10000, this.retry * 2);
    };
  }

  setKey(key: string | null) {
    this.key = key;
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
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    try {
      this.ws?.close(1000, "bye");
    } catch {}
    this.ws = null;
  }

  send(msg: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }
}
