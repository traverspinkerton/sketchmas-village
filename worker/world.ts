import { DurableObject } from "cloudflare:workers";
import type { Env } from "../alchemy.run.ts";
import {
  DEFAULT_CHARACTER_ID,
  DEFAULT_THEME_SETTINGS,
  HEX_COLOR_RE,
  MAX_CREATIONS_PER_WORLD,
  sanitizeCharacterId,
  sanitizeThemeSettings,
  type ClientMessage,
  type Creation,
  type PlayerState,
  type ServerMessage,
  type ThemeSettings,
  type WorldInfo,
} from "../src/shared.ts";
import { hashPassword, randomTokenSecret, signAccessToken, verifyAccessToken, verifyPassword } from "./auth.ts";

const SCARF_COLORS = ["#e63946", "#2a9d8f", "#f4a261", "#8e5cd9", "#3a86ff", "#ff70a6", "#06d6a0", "#ffbe0b"];
const MAX_BACKOFF_MS = 300_000;

interface MetaRow {
  [key: string]: SqlStorageValue;
  id: number;
  name: string;
  theme: string;
  password_hash: string | null;
  password_salt: string | null;
  password_iters: number | null;
  token_secret: string;
  failed_attempts: number;
  locked_until: number;
  created_at: number;
  updated_at: number;
}

export type CreateWorldResult =
  | { ok: true; world: WorldInfo; token?: string }
  | { ok: false; status: number; error: string };

export type UnlockResult =
  | { ok: true; world: WorldInfo; token?: string }
  | { ok: false; status: number; error: string; retryAfterSeconds?: number };

export function extractToken(request: Request, url?: URL): string | null {
  const auth = request.headers.get("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    const t = auth.slice(7).trim();
    if (t) return t;
  }
  const u = url ?? new URL(request.url);
  const q = u.searchParams.get("key");
  return q ? q.trim() : null;
}

/**
 * One Durable Object per village code. SQLite holds the creations and village
 * metadata (name, theme, password hash/salt, token secret); hibernatable
 * WebSockets fan out new creations, settings updates, and player positions.
 */
