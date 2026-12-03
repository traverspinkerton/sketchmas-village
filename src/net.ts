import type { ClientMessage, Creation, ServerMessage } from "./shared.ts";

export async function listCreations(world: string): Promise<Creation[]> {
  const res = await fetch(`/api/worlds/${world}/creations`);
  if (!res.ok) throw new Error(`list failed: ${res.status}`);
  return ((await res.json()) as { creations: Creation[] }).creations;
}

export async function uploadCreation(
  world: string,
  body: { image: Blob; preview: Blob; hint: string; artist: string; holiday: string; x: number; z: number; aspect: number },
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
  const res = await fetch(`/api/worlds/${world}/creations`, { method: "POST", body: form });
  if (!res.ok) {
    const msg = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error((msg as { error?: string }).error ?? "Upload failed");
  }
  return ((await res.json()) as { creation: Creation }).creation;
}

export async function deleteCreation(world: string, id: string): Promise<void> {
  const res = await fetch(`/api/worlds/${world}/creations/${id}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error("Delete failed");
}

/** Live connection to the world: new drawings and other visitors' penguins. Reconnects on its own. */
export class Live {
  private ws: WebSocket | null = null;
  private retry = 500;
  private closed = false;

  constructor(private world: string, private onMessage: (m: ServerMessage) => void) {
    this.connect();
  }

  private connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/api/worlds/${this.world}/ws`);
    this.ws = ws;
    ws.onopen = () => (this.retry = 500);
    ws.onmessage = (e) => {
      try {
        this.onMessage(JSON.parse(e.data as string) as ServerMessage);
      } catch {}
    };
    ws.onclose = () => {
      if (this.closed) return;
      setTimeout(() => this.connect(), this.retry);
      this.retry = Math.min(10000, this.retry * 2);
    };
  }

  send(msg: ClientMessage) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }
}
