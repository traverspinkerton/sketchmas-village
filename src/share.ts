/**
 * "Share on social media": the share sheet (village or one drawing), the
 * "Share <name>" chip after tapping a drawing, and the landing overlay that
 * greets people who open a shared drawing's link (/s/<world>/<id>).
 *
 * No third-party scripts: the Web Share API where available, otherwise plain
 * share-intent URLs, copy link, and image/video downloads.
 */
import type * as THREE from "three";
import type { Creation } from "./shared.ts";
import type { CardPalette, Subject } from "./sharecard.ts";

let sharecardMod: Promise<typeof import("./sharecard.ts")> | null = null;
function loadSharecard() {
  return (sharecardMod ??= import("./sharecard.ts"));
}
function clipSupported(): boolean {
  return typeof MediaRecorder !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function";
}
import {
  CREATION_ID_RE,
  publicText,
  SHARE_VILLAGE_TEXT,
  shareCharacterText,
  shareDrawingPath,
  shareInfoPath,
  type SharedCharacter,
} from "./shareTypes.ts";

/** What the sharing UI needs from the app (wired up in main.ts). */
export interface ShareHost {
  world: string;
  /** The village's display name (from its settings). */
  villageName(): string;
  /** True when the village has a password: no public village card, and the landing defers to the unlock prompt. */
  isLocked(): boolean;
  palette: CardPalette;
  creations(): Creation[];
  /** The creature's animated group in the scene (cloned for the card), if it's loaded. */
  liveModel(id: string): THREE.Object3D | null;
  /** A fresh frame of the village, for the village card. */
  snapshot(): Promise<HTMLCanvasElement | null>;
  /** URL of a drawing's cutout PNG, with whatever access the village needs. */
  imageSrc(id: string): string;
  /** fetch() with the village's access token (`Authorization: Bearer`). */
  fetch(input: string, init?: RequestInit): Promise<Response>;
  toast(html: string): void;
  /**
   * Leave the welcome/landing screen and start playing. For a locked village without a token this
   * shows the password prompt first; `onReady` runs once the village is actually open.
   */
  enterWorld(onReady: () => void): void;
  /** Walk up to a drawing. */
  visit(id: string): void;
  /** Start making a brand-new village (the create-village screen). */
  startNewVillage(): void;
  closePanels(): void;
  /** Optional grown-up gate before opening the share sheet (and its external links). */
  guardShare?: (reason: string, proceed: () => void) => void;
}

type Img = HTMLImageElement | HTMLCanvasElement;