export class World extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS creations (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL,
      theme TEXT NOT NULL,
      password_hash TEXT,
      password_salt TEXT,
      password_iters INTEGER,
      token_secret TEXT NOT NULL,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
  }

  private readMeta(): MetaRow | null {
    const rows = this.sql.exec<MetaRow>("SELECT * FROM meta WHERE id = 1").toArray();
    return rows[0] ?? null;
  }

  private hasCreations(): boolean {
    const rows = this.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM creations").toArray();
    return (rows[0]?.c ?? 0) > 0;
  }

  private parseTheme(raw: string): ThemeSettings {
    try {
      return sanitizeThemeSettings(JSON.parse(raw));
    } catch {
      return { ...DEFAULT_THEME_SETTINGS };
    }
  }

  private toWorldInfo(worldId: string, meta: MetaRow | null): WorldInfo {
    if (!meta) {
      return {
        id: worldId,
        name: worldId,
        theme: { ...DEFAULT_THEME_SETTINGS },
        locked: false,
        exists: this.hasCreations(),
      };
    }
    return {
      id: worldId,
      name: meta.name,
      theme: this.parseTheme(meta.theme),
      locked: Boolean(meta.password_hash),
      exists: true,
      createdAt: meta.created_at,
    };
  }

  async getInfo(worldId: string): Promise<WorldInfo> {
    return this.toWorldInfo(worldId, this.readMeta());
  }

  async checkAccess(token: string | null): Promise<{ allowed: boolean; locked: boolean }> {
    const meta = this.readMeta();
    if (!meta || !meta.password_hash) return { allowed: true, locked: false };
    const allowed = await verifyAccessToken(token, meta.token_secret);
    return { allowed, locked: true };
  }

  async createWorld(
    worldId: string,
    input: { name: string; theme: ThemeSettings; password?: string },
  ): Promise<CreateWorldResult> {
    if (this.readMeta() || this.hasCreations()) {
      return { ok: false, status: 409, error: "A village with that code already exists." };
    }
    const now = Date.now();
    const theme = sanitizeThemeSettings(input.theme);
    const tokenSecret = randomTokenSecret();
    const hashed = input.password ? await hashPassword(input.password) : null;

    this.sql.exec(
      `INSERT INTO meta (
        id, name, theme, password_hash, password_salt, password_iters,
        token_secret, failed_attempts, locked_until, created_at, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
      input.name,
      JSON.stringify(theme),
      hashed?.hash ?? null,
      hashed?.salt ?? null,
      hashed?.iters ?? null,
      tokenSecret,
      now,
      now,
    );

    const world = this.toWorldInfo(worldId, this.readMeta());
    if (hashed) {
      const token = await signAccessToken(tokenSecret);
      return { ok: true, world, token };
    }
    return { ok: true, world };
  }

  async unlock(worldId: string, password: string): Promise<UnlockResult> {
    const meta = this.readMeta();
    if (!meta || !meta.password_hash || !meta.password_salt) {
      return { ok: true, world: this.toWorldInfo(worldId, meta) };
    }

    const now = Date.now();
    if (now < meta.locked_until) {
      const retryAfterSeconds = Math.max(1, Math.ceil((meta.locked_until - now) / 1000));
      return {
        ok: false,
        status: 429,
        error: `Too many wrong passwords. Try again in ${retryAfterSeconds}s.`,
        retryAfterSeconds,
      };
    }

    const valid = await verifyPassword(password, {
      hash: meta.password_hash,
      salt: meta.password_salt,
      iters: meta.password_iters ?? 100_000,
    });

    if (!valid) {
      const failed = meta.failed_attempts + 1;
      const backoffMs = failed >= 2 ? Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (failed - 2)) : 0;
      const lockedUntil = backoffMs > 0 ? Date.now() + backoffMs : 0;
      this.sql.exec("UPDATE meta SET failed_attempts = ?, locked_until = ? WHERE id = 1", failed, lockedUntil);
      await new Promise((r) => setTimeout(r, 200));
      return { ok: false, status: 401, error: "Wrong password. Please try again." };
    }

    if (meta.failed_attempts > 0 || meta.locked_until > 0) {
      this.sql.exec("UPDATE meta SET failed_attempts = 0, locked_until = 0 WHERE id = 1");
    }
    const token = await signAccessToken(meta.token_secret);
    return { ok: true, world: this.toWorldInfo(worldId, meta), token };
  }

  async updateSettings(
    worldId: string,
    input: { name?: string; theme?: ThemeSettings; password?: string | null },
  ): Promise<{ world: WorldInfo; token?: string }> {
    const existing = this.readMeta();
    const now = Date.now();
    const oldTheme = existing ? this.parseTheme(existing.theme) : { ...DEFAULT_THEME_SETTINGS };
    const nextName = input.name !== undefined ? input.name : (existing?.name ?? worldId);
    const nextTheme = input.theme !== undefined ? sanitizeThemeSettings(input.theme) : oldTheme;
    const themeChanged = JSON.stringify(oldTheme) !== JSON.stringify(nextTheme);

    let passwordHash = existing?.password_hash ?? null;
    let passwordSalt = existing?.password_salt ?? null;
    let passwordIters = existing?.password_iters ?? null;
    let tokenSecret = existing?.token_secret ?? randomTokenSecret();
    let authChanged = false;

    if (input.password === null || input.password === "") {
      // Remove password protection; rotate secret for hygiene.
      passwordHash = null;
      passwordSalt = null;
      passwordIters = null;
      tokenSecret = randomTokenSecret();
    } else if (typeof input.password === "string" && input.password.length > 0) {
      const hashed = await hashPassword(input.password);
      passwordHash = hashed.hash;
      passwordSalt = hashed.salt;
      passwordIters = hashed.iters;
      tokenSecret = randomTokenSecret();
      authChanged = true;
    }

    const createdAt = existing?.created_at ?? now;
    this.sql.exec(
      `INSERT OR REPLACE INTO meta (
        id, name, theme, password_hash, password_salt, password_iters,
        token_secret, failed_attempts, locked_until, created_at, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
      nextName,
      JSON.stringify(nextTheme),
      passwordHash,
      passwordSalt,
      passwordIters,
      tokenSecret,
      createdAt,
      now,
    );

    const world = this.toWorldInfo(worldId, this.readMeta());
    this.broadcast({
      t: "settings",
      name: world.name,
      theme: world.theme,
      locked: world.locked,
      themeChanged,
      authChanged,
    });

    if (authChanged) {
      // Force all existing WebSockets to re-authenticate with the new password.
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(4001, "Password changed");
        } catch {}
      }
    }

    if (passwordHash) {
      const token = await signAccessToken(tokenSecret);
      return { world, token };
    }
    return { world };
  }

  async list(): Promise<Creation[]> {
    return this.sql
      .exec<{ data: string }>("SELECT data FROM creations ORDER BY created_at ASC")
      .toArray()
      .map((row) => JSON.parse(row.data) as Creation);
  }

  /** Adds a creation; returns ids of old creations evicted to stay under the cap. */
  async add(creation: Creation): Promise<string[]> {
    this.sql.exec(
      "INSERT OR REPLACE INTO creations (id, data, created_at) VALUES (?, ?, ?)",
      creation.id,
      JSON.stringify(creation),
      creation.createdAt,
    );
    const evicted = this.sql
      .exec<{ id: string }>(
        "SELECT id FROM creations ORDER BY created_at DESC LIMIT -1 OFFSET ?",
        MAX_CREATIONS_PER_WORLD,
      )
      .toArray()
      .map((r) => r.id);
    for (const id of evicted) {
      this.sql.exec("DELETE FROM creations WHERE id = ?", id);
      this.broadcast({ t: "removed", id });
    }
    this.broadcast({ t: "creation", creation });
    return evicted;
  }

  async remove(id: string): Promise<boolean> {
    const result = this.sql.exec("DELETE FROM creations WHERE id = ?", id);
    if (result.rowsWritten > 0) {
      this.broadcast({ t: "removed", id });
      return true;
    }
    return false;
  }

  async fetch(request: Request): Promise<Response> {
    const token = extractToken(request);
    const access = await this.checkAccess(token);
    if (!access.allowed) {
      return new Response(JSON.stringify({ error: "This village is password-protected.", code: "LOCKED" }), {
        status: 401,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      });
    }

    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    const id = crypto.randomUUID().slice(0, 8);
    const color = SCARF_COLORS[Math.floor(Math.random() * SCARF_COLORS.length)]!;
    const me: PlayerState = { id, color, character: DEFAULT_CHARACTER_ID, x: 0, z: 6, ry: 0, moving: false };
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(me);

    const players = this.ctx
      .getWebSockets()
      .filter((ws) => ws !== server)
      .map((ws) => ws.deserializeAttachment() as PlayerState | null)
      .filter((p): p is PlayerState => !!p);
    this.send(server, { t: "hello", you: id, color, players });
    this.broadcast({ t: "player", p: me }, server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw !== "string" || raw.length > 512) return;
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.t !== "move") return;
    const me = ws.deserializeAttachment() as PlayerState | null;
    if (!me) return;
    const finite = (n: unknown, fallback: number) =>
      typeof n === "number" && Number.isFinite(n) ? Math.max(-200, Math.min(200, n)) : fallback;
    const nextColor =
      typeof msg.color === "string" && HEX_COLOR_RE.test(msg.color.trim())
        ? msg.color.trim().toLowerCase()
        : me.color;
    const nextCharacter =
      msg.character !== undefined ? sanitizeCharacterId(msg.character) : (me.character ?? DEFAULT_CHARACTER_ID);
    const next: PlayerState = {
      ...me,
      color: nextColor,
      character: nextCharacter,
      x: finite(msg.x, me.x),
      z: finite(msg.z, me.z),
      ry: finite(msg.ry, me.ry),
      moving: !!msg.moving,
    };
    ws.serializeAttachment(next);
    this.broadcast({ t: "player", p: next }, ws);
  }

  async webSocketClose(ws: WebSocket) {
    this.dropPlayer(ws);
  }

  async webSocketError(ws: WebSocket) {
    this.dropPlayer(ws);
  }

  private dropPlayer(ws: WebSocket) {
    const me = ws.deserializeAttachment() as PlayerState | null;
    try {
      ws.close(1000, "bye");
    } catch {}
    if (me) this.broadcast({ t: "left", id: me.id }, ws);
  }

  private send(ws: WebSocket, msg: ServerMessage) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {}
  }

  private broadcast(msg: ServerMessage, except?: WebSocket) {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try {
        ws.send(data);
      } catch {}
    }
  }
}
