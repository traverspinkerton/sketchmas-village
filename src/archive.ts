import type { GrownUpGate } from "./kids.ts";
import { ApiError, AuthError, deleteCreation, listArchive, restoreCreation, type Arrival } from "./net.ts";
import { imageUrl, MAX_CREATIONS_PER_WORLD, type Creation } from "./shared.ts";

/** Owner actions are gated once per visit to the saved drawings panel. */
export function setupArchive(
  world: string,
  gate: GrownUpGate,
  isOwner: () => boolean,
  onRestore: (result: Arrival) => void,
  onAuthError: () => void,
  reconcile: () => void,
) {
  const panel = document.getElementById("friends")!;
  const active = document.getElementById("active-friends")!;
  const archive = document.getElementById("archive")!;
  const list = document.getElementById("archive-list")!;
  const status = document.getElementById("archive-status")!;
  const open = document.getElementById("btn-archive")!;
  const back = document.getElementById("archive-back")!;
  const more = document.getElementById("archive-more") as HTMLButtonElement;
  const refresh = document.getElementById("archive-refresh") as HTMLButtonElement;
  document.getElementById("archive-info")!.textContent =
    `Up to ${MAX_CREATIONS_PER_WORLD} drawings can play at once. When the village is full, the friend who has been there longest moves here to make room.`;

  let session = 0;
  let next: string | null = null;
  let busy = false;
  let dirty = false;
  let timer = 0;

  function close() {
    if (archive.hidden) return;
    session++;
    window.clearTimeout(timer);
    archive.hidden = true;
    active.hidden = false;
    list.replaceChildren();
    status.textContent = "";
    next = null;
    dirty = false;
    setBusy(false);
    panel.scrollTop = 0;
  }

  function setBusy(value: boolean) {
    busy = value;
    refresh.disabled = more.disabled = value;
    more.hidden = next === null;
    list.inert = value;
    list.setAttribute("aria-busy", String(value));
  }

  function card(c: Creation) {
    const li = document.createElement("li");
    li.className = "friend-card";
    li.dataset.id = c.id;
    li.innerHTML = `
      <div class="archive-preview">
        <span class="friend-thumb-wrap"><img alt="" loading="lazy" decoding="async"></span>
        <span class="who"><b></b><small></small></span>
      </div>
      <div class="friend-grownup-row">
        <button type="button" class="archive-delete remove-btn">Delete</button>
        <button type="button" class="archive-restore">Restore</button>
      </div>`;
    li.querySelector("img")!.src = imageUrl(world, c.id);
    li.querySelector("b")!.textContent = c.name;
    li.querySelector("small")!.textContent = c.artist ? `${c.kind} · by ${c.artist}` : c.kind;
    for (const action of ["restore", "delete"] as const) {
      const button = li.querySelector<HTMLButtonElement>(".archive-" + action)!;
      button.setAttribute("aria-label", button.textContent + " " + c.name);
      button.onclick = () => {
        if (busy || archive.hidden || !isOwner() || !li.isConnected) return;
        const question = action === "restore"
          ? `Restore “${c.name}” to the village? If it’s full, the friend who has been there longest will move to Saved drawings.`
          : `Permanently delete “${c.name}” from Saved drawings? This cannot be undone.`;
        if (window.confirm(question)) void load(null, { action, id: c.id });
      };
    }
    return li;
  }

  async function load(before: string | null, change?: { action: "delete" | "restore"; id: string }) {
    if (busy || archive.hidden || !isOwner()) return;
    const visit = session;
    setBusy(true);
    status.textContent = change ? "Updating saved drawings…" : "Loading saved drawings…";
    let notice = "";
    try {
      if (change) {
        try {
          if (change.action === "restore") {
            const result = await restoreCreation(world, change.id);
            if (isOwner()) onRestore(result);
            notice = result.archivedId ? "Restored. Another friend moved here to make room." : "Restored to the village.";
          } else {
            await deleteCreation(world, change.id, "archive");
            notice = "Drawing deleted.";
          }
        } catch (error) {
          if (!(error instanceof ApiError) || ![404, 409].includes(error.status)) throw error;
          notice = "That drawing has already moved or been removed. The list has been updated.";
          reconcile();
        }
        if (visit !== session) return invalidate();
      }
      dirty = false;
      const page = await listArchive(world, before);
      if (visit !== session) return;
      if (before === null) {
        list.replaceChildren();
        panel.scrollTop = 0;
      }
      list.append(...page.creations.map(card));
      next = page.next;
      status.textContent = notice || (list.childElementCount ? "" : "No saved drawings yet.");
    } catch (error) {
      if (visit !== session) return;
      if (error instanceof AuthError) return onAuthError();
      if (change) reconcile();
      status.textContent = (notice || "Couldn’t confirm the latest changes.") + " Choose Refresh to check again.";
    } finally {
      if (visit === session) {
        setBusy(false);
        if (dirty) invalidate();
      }
    }
  }

  // A full village can archive a burst of drawings while a family uploads a batch.
  function invalidate() {
    if (archive.hidden) return;
    dirty = true;
    window.clearTimeout(timer);
    if (!busy) timer = window.setTimeout(() => { if (dirty) void load(null); }, 350);
  }

  open.onclick = () => {
    if (!isOwner()) return;
    gate.require("open saved drawings", () => {
      if (!isOwner() || !panel.classList.contains("open")) return;
      active.hidden = true;
      archive.hidden = false;
      panel.scrollTop = 0;
      back.focus();
      void load(null);
    });
  };
  back.onclick = () => { close(); open.focus(); };
  refresh.onclick = () => void load(null);
  more.onclick = () => { if (next !== null) void load(next); };
  return { close, invalidate };
}