interface Job {
  kind: "creation" | "village";
  creation?: Creation;
  showArtist: boolean;
  /** Bumped whenever the card must be redrawn; stale renders are dropped. */
  version: number;
  card?: { blob: Blob; url: string; version: number };
  rendering?: Promise<void>;
  upload?: { version: number; url: string };
  clip?: { blob: Blob; ext: string; type: string };
  drawing?: Img;
  subject?: Subject;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "drawing";

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image failed: ${url}`));
    img.src = url;
  });
}

/** /s/<world>/<id>, captured before main.ts rewrites the URL to /w/<world>. */
const LANDING = (() => {
  const m = location.pathname.match(/^\/s\/([a-z0-9-]+)\/([0-9a-f-]{36})\/?$/);
  return m && CREATION_ID_RE.test(m[2]!) ? { world: m[1]!, id: m[2]! } : null;
})();

const ICON = {
  share: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l4.5 4.5-1.4 1.4L13 6.8V15h-2V6.8L8.9 8.9 7.5 7.5zM5 12h2v7h10v-7h2v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z" fill="currentColor"/></svg>`,
  close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>`,
  link: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.6 13.4a1 1 0 0 1 0-1.4l3.5-3.5a3 3 0 1 1 4.2 4.2l-2 2-1.4-1.4 2-2a1 1 0 1 0-1.4-1.4L12 13.4a1 1 0 0 1-1.4 0zM13.4 10.6a1 1 0 0 1 0 1.4l-3.5 3.5a3 3 0 1 1-4.2-4.2l2-2 1.4 1.4-2 2a1 1 0 1 0 1.4 1.4L12 10.6a1 1 0 0 1 1.4 0z" fill="currentColor"/></svg>`,
  x: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h4.6l3.8 5.2L17 4h2.6l-6 6.9L20 20h-4.6l-4.1-5.6L6.4 20H3.8l6.3-7.2z" fill="currentColor"/></svg>`,
  facebook: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13.5 21v-7.5H16l.4-3h-2.9V8.7c0-.9.3-1.5 1.5-1.5h1.5V4.6c-.3 0-1.2-.1-2.2-.1-2.2 0-3.8 1.3-3.8 3.8v2.2H8v3h2.5V21z" fill="currentColor"/></svg>`,
  whatsapp: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 0 0-7.8 13.5L3 21l4.6-1.2A9 9 0 1 0 12 3zm4.6 12.6c-.2.6-1.1 1.1-1.6 1.2-.4 0-.9.1-2.9-.7-2.4-1-4-3.4-4.1-3.6-.1-.2-1-1.3-1-2.5s.6-1.8.9-2c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 1.9c.1.2.1.3 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.7 1.2 1.6 1.9 1.1.9 2 1.2 2.2 1.4.3.1.5.1.6-.1l.9-1c.2-.3.4-.2.6-.1l1.8.9c.3.1.4.2.5.3.1.2.1.6-.1 1.2z" fill="currentColor"/></svg>`,
  reddit: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.2a2 2 0 0 0-3.4-1.4 9.6 9.6 0 0 0-5-1.6l.9-3.9 2.8.6a1.4 1.4 0 1 0 .2-1l-3.3-.7a.5.5 0 0 0-.6.4l-1 4.6a9.7 9.7 0 0 0-5.1 1.6A2 2 0 1 0 4.3 14a3.6 3.6 0 0 0 0 .6c0 3 3.5 5.4 7.7 5.4s7.7-2.4 7.7-5.4V14a2 2 0 0 0 1.3-1.8zM8 13.5a1.3 1.3 0 1 1 2.6 0 1.3 1.3 0 0 1-2.6 0zm7.3 3.4a4.8 4.8 0 0 1-3.3 1 4.8 4.8 0 0 1-3.3-1 .4.4 0 0 1 .5-.6 4 4 0 0 0 2.8.8 4 4 0 0 0 2.8-.8.4.4 0 0 1 .5.6zm-.2-2.1a1.3 1.3 0 1 1 0-2.6 1.3 1.3 0 0 1 0 2.6z" fill="currentColor"/></svg>`,
  email: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm0 2v.4l8 5 8-5V7zm16 2.8l-8 5-8-5V17h16z" fill="currentColor"/></svg>`,
  image: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 3h2v9.2l3.3-3.3 1.4 1.4-5.7 5.7-5.7-5.7 1.4-1.4 3.3 3.3zM4 18h16v2H4z" fill="currentColor"/></svg>`,
  video: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h11a2 2 0 0 1 2 2v1.5l4-2.5v10l-4-2.5V16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" fill="currentColor"/></svg>`,
};

const TARGETS = [
  { id: "copy", label: "Copy link", icon: ICON.link },
  { id: "x", label: "X", icon: ICON.x },
  { id: "facebook", label: "Facebook", icon: ICON.facebook },
  { id: "whatsapp", label: "WhatsApp", icon: ICON.whatsapp },
  { id: "reddit", label: "Reddit", icon: ICON.reddit },
  { id: "email", label: "Email", icon: ICON.email },
  { id: "image", label: "Save image", icon: ICON.image },
  { id: "video", label: "Make a video", icon: ICON.video },
] as const;
type TargetId = (typeof TARGETS)[number]["id"];

export class Sharing {
  private job: Job | null = null;
  private sheet: HTMLElement;
  private chip: HTMLButtonElement;
  private chipTimer = 0;
  private returnFocus: HTMLElement | null = null;
  /** Share data prepared when the browser said the tap had "expired"; the next tap shares it directly. */
  private pending: ShareData | null = null;
  private landingLoop = 0;
  private landingEl: HTMLElement | null = null;

