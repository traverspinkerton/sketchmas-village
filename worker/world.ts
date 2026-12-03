import { DurableObject } from "cloudflare:workers";
import type { Env } from "../alchemy.run.ts";
import {
  MAX_CREATIONS_PER_WORLD,
  type ClientMessage,
  type Creation,
  type PlayerState,
  type ServerMessage,
} from "../src/shared.ts";

const SCARF_COLORS = ["#e63946", "#2a9d8f", "#f4a261", "#8e5cd9", "#3a86ff", "#ff70a6", "#06d6a0", "#ffbe0b"];

/**
 * One Durable Object per world code. SQLite holds the creations; hibernatable
 * WebSockets fan out new creations and player positions to everyone in the world.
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
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    const id = crypto.randomUUID().slice(0, 8);
    const color = SCARF_COLORS[Math.floor(Math.random() * SCARF_COLORS.length)]!;
    const me: PlayerState = { id, color, x: 0, z: 6, ry: 0, moving: false };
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
    const next: PlayerState = {
      ...me,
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
