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
import { CREATION_ID_RE } from "../src/shareTypes.ts";
import { hashPassword, randomTokenSecret, signAccessToken, verifyAccessToken, verifyPassword } from "./auth.ts";

const SCARF_COLORS = ["#e63946", "#2a9d8f", "#f4a261", "#8e5cd9", "#3a86ff", "#ff70a6", "#06d6a0", "#ffbe0b"];
const ARCHIVE_PAGE_SIZE = 24;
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
  private metaCache: MetaRow | null | undefined = undefined;
  private lastGesture = new WeakMap<WebSocket, number>();
  private players = new Map<WebSocket, PlayerState>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS creations (
      id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS idx_creations_created_at ON creations (created_at)");
    // Only the active set lives in creations. Keep the same image keys and JSON
    // when moving drawings, including those created before the archive existed.
    this.sql.exec(`CREATE TABLE IF NOT EXISTS archive (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      data TEXT NOT NULL
    )`);
    // Separate the creating device's capability from the rotating guest secret.
    // Legacy villages without a verified creator cannot be claimed by a visitor.
    this.sql.exec("CREATE TABLE IF NOT EXISTS owner (id INTEGER PRIMARY KEY CHECK (id = 1), secret TEXT NOT NULL)");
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
    if (this.metaCache !== undefined) return this.metaCache;
    const rows = this.sql.exec<MetaRow>("SELECT * FROM meta WHERE id = 1").toArray();
    this.metaCache = rows[0] ?? null;
    return this.metaCache;
  }

  private ownerSecret(): string | undefined {
    return this.sql.exec<{ secret: string }>("SELECT secret FROM owner WHERE id = 1").toArray()[0]?.secret;
  }

  private hasCreations(): boolean {
    return this.sql.exec("SELECT 1 FROM creations UNION ALL SELECT 1 FROM archive LIMIT 1").toArray().length > 0;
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

  async checkAccess(token: string | null): Promise<{ allowed: boolean; locked: boolean; owner: boolean }> {
    const meta = this.readMeta();
    if (!meta || !meta.password_hash) return { allowed: false, locked: !!meta, owner: false };
    if (token?.startsWith("owner-")) {
      const secret = this.ownerSecret();
      const owner = !!secret && await verifyAccessToken(token, secret);
      return { allowed: owner, locked: true, owner };
    }
    const allowed = await verifyAccessToken(token, meta.token_secret);
    return { allowed: allowed && this.readMeta()?.token_secret === meta.token_secret, locked: true, owner: false };
  }

  async createWorld(
    worldId: string,
    input: { name: string; theme: ThemeSettings; password: string },
  ): Promise<CreateWorldResult> {
    if (this.readMeta() || this.hasCreations()) {
      return { ok: false, status: 409, error: "A village with that code already exists." };
    }
    const now = Date.now();
    const theme = sanitizeThemeSettings(input.theme);
    const tokenSecret = randomTokenSecret();
    const hashed = await hashPassword(input.password);
    if (this.readMeta()) return { ok: false, status: 409, error: "Village already exists." };

    this.sql.exec(
      `INSERT INTO meta (
        id, name, theme, password_hash, password_salt, password_iters,
        token_secret, failed_attempts, locked_until, created_at, updated_at
      ) VALUES (1, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
      input.name,
      JSON.stringify(theme),
      hashed.hash,
      hashed.salt,
      hashed.iters,
      tokenSecret,
      now,
      now,
    );
    this.metaCache = undefined;

    const world = this.toWorldInfo(worldId, this.readMeta());
    const ownerSecret = randomTokenSecret();
    this.sql.exec("INSERT INTO owner (id, secret) VALUES (1, ?)", ownerSecret);
    return { ok: true, world, token: await signAccessToken(ownerSecret, "owner") };
  }

  async unlock(worldId: string, password: string): Promise<UnlockResult> {
    const meta = this.readMeta();
    if (!meta || !meta.password_hash || !meta.password_salt) {
      return { ok: false, status: 403, error: "This village needs owner recovery." };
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

    if (this.readMeta()?.token_secret !== meta.token_secret) return { ok: false, status: 401, error: "Password changed." };
    if (!valid) {
      const failed = meta.failed_attempts + 1;
      const backoffMs = failed >= 2 ? Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (failed - 2)) : 0;
      const lockedUntil = backoffMs > 0 ? Date.now() + backoffMs : 0;
      this.sql.exec("UPDATE meta SET failed_attempts = ?, locked_until = ? WHERE id = 1", failed, lockedUntil);
      this.metaCache = { ...meta, failed_attempts: failed, locked_until: lockedUntil };
      await new Promise((r) => setTimeout(r, 200));
      return { ok: false, status: 401, error: "Wrong password. Please try again." };
    }

    if (meta.failed_attempts > 0 || meta.locked_until > 0) {
      this.sql.exec("UPDATE meta SET failed_attempts = 0, locked_until = 0 WHERE id = 1");
      this.metaCache = { ...meta, failed_attempts: 0, locked_until: 0 };
    }
    const token = await signAccessToken(meta.token_secret);
    return { ok: true, world: this.toWorldInfo(worldId, meta), token };
  }

  async updateSettings(
    worldId: string,
    input: { name?: string; theme?: ThemeSettings; password?: string | null },
  ): Promise<{ world: WorldInfo; token?: string }> {
    const existing = this.readMeta();
    const ownerSecret = this.ownerSecret();
    if (!existing || !ownerSecret) throw new Error("Owner recovery required");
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

    if (input.password) {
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
    this.metaCache = undefined;

    const world = this.toWorldInfo(worldId, this.readMeta());
    for (const ws of this.ctx.getWebSockets()) {
      const revoked = authChanged && !this.ctx.getTags(ws).includes("owner");
      this.send(ws, { t: "settings", name: world.name, theme: world.theme,
        locked: world.locked, themeChanged, authChanged: revoked });
      if (revoked) {
        try { ws.close(4001, "Password changed"); } catch {}
      }
    }
    return { world, token: await signAccessToken(ownerSecret, "owner") };
  }

  async list(): Promise<Creation[]> {
    return this.sql
      .exec<{ data: string }>("SELECT data FROM creations ORDER BY created_at, id")
      .toArray()
      .map((row) => JSON.parse(row.data) as Creation);
  }

  async getCreation(id: string): Promise<Creation | null> {
    const row = this.sql.exec<{ data: string }>("SELECT data FROM creations WHERE id = ? LIMIT 1", id).toArray()[0];
    return row ? (JSON.parse(row.data) as Creation) : null;
  }

  /** Only used on the usage ledger (worker/limits.ts): adds today's points to every key, or to none if one is full. */
  async spend(points: number, budgets: Array<{ key: string; cap: number }>): Promise<boolean> {
    const day = Math.floor(Date.now() / 86_400_000);
    this.sql.exec("CREATE TABLE IF NOT EXISTS ai_usage (key TEXT PRIMARY KEY, day INTEGER NOT NULL, points INTEGER NOT NULL)");
    this.sql.exec("DELETE FROM ai_usage WHERE day < ?", day);
    for (const b of budgets) {
      const row = this.sql.exec<{ points: number }>("SELECT points FROM ai_usage WHERE key = ?", b.key).toArray()[0];
      if ((row?.points ?? 0) + points > b.cap) return false;
    }
    for (const b of budgets) {
      this.sql.exec(
        "INSERT INTO ai_usage (key, day, points) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET points = points + excluded.points",
        b.key, day, points,
      );
    }
    return true;
  }

  async imageAccess(token: string | null, id: string): Promise<"locked" | "missing" | "ok"> {
    const access = await this.checkAccess(token);
    if (!access.allowed) return "locked";
    if (this.sql.exec("SELECT 1 FROM creations WHERE id = ?", id).toArray().length) return "ok";
    if (access.owner && this.sql.exec("SELECT 1 FROM archive WHERE id = ?", id).toArray().length) return "ok";
    return "missing";
  }

  async listArchive(before: number): Promise<{ creations: Creation[]; next: string | null }> {
    const rows = this.sql.exec<{ seq: number; data: string }>(
      "SELECT seq, data FROM archive WHERE seq < ? ORDER BY seq DESC LIMIT ?", before, ARCHIVE_PAGE_SIZE + 1,
    ).toArray();
    const page = rows.slice(0, ARCHIVE_PAGE_SIZE);
    return {
      creations: page.map(row => JSON.parse(row.data) as Creation),
      next: rows.length > page.length ? String(page.at(-1)!.seq) : null,
    };
  }

  // Runs inside a transaction. created_at orders arrivals in the scene, while
  // the JSON retains the original creation date through any number of restores.
  private activate(creation: Creation): string | null {
    const { total, newest } = this.sql.exec<{ total: number; newest: number | null }>(
      "SELECT COUNT(*) AS total, MAX(created_at) AS newest FROM creations",
    ).one();
    let archivedId: string | null = null;
    if (total >= MAX_CREATIONS_PER_WORLD) {
      archivedId = this.sql.exec<{ id: string }>("SELECT id FROM creations ORDER BY created_at, id LIMIT 1").one().id;
      this.sql.exec("INSERT INTO archive (id, data) SELECT id, data FROM creations WHERE id = ?", archivedId);
      this.sql.exec("DELETE FROM creations WHERE id = ?", archivedId);
    }
    this.sql.exec("INSERT INTO creations (id, data, created_at) VALUES (?, ?, ?)",
      creation.id, JSON.stringify(creation), Math.max(Date.now(), (newest ?? 0) + 1));
    return archivedId;
  }

  private announceArrival(creation: Creation, archivedId: string | null) {
    if (archivedId) this.broadcast({ t: "removed", id: archivedId });
    this.broadcast({ t: "creation", creation });
  }

  async add(creation: Creation): Promise<string | null> {
    const archivedId = this.ctx.storage.transactionSync(() => this.activate(creation));
    this.announceArrival(creation, archivedId);
    return archivedId;
  }

  async restore(id: string): Promise<"missing" | "active" | { creation: Creation; archivedId: string | null }> {
    const result = this.ctx.storage.transactionSync(() => {
      const row = this.sql.exec<{ data: string }>("SELECT data FROM archive WHERE id = ?", id).toArray()[0];
      if (!row) return this.sql.exec("SELECT 1 FROM creations WHERE id = ?", id).toArray().length ? "active" as const : "missing" as const;
      const creation = JSON.parse(row.data) as Creation;
      this.sql.exec("DELETE FROM archive WHERE id = ?", id);
      return { creation, archivedId: this.activate(creation) };
    });
    if (typeof result !== "string") this.announceArrival(result.creation, result.archivedId);
    return result;
  }

  async remove(id: string, archived: boolean): Promise<"removed" | "changed" | "missing"> {
    const result = archived
      ? this.sql.exec("DELETE FROM archive WHERE id = ?", id)
      : this.sql.exec("DELETE FROM creations WHERE id = ?", id);
    if (!result.rowsWritten) {
      const other = archived
        ? this.sql.exec("SELECT 1 FROM creations WHERE id = ?", id)
        : this.sql.exec("SELECT 1 FROM archive WHERE id = ?", id);
      return other.toArray().length ? "changed" : "missing";
    }
    if (!archived) this.broadcast({ t: "removed", id });
    return "removed";
  }

  private getPlayer(ws: WebSocket): PlayerState | null {
    const cached = this.players.get(ws);
    if (cached) return cached;
    const restored = ws.deserializeAttachment() as PlayerState | null;
    if (restored) this.players.set(ws, restored);
    return restored;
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
    this.ctx.acceptWebSocket(server, [access.owner ? "owner" : "guest"]);
    server.serializeAttachment(me);
    this.players.set(server, me);

    const players: PlayerState[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === server) continue;
      const p = this.getPlayer(ws);
      if (p) players.push(p);
    }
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
    if (!msg || typeof msg !== "object") return;
    const me = this.getPlayer(ws);
    if (!me) return;
    if (msg.t === "gesture") {
      const now = Date.now();
      if (now - (this.lastGesture.get(ws) ?? 0) < 300) return;
      const g = msg.gesture;
      if (!g) return;
      // Rebuild the message from validated fields and the socket's own identity.
      if (g.action === "greet" && typeof g.drawing === "string" && CREATION_ID_RE.test(g.drawing)) {
        this.broadcast({ t: "gesture", id: me.id, gesture: { action: "greet", drawing: g.drawing } }, ws);
      } else if (g.action === "wave" || g.action === "jump" || g.action === "star" || g.action === "rally") {
        this.broadcast({ t: "gesture", id: me.id, gesture: { action: g.action } }, ws);
      } else return;
      this.lastGesture.set(ws, now);
      return;
    }
    if (msg.t !== "move") return;
    const finite = (n: unknown, fallback: number) =>
      typeof n === "number" && Number.isFinite(n) ? Math.max(-200, Math.min(200, n)) : fallback;
    const nextColor =
      typeof msg.color === "string" && HEX_COLOR_RE.test(msg.color.trim())
        ? msg.color.trim().toLowerCase()
        : me.color;
    const nextCharacter =
      msg.character !== undefined ? sanitizeCharacterId(msg.character) : (me.character ?? DEFAULT_CHARACTER_ID);
    const nextX = finite(msg.x, me.x);
    const nextZ = finite(msg.z, me.z);
    const nextRy = finite(msg.ry, me.ry);
    const nextMoving = !!msg.moving;
    if (
      nextX === me.x &&
      nextZ === me.z &&
      nextRy === me.ry &&
      nextMoving === me.moving &&
      nextColor === me.color &&
      nextCharacter === me.character
    ) {
      return;
    }
    const next: PlayerState = {
      ...me,
      color: nextColor,
      character: nextCharacter,
      x: nextX,
      z: nextZ,
      ry: nextRy,
      moving: nextMoving,
    };
    this.players.set(ws, next);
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
    const me = this.getPlayer(ws);
    this.players.delete(ws);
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
    const sockets = this.ctx.getWebSockets();
    if (sockets.length === 0 || (sockets.length === 1 && sockets[0] === except)) return;
    const data = JSON.stringify(msg);
    for (const ws of sockets) {
      if (ws === except) continue;
      try {
        ws.send(data);
      } catch {
        this.players.delete(ws);
        try {
          ws.close(1011, "send failed");
        } catch {}
      }
    }
  }
}