  constructor(private host: ShareHost) {
    this.sheet = this.buildSheet();
    this.chip = document.createElement("button");
    this.chip.className = "share-chip";
    this.chip.hidden = true;
    document.body.append(this.sheet, this.chip);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.isOpen) this.close();
    });
  }

  get isOpen() {
    return this.sheet.classList.contains("open");
  }

  // -------------------------------------------------------------------------
  // Entry points

  shareVillage() {
    const run = () => this.open({ kind: "village", showArtist: false, version: 0 });
    if (this.host.guardShare) this.host.guardShare("share this village", run);
    else run();
  }

  shareCreation(c: Creation) {
    this.hideChip();
    const run = () => this.open({ kind: "creation", creation: c, showArtist: false, version: 0 });
    if (this.host.guardShare) this.host.guardShare(`share ${c.name}`, run);
    else run();
  }

  /** After tapping a drawing: a big "Share <name>" button for a few seconds. */
  offer(c: Creation) {
    this.chip.innerHTML = `${ICON.share}<span>Share <b>${esc(c.name)}</b></span>`;
    this.chip.setAttribute("aria-label", `Share ${c.name}`);
    this.chip.onclick = () => this.shareCreation(c);
    this.chip.hidden = false;
    requestAnimationFrame(() => this.chip.classList.add("show"));
    clearTimeout(this.chipTimer);
    this.chipTimer = window.setTimeout(() => this.hideChip(), 6500);
  }

  /** A "Share" button for a row in the ♥ list. */
  friendButton(c: Creation): HTMLButtonElement {
    const b = document.createElement("button");
    b.className = "share";
    b.innerHTML = `${ICON.share}<span>Share</span>`;
    b.setAttribute("aria-label", `Share ${c.name}`);
    b.onclick = () => {
      this.host.closePanels();
      this.shareCreation(c);
    };
    return b;
  }

  private hideChip() {
    this.chip.classList.remove("show");
    clearTimeout(this.chipTimer);
    this.chipTimer = window.setTimeout(() => (this.chip.hidden = true), 250);
  }

  // -------------------------------------------------------------------------
  // Sheet

  private $(sel: string) {
    return this.sheet.querySelector(sel) as HTMLElement;
  }

  private buildSheet(): HTMLElement {
    const el = document.createElement("section");
    el.className = "sheet share-sheet";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-labelledby", "share-title");
    el.innerHTML = `
      <div class="sheet-card">
        <button class="close kid-close" data-share="close" aria-label="Close">${ICON.close}</button>
        <h3 id="share-title">Share</h3>
        <figure class="share-preview">
          <img alt="" />
          <figcaption class="share-wait" role="status">Making your card…</figcaption>
        </figure>
        <label class="share-artist" hidden>
          <input type="checkbox" />
          <span>Show the artist’s first name (<b></b>) on the card</span>
        </label>
        <p class="share-privacy"></p>
        <button class="big-btn share-native" data-share="native">${ICON.share}<span>Share</span></button>
        <div class="share-grid" role="group" aria-label="Share to">
          ${TARGETS.map((t) => `<button class="share-target t-${t.id}" data-target="${t.id}"><i>${t.icon}</i><span>${t.label}</span></button>`).join("")}
        </div>
        <p class="tip share-tip">Instagram or TikTok? Save the image or video, then post it from the app.</p>
      </div>`;
    el.addEventListener("click", (e) => {
      if (e.target === el) this.close();
    });
    (el.querySelector('[data-share="close"]') as HTMLElement).onclick = () => this.close();
    (el.querySelector('[data-share="native"]') as HTMLElement).onclick = () => void this.nativeShare();
    el.querySelectorAll<HTMLElement>("[data-target]").forEach((b) => (b.onclick = () => void this.target(b.dataset.target as TargetId, b)));
    const box = el.querySelector(".share-artist input") as HTMLInputElement;
    box.onchange = () => {
      if (!this.job) return;
      this.job.showArtist = box.checked;
      this.job.version++;
      this.job.clip = undefined;
      this.resetVideoButton();
      this.render();
    };
    return el;
  }

  private open(job: Job) {
    this.disposeJob();
    this.job = job;
    this.pending = null;
    this.host.closePanels();
    this.returnFocus = document.activeElement as HTMLElement | null;
    const c = job.creation;
    const village = this.host.villageName();
    const locked = this.host.isLocked();
    const name = c ? publicText(c, false).name : village;
    this.$("#share-title").textContent = c ? `Share ${name}` : `Share ${village}`;
    const artistRow = this.$(".share-artist");
    artistRow.hidden = !c?.artist;
    (this.$(".share-artist input") as HTMLInputElement).checked = false;
    if (c?.artist) this.$(".share-artist b").textContent = c.artist;
    this.$(".share-privacy").textContent = c
      ? `Sharing makes a public page for just this drawing. Nothing else in your village is shared${locked ? ", and your village stays locked" : ""}.`
      : locked
        ? "Your village is locked, so people will need the password to come in."
        : "Anyone with the link can visit your village and add drawings to it.";
    this.$(".share-native").hidden = typeof navigator.share !== "function";
    this.$(".share-native span").textContent = "Share";
    (this.$(".t-video") as HTMLElement).hidden = !c || !clipSupported();
    this.resetVideoButton();
    const img = this.$(".share-preview img") as HTMLImageElement;
    img.removeAttribute("src");
    img.alt = c ? `Share card: ${name}’s drawing next to its 3D self` : `Share card for ${village}`;
    this.sheet.classList.add("open");
    (this.$('[data-share="close"]') as HTMLElement).focus();
    this.render();
  }

  close() {
    this.sheet.classList.remove("open");
    this.returnFocus?.focus?.();
    this.disposeJob();
    this.job = null;
  }

  private disposeJob() {
    const j = this.job;
    if (!j) return;
    j.version = -1;
    if (j.card) URL.revokeObjectURL(j.card.url);
    j.subject?.dispose();
  }

  private resetVideoButton() {
    const b = this.$(".t-video");
    b.removeAttribute("disabled");
    (b.querySelector("span") as HTMLElement).textContent = "Make a video";
  }

  /** (Re)draws the card for the current options. */
  private render() {
    const job = this.job;
    if (!job) return;
    const version = job.version;
    const wait = this.$(".share-wait");
    wait.hidden = false;
    wait.textContent = "Making your card…";
    job.rendering = (async () => {
      const result = job.creation ? await this.renderCreationCard(job) : await this.renderVillageCard();
      if (job.version !== version) return;
      if (job.card) URL.revokeObjectURL(job.card.url);
      job.card = { blob: result.blob, url: URL.createObjectURL(result.blob), version };
      (this.$(".share-preview img") as HTMLImageElement).src = job.card.url;
      wait.hidden = true;
    })().catch((err) => {
      console.warn("share card failed", err);
      if (job.version === version) wait.textContent = "Couldn’t draw the card, but you can still share the link.";
    });
  }

  private cardText(job: Job) {
    const c = job.creation!;
    const t = publicText(c, job.showArtist);
    return { ...t, village: this.host.villageName() };
  }

  private async ensureSubject(job: Job) {
    const c = job.creation!;
    const [sc, drawing] = await Promise.all([
      loadSharecard(),
      job.drawing ? Promise.resolve(job.drawing) : loadImage(this.host.imageSrc(c.id)),
    ]);
    job.drawing = drawing;
    job.subject ??= sc.makeSubject(job.drawing, this.host.liveModel(c.id));
    return { sc, drawing: job.drawing, subject: job.subject };
  }

  private async renderCreationCard(job: Job) {
    const { sc, drawing, subject } = await this.ensureSubject(job);
    const t = this.cardText(job);
    return sc.renderCharacterCard({ drawing, subject, name: t.name, kind: t.kind, village: t.village, artist: t.artist, host: location.host, palette: this.host.palette });
  }

  private async renderVillageCard() {
    const [sc, snapshot] = await Promise.all([loadSharecard(), this.host.snapshot()]);
    const recent = this.host.creations().sort((a, b) => b.createdAt - a.createdAt).slice(0, 3);
    const drawings = (await Promise.all(recent.map((c) => loadImage(this.host.imageSrc(c.id)).catch(() => null)))).filter((d): d is HTMLImageElement => !!d);
    return sc.renderVillageCard({ snapshot, drawings, village: this.host.villageName(), count: this.host.creations().length, host: location.host, palette: this.host.palette });
  }

  // -------------------------------------------------------------------------
  // Sharing actions

  private linkFor(job: Job) {
    return job.creation ? `${location.origin}/s/${this.host.world}/${job.creation.id}` : `${location.origin}/w/${this.host.world}`;
  }

  private textFor(job: Job) {
    return job.creation ? shareCharacterText(this.cardText(job).name, this.host.villageName()) : SHARE_VILLAGE_TEXT;
  }

  /** Uploads the card (so link previews show it) and returns the public link. */
  private async ensureUploaded(job: Job): Promise<string> {
    if (job.upload && job.upload.version === job.version) return job.upload.url;
    await job.rendering;
    const version = job.version;
    const fallback = this.linkFor(job);
    if (!job.card || job.card.version !== version) {
      // No card (it failed to draw): a village link still works; a drawing needs its card.
      if (!job.creation) return fallback;
      throw new Error("The card isn’t ready yet.");
    }
    if (!job.creation && this.host.isLocked()) return fallback; // locked villages have no public village card
    const form = new FormData();
    form.set("card", job.card.blob, "card.png");
    if (job.creation) form.set("creationId", job.creation.id);
    form.set("showArtist", job.showArtist ? "1" : "0"); // the Worker takes the village name from its settings
    const res = await this.host.fetch(`/api/worlds/${this.host.world}/share-cards`, { method: "POST", body: form });
    if (!res.ok) {
      if (!job.creation) return fallback; // the village link works without a card
      const msg = ((await res.json().catch(() => ({}))) as { error?: string }).error;
      throw new Error(msg ?? "Couldn’t make the share link.");
    }
    const { url } = (await res.json()) as { url: string };
    const abs = new URL(url, location.origin).toString();
    if (job.version === version) job.upload = { version, url: abs };
    return abs;
  }

  private fileName(job: Job, ext: string) {
    const base = job.creation ? this.cardText(job).name : this.host.villageName();
    return `${slug(base)}-sketch-village.${ext}`;
  }

  private shareData(job: Job, url: string, file?: File): ShareData {
    const text = this.textFor(job);
    const title = job.creation ? `Meet ${this.cardText(job).name}!` : this.host.villageName();
    if (file && navigator.canShare?.({ files: [file] })) {
      // Many apps drop `url` when files are attached, so the link rides in the text.
      return { title, text: `${text} ${url}`, files: [file] };
    }
    return { title, text, url };
  }

  private async nativeShare() {
    const job = this.job;
    if (!job) return;
    if (this.pending) {
      const data = this.pending;
      this.pending = null;
      this.$(".share-native span").textContent = "Share";
      return this.runShare(data);
    }
    try {
      const url = await this.ensureUploaded(job);
      const file = job.card ? new File([job.card.blob], this.fileName(job, "png"), { type: "image/png" }) : undefined;
      await this.runShare(this.shareData(job, url, file));
    } catch (err) {
      this.shareFailed(err);
    }
  }

  private async runShare(data: ShareData) {
    try {
      await navigator.share(data);
    } catch (err) {
      if ((err as DOMException)?.name === "NotAllowedError") {
        // The upload took long enough that the browser no longer counts this as a tap.
        this.pending = data;
        this.$(".share-native span").textContent = "Ready! Tap to share";
        return;
      }
      if ((err as DOMException)?.name !== "AbortError") this.shareFailed(err);
    }
  }

  private shareFailed(err: unknown) {
    console.warn("share failed", err);
    this.host.toast(esc(err instanceof Error ? err.message : "Sharing didn’t work. Try again?"));
  }

  private async target(id: TargetId, button: HTMLElement) {
    const job = this.job;
    if (!job) return;
    if (id === "image") return this.saveImage(job);
    if (id === "video") return this.video(job, button);

    // Open the window now, while this still counts as a tap, then point it at the share page.
    const popup = id === "copy" || id === "email" ? null : window.open("about:blank", "_blank");
    try {
      const url = await this.ensureUploaded(job);
      const text = this.textFor(job);
      const e = encodeURIComponent;
      let intent = "";
      switch (id) {
        case "copy":
          try {
            await navigator.clipboard.writeText(url);
            this.host.toast("Link copied! Paste it anywhere to share.");
          } catch {
            prompt("Copy this link:", url);
          }
          return;
        case "email":
          location.href = `mailto:?subject=${e(job.creation ? `Meet ${this.cardText(job).name}!` : `Come visit ${this.host.villageName()}`)}&body=${e(`${text}\n\n${url}`)}`;
          return;
        case "x":
          intent = `https://x.com/intent/tweet?text=${e(text)}&url=${e(url)}`;
          break;
        case "facebook":
          intent = `https://www.facebook.com/sharer/sharer.php?u=${e(url)}`;
          break;
        case "whatsapp":
          intent = `https://wa.me/?text=${e(`${text} ${url}`)}`;
          break;
        case "reddit":
          intent = `https://www.reddit.com/submit?url=${e(url)}&title=${e(text)}`;
          break;
      }
      if (popup) {
        popup.opener = null;
        popup.location.href = intent;
      } else {
        window.open(intent, "_blank", "noopener");
      }
    } catch (err) {
      popup?.close();
      this.shareFailed(err);
    }
  }

  private download(blob: Blob, name: string) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  private async saveImage(job: Job) {
    await job.rendering;
    if (!job.card) return this.host.toast("The card isn’t ready yet.");
    this.download(job.card.blob, this.fileName(job, "png"));
    this.host.toast("Saved! Post it anywhere, even Instagram or TikTok.");
  }

  private async video(job: Job, button: HTMLElement) {
    const label = button.querySelector("span") as HTMLElement;
    if (job.clip) {
      const clip = job.clip;
      const file = new File([clip.blob], this.fileName(job, clip.ext), { type: clip.type });
      if (navigator.canShare?.({ files: [file] })) {
        try {
          const url = await this.ensureUploaded(job);
          await navigator.share({ files: [file], text: `${this.textFor(job)} ${url}` });
          return;
        } catch (err) {
          if ((err as DOMException)?.name === "AbortError") return;
        }
      }
      this.download(clip.blob, file.name);
      return;
    }
    button.setAttribute("disabled", "");
    label.textContent = "Recording…";
    try {
      const { sc, drawing, subject } = await this.ensureSubject(job);
      const t = this.cardText(job);
      const version = job.version;
      const clip = await sc.recordCharacterClip(
        { drawing, subject, name: t.name, kind: t.kind, village: t.village, artist: t.artist, host: location.host, palette: this.host.palette },
        4,
        (k) => (label.textContent = `Recording… ${Math.round(k * 100)}%`),
      );
      if (job.version !== version || this.job !== job) return;
      if (!clip) throw new Error("This browser can’t make videos. Try Save image instead.");
      job.clip = clip;
      label.textContent = typeof navigator.share === "function" ? "Share video" : "Save video";
      this.host.toast("Your video is ready!");
    } catch (err) {
      this.resetVideoButton();
      this.shareFailed(err);
    } finally {
      button.removeAttribute("disabled");
    }
  }

  // -------------------------------------------------------------------------
  // Landing: someone opened a shared drawing's link

  /** The shared drawing this page was opened for, if it belongs to `world`. */
  static landingFor(world: string): { world: string; id: string } | null {
    return LANDING && LANDING.world === world ? LANDING : null;
  }

  /** True while the "Meet <name>" overlay is up (main.ts keeps the welcome/unlock screens out of its way). */
  get landingOpen() {
    return !!this.landingEl?.isConnected && !this.landingEl.classList.contains("gone");
  }

  /** Shows the "Meet <name>" overlay if this page was opened from /s/<world>/<id>. */
  async showLanding(): Promise<void> {
    if (!LANDING) return;
    const { world, id } = LANDING;
    const el = document.createElement("div");
    el.className = "share-landing";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-labelledby", "landing-title");
    el.innerHTML = `
      <div class="landing-card">
        <div class="landing-art" aria-hidden="true">
          <div class="landing-paper"><img alt="" /></div>
          <svg class="landing-arrow" viewBox="0 0 60 40"><path d="M4 30C18 6 38 4 52 18M52 18l-12-1M52 18l-2 12" fill="none" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <div class="landing-stage"><canvas width="480" height="480"></canvas></div>
        </div>
        <h2 id="landing-title">Someone drew something!</h2>
        <p class="landing-sub"></p>
        <p class="landing-greeting" hidden></p>
        <div class="landing-actions">
          <button class="big-btn" data-landing="visit">Visit this village</button>
          <button class="big-btn berry" data-landing="make">✏️ Make my own Sketch Village</button>
        </div>
        <p class="tip">Draw something on paper, hold it up to the camera, and watch it come to life in 3D.</p>
      </div>`;
    el.style.setProperty("--sky-top", this.host.palette.skyTop);
    el.style.setProperty("--sky-bottom", this.host.palette.skyBottom);
    el.style.setProperty("--ground", this.host.palette.ground);
    document.body.append(el);
    this.landingEl = el;
    let finished = false;
    let landingSubject: Subject | null = null;
    const finish = () => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(this.landingLoop);
      landingSubject?.dispose();
      landingSubject = null;
      el.classList.add("gone");
      setTimeout(() => el.remove(), 500);
    };
    (el.querySelector('[data-landing="visit"]') as HTMLElement).onclick = () => {
      finish();
      // Locked villages show the password prompt here; we walk up to the drawing once it's open.
      this.host.enterWorld(() => this.visitWhenLoaded(id));
    };
    (el.querySelector('[data-landing="make"]') as HTMLElement).onclick = () => this.host.startNewVillage();
    (el.querySelector('[data-landing="visit"]') as HTMLElement).focus();

    let info: SharedCharacter;
    try {
      const res = await fetch(shareInfoPath(world, id));
      if (!res.ok) throw new Error(String(res.status));
      info = (await res.json()) as SharedCharacter;
    } catch {
      (el.querySelector("#landing-title") as HTMLElement).textContent = "This drawing isn’t shared anymore";
      (el.querySelector(".landing-sub") as HTMLElement).textContent = "But you can still make your own village and draw something new!";
      (el.querySelector(".landing-art") as HTMLElement).hidden = true;
      return;
    }
    (el.querySelector("#landing-title") as HTMLElement).textContent = `Meet ${info.name}!`;
    (el.querySelector(".landing-sub") as HTMLElement).textContent = info.artist
      ? `Drawn by ${info.artist} in ${info.village}!`
      : `Drawn by a kid in ${info.village}!`;
    if (info.greeting) {
      const g = el.querySelector(".landing-greeting") as HTMLElement;
      g.textContent = `“${info.greeting}”`;
      g.hidden = false;
    }
    const canvas = el.querySelector(".landing-stage canvas") as HTMLCanvasElement;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `${info.name}, a ${info.kind}, in 3D`);
    try {
      const [sc, drawing] = await Promise.all([loadSharecard(), loadImage(info.drawing ?? shareDrawingPath(world, id))]);
      if (finished || !el.isConnected) return;
      const paperImg = el.querySelector(".landing-paper img") as HTMLImageElement;
      paperImg.src = drawing.src;
      paperImg.alt = `The original drawing of ${info.name}`;
      const subject = sc.makeSubject(drawing, null);
      landingSubject = subject;
      const ctx = canvas.getContext("2d")!;
      const t0 = performance.now();
      const tick = () => {
        if (finished || !el.isConnected) {
          subject.dispose();
          if (landingSubject === subject) landingSubject = null;
          return;
        }
        const t = (performance.now() - t0) / 1000;
        const hopK = (t * 0.8) % 1;
        const hop = hopK < 0.35 ? Math.sin((hopK / 0.35) * Math.PI) : 0;
        const r = sc.renderSubject(subject, 480, { yaw: -0.4 + Math.sin(t * 0.9) * 0.6, hop });
        ctx.clearRect(0, 0, 480, 480);
        ctx.drawImage(r, 0, 0, 480, 480);
        this.landingLoop = requestAnimationFrame(tick);
      };
      tick();
    } catch (err) {
      console.warn("landing art failed", err);
    }
  }

  private visitWhenLoaded(id: string, tries = 40) {
    if (this.host.creations().some((c) => c.id === id)) return this.host.visit(id);
    if (tries > 0) setTimeout(() => this.visitWhenLoaded(id, tries - 1), 250);
  }
}
