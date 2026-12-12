import { shutter, tap } from "./audio.ts";
import type { FilamentGraphics } from "./filament/bridge.ts";
import type { Controls, Player } from "./player.ts";

interface CameraHost {
  controls: Controls;
  player: Player;
  graphics: FilamentGraphics;
  pose(): void;
  closePanels(): void;
  guard(reason: string, proceed: () => void, cancel: () => void): void;
  toast(text: string): void;
}

// Compose only the renderer's pixels. HUD, names, room codes and chat bubbles stay out.
function framePhoto(out: HTMLCanvasElement, photo: HTMLCanvasElement, frame: number) {
  const w = photo.width, h = photo.height;
  const unit = Math.min(w, h);
  const pad = frame === 2 ? 0 : Math.round(unit * 0.035);
  out.width = w + 2 * pad;
  out.height = h + 5 * pad;
  const ctx = out.getContext("2d")!;
  ctx.fillStyle = frame ? "#ffedf2" : "#fff9e4";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(photo, pad, pad);
  if (!pad) return;
  const ink = frame ? "#cb385d" : "#1b608b";
  const mid = h + 3 * pad;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `bold ${pad * 1.9}px Fredoka, sans-serif`;
  ctx.fillStyle = ink;
  ctx.fillText("Sketch Village", out.width / 2, mid);
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(out.width / 2 + side * pad * 7.6, mid);
    ctx.rotate(side * 0.22);
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const angle = Math.PI * i / 5;
      const r = pad * (i % 2 ? 0.55 : 1.12);
      ctx.lineTo(Math.sin(angle) * r, -Math.cos(angle) * r);
    }
    ctx.closePath();
    ctx.fillStyle = frame ? "#ff89a3" : "#ffcf2e";
    ctx.strokeStyle = ink;
    ctx.lineJoin = "round";
    ctx.lineWidth = pad * 0.12;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

export function setupPostcard(host: CameraHost) {
  const { controls, player, graphics } = host;
  const get = <T extends HTMLElement = HTMLButtonElement>(selector: string) => document.querySelector<T>(selector)!;
  const finder = get<HTMLElement>("#viewfinder");
  const card = get<HTMLDialogElement>("#postcard");
  const canvas = get<HTMLCanvasElement>("#postcard canvas");
  const frames = Array.from(card.querySelectorAll<HTMLButtonElement>(".frame-picker button"));
  const share = get("#send-photo");
  const save = get("#save-photo");
  const status = get<HTMLElement>("#postcard [role=status]");
  const trigger = get("#shutter");
  let previous: Pick<Controls, "distance" | "pitch" | "yaw"> | null = null;
  let image: HTMLCanvasElement | null = null;
  let file: File | null = null;
  let frame = 0;
  let revision = 0;

  function exit() {
    if (!previous) return;
    revision++;
    if (card.open) card.close();
    Object.assign(controls, previous);
    previous = image = file = null;
    controls.reset();
    controls.photoMode = false;
    finder.hidden = true;
    document.body.classList.remove("taking-photo");
    canvas.width = canvas.height = 0;
    get("#btn-photo").focus();
  }
  function open() {
    if (previous) return;
    tap();
    host.closePanels();
    previous = { distance: controls.distance, pitch: controls.pitch, yaw: controls.yaw };
    controls.reset();
    controls.photoMode = true;
    player.clearWalkTarget();
    player.showcase = null;
    player.greet();
    document.body.classList.add("taking-photo");
    finder.hidden = false;
    trigger.disabled = false;
    trigger.focus();
  }
  function message(text: string) {
    status.textContent = text;
    status.hidden = !text;
  }
  function paint(index: number) {
    if (!image) return;
    frame = index;
    const current = ++revision;
    frames.forEach((button, i) => button.setAttribute("aria-pressed", String(i === frame)));
    framePhoto(canvas, image, frame);
    save.disabled = share.disabled = true;
    file = null;
    message("");
    canvas.toBlob(blob => {
      if (revision !== current) return;
      if (!blob) return message("Couldn’t make the image. Try another shot.");
      file = new File([blob], "sketch-village.png", { type: "image/png" });
      share.hidden = !navigator.canShare?.({ files: [file] });
      save.disabled = share.disabled = false;
    }, "image/png");
  }
  frames.forEach((button, i) => button.onclick = () => { tap(); paint(i); });
  trigger.onclick = async () => {
    const current = ++revision;
    trigger.disabled = true;
    shutter();
    const shot = await graphics.capture(1920);
    if (current !== revision) return;
    trigger.disabled = false;
    if (!shot) return host.toast("The camera is still warming up. Try again!");
    image = shot;
    paint(frame);
    card.showModal();
  };
  get("#pose").onclick = host.pose;
  get("#zoom-photo").onclick = () => {
    tap();
    controls.distance = controls.distance > 8 ? 7 : controls.distance > 5 ? 4 : 11;
  };
  get("#btn-photo").onclick = open;
  get(".exit-photo").onclick = exit;
  get("#postcard .book-close").onclick = exit;
  get("#retake").onclick = () => { card.close(); image = null; trigger.focus(); };
  card.oncancel = exit;
  window.addEventListener("keydown", e => {
    if (e.key === "Escape" && previous && !card.open) exit();
  });

  function exportPhoto(send: boolean) {
    if (!file || !previous) return;
    const snapshot = file;
    card.close();
    const restore = () => {
      if (previous && image && !card.open) card.showModal();
    };
    host.guard(send ? "share the postcard" : "save a postcard", () => {
      if (!previous) return;
      restore();
      if (send) {
        void navigator.share({ files: [snapshot] }).catch(err => {
          if (err.name !== "AbortError") message("Try saving the image and sharing it from your photos.");
        });
      } else {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(snapshot);
        a.download = snapshot.name;
        document.body.append(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      }
    }, restore);
  }
  save.onclick = () => exportPhoto(false);
  share.onclick = () => exportPhoto(true);
  return { get active() { return !!previous; }, exit };
}
