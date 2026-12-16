import { setupSketchpad } from "./sketchpad.ts";
import { oops, shutter, tap } from "./audio.ts";
import { cutoutFromSketch } from "./lift.ts";
import { makeFriend, setupFriendStudio } from "./sketch-friend.ts";
import { photoFromFile, rescueOriginal, type Job, type MagicQueue } from "./magic.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i;
const isImageFile = (f: File) => f.type.startsWith("image/") || IMAGE_EXT_RE.test(f.name);
const MAX_AT_ONCE = 60;

const article = (kind: string) => (/^[aeiou]/i.test(kind) ? "an" : "a");

/** What the magic is up to while a drawing is being lifted off the paper. */
function liftLines(job: Job): string[] {
  const name = job.star?.name || "your drawing";
  return [
    `Peeling ${name} off the paper…`,
    "Shaking off the tape and crumbs…",
    "Puffing up the squishy bits…",
    `Showing ${name} how to wave…`,
    "Practising a big hello…",
    `${name} is almost ready…`,
  ];
}

/**
 * The "Add a drawing" sheet. Two steps only: show it (camera, photo picker or
 * drag and drop) and watch the magic. It closes itself when the drawing wakes up.
 */
export class Capture {
  private sheet = $("capture");
  private finder = $<HTMLCanvasElement>("finder");
  private video = document.createElement("video");
  private stream: MediaStream | null = null;
  private facing: "environment" | "user" = "environment";
  private raf = 0;
  private view = { x: 0, y: 0, w: 0, h: 0 };
  private dragDepth = 0;
  private current: Job | null = null;
  private lineTimer = 0;
  private lineIndex = 0;
  private shownState = "";
  private added = 0;

  constructor(private queue: MagicQueue, private onToast: (html: string, ms?: number) => void) {
    this.video.playsInline = true;
    this.video.muted = true;
    // [mobile] Ensure inline playback on iOS Safari and pause/resume camera across backgrounding.
    this.video.autoplay = true;
    this.video.setAttribute("playsinline", "");
    this.video.setAttribute("webkit-playsinline", "");
    document.addEventListener("visibilitychange", () => {
      if (!this.isOpen || this.sheet.dataset.step !== "camera") return;
      if (document.hidden) this.stopCamera();
      else void this.startCamera();
    });
    // [/mobile]

    const click = (id: string, fn: () => void) => {
      $(id).onclick = () => {
        tap();
        fn();
      };
    };
    const customize = setupFriendStudio();
    setupSketchpad((paper, edit, reset) => {
      const cutout = cutoutFromSketch(paper);
      if (!cutout) {
        $("sketch-hint").textContent = "Draw a few lines first!";
        $("sketch-hint").hidden = false;
        return;
      }
      const friend = makeFriend(cutout, paper, $<HTMLInputElement>("artist").value.trim());
      const send = () => {
        this.queue.tidy();
        this.added = this.queue.busy ? this.added + 1 : 1;
        this.openMagic(this.queue.add(paper, friend.artist, friend));
        reset();
      };
      if (edit) customize(friend, send);
      else send();
    });
    click("magic-original", () => {
      const job = this.current;
      if (!job) return;
      const friend = rescueOriginal(job);
      if (friend) customize(friend, (ready) => this.queue.retry(job, ready));
      else {
        $("magic-original").hidden = true;
        $("magic-line").textContent = "Try a closer photo with the drawing on white paper.";
      }
    });
    click("use-sketch", () => {
      this.stopCamera();
      this.sheet.dataset.step = "sketch";
    });
    click("use-camera", () => this.open(true));
    click("use-photo", () => $("upload").click());
    click("capture-close", () => this.close());
    click("flip", () => {
      this.facing = this.facing === "environment" ? "user" : "environment";
      void this.startCamera();
    });
    click("magic-play", () => this.close());
    click("magic-again", () => {
      const wasSketch = Boolean(this.current?.prepared);
      if (this.current) this.queue.remove(this.current);
      this.open(!wasSketch);
    });
    click("magic-retry", () => this.current && this.queue.retry(this.current));
    click("batch-pill", () => this.openMagic());
    $("snap").onclick = () => this.snap();

    const upload = $<HTMLInputElement>("upload");
    upload.onchange = () => {
      const files = upload.files ? Array.from(upload.files) : [];
      upload.value = "";
      if (files.length) void this.ingestFiles(files);
    };
    const artist = $<HTMLInputElement>("artist");
    try {
      artist.value = localStorage.getItem("artist") ?? "";
    } catch {}
    artist.oninput = () => {
      try {
        localStorage.setItem("artist", artist.value.trim());
      } catch {}
    };
    this.setupDragAndDrop();
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.isOpen && !$<HTMLDialogElement>("friend-studio").open) this.close();
    });
  }

  get isOpen() {
    return this.sheet.classList.contains("open");
  }

  open(camera = false): void {
    this.sheet.classList.add("open");
    if (!camera && this.queue.busy) return this.openMagic();
    this.sheet.dataset.step = camera ? "camera" : "sketch";
    if (camera) void this.startCamera();
    this.updatePill();
  }

  close() {
    this.sheet.classList.remove("open");
    this.stopCamera();
    clearInterval(this.lineTimer);
    this.shownState = "";
    this.updatePill();
  }

  /** A drawing just stepped into the village: get out of the way so everyone can see. */
  reveal() {
    if (this.isOpen && this.sheet.dataset.step === "magic" && !$<HTMLDialogElement>("friend-studio").open) this.close();
  }

  private openMagic(job?: Job): void {
    this.stopCamera();
    this.sheet.classList.add("open");
    this.sheet.dataset.step = "magic";
    const jobs = this.queue.jobs;
    const next = job ?? jobs.find((j) => j.state === "lifting" || j.state === "looking") ??
      jobs.find((j) => j.state === "failed" || j.state === "nothing") ?? jobs.at(-1);
    if (!next) return this.open(true);
    this.show(next);
    this.updatePill();
  }

  // ---------------------------------------------------------------------------
  // Show it

  private async startCamera() {
    this.stopCamera();
    const msg = $("camera-msg");
    msg.textContent = "Waking up the camera…";
    msg.hidden = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      msg.textContent = "📷 No camera here, so tap Pick photo instead!";
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: this.facing }, width: { ideal: 1920 }, height: { ideal: 1440 } },
        audio: false,
      });
      if (!this.isOpen || this.sheet.dataset.step !== "camera") return stream.getTracks().forEach((t) => t.stop());
      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play();
      msg.hidden = true;
      this.loop();
    } catch {
      msg.textContent = "📷 The camera is resting, so tap Pick photo instead!";
    }
  }

  private stopCamera() {
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }

  private loop = () => {
    this.raf = requestAnimationFrame(this.loop);
    const c = this.finder;
    const rect = c.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(rect.width * dpr), h = Math.round(rect.height * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    if (!vw || !vh || !w || !h) return;
    const s = Math.min(vw / w, vh / h);
    this.view = { x: (vw - w * s) / 2, y: (vh - h * s) / 2, w: w * s, h: h * s };
    c.getContext("2d")!.drawImage(this.video, this.view.x, this.view.y, this.view.w, this.view.h, 0, 0, w, h);
  };

  private snap() {
    const v = this.view;
    if (!this.stream || !v.w) return;
    shutter();
    const f = $("flash");
    f.classList.remove("go");
    void f.offsetWidth;
    f.classList.add("go");
    const c = document.createElement("canvas");
    c.width = Math.round(v.w);
    c.height = Math.round(v.h);
    c.getContext("2d")!.drawImage(this.video, v.x, v.y, v.w, v.h, 0, 0, c.width, c.height);
    this.start([c]);
  }

  async ingestFiles(raw: File[]) {
    const pictures = raw.filter(isImageFile);
    const files = pictures.slice(0, MAX_AT_ONCE);
    if (pictures.length > files.length) this.onToast(`That’s a big pile! Starting with the first ${MAX_AT_ONCE}.`, 5000);
    if (files.length === 0) {
      this.onToast("That isn’t a picture. Try a photo of your drawing!");
      return;
    }
    // Dropping a photo on the page is as good as tapping through the welcome screen.
    document.getElementById("welcome")?.classList.add("gone");
    const photos: HTMLCanvasElement[] = [];
    for (const file of files) {
      try {
        photos.push(await photoFromFile(file));
      } catch (err) {
        console.warn("Unreadable photo", file.name, err);
      }
    }
    if (photos.length < files.length) {
      oops();
      this.onToast(photos.length ? "One of those photos wouldn’t open, so I skipped it." : "That photo wouldn’t open. Try another one!");
    }
    if (photos.length) this.start(photos);
  }

  private start(photos: HTMLCanvasElement[]) {
    if (!this.queue.busy) this.added = 0;
    this.queue.tidy();
    this.added += photos.length;
    const artist = $<HTMLInputElement>("artist").value.trim();
    const jobs = photos.map((p) => this.queue.add(p, artist));
    this.openMagic(jobs[0]);
  }

  private setupDragAndDrop() {
    const overlay = $("drop-overlay");
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
    window.addEventListener("dragenter", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.dragDepth++;
      overlay.classList.add("show");
    });
    window.addEventListener("dragover", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    });
    window.addEventListener("dragleave", (e) => {
      if (!hasFiles(e)) return;
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (this.dragDepth === 0) overlay.classList.remove("show");
    });
    window.addEventListener("drop", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.dragDepth = 0;
      overlay.classList.remove("show");
      const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : [];
      if (files.length) void this.ingestFiles(files);
    });
  }

  // ---------------------------------------------------------------------------
  // Watch the magic

  /** Called whenever any photo moves along. */
  refresh() {
    this.updatePill();
    if (!this.isOpen || this.sheet.dataset.step !== "magic") return;
    const job = this.current;
    if (!job) return;
    // Finished with this one: follow the next that is still working (or needs help).
    if (job.state === "done") {
      const next = this.queue.jobs.find((j) => j.state !== "done");
      if (next) return this.show(next);
    }
    this.show(job);
  }

  private show(job: Job) {
    const strip = $("magic-strip");
    strip.hidden = this.queue.jobs.length < 2;
    if (!strip.hidden) {
      strip.replaceChildren(
        ...this.queue.jobs.map((j) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = `magic-thumb is-${j.state}${j.blocked ? " is-blocked" : ""}`;
          b.setAttribute("aria-label", j.star?.name ?? "Drawing");
          b.setAttribute("aria-pressed", String(j === job));
          const c = document.createElement("canvas");
          c.width = c.height = 96;
          const s = Math.min(j.photo.width, j.photo.height);
          c.getContext("2d")!.drawImage(j.photo, (j.photo.width - s) / 2, (j.photo.height - s) / 2, s, s, 0, 0, 96, 96);
          b.append(c);
          b.onclick = () => this.show(j);
          return b;
        }),
      );
    }

    const key = `${job.id}:${job.state}`;
    if (key === this.shownState) return;
    if (this.current !== job || !this.shownState) {
      const c = $<HTMLCanvasElement>("magic-photo");
      const s = Math.min(1, 900 / Math.max(job.photo.width, job.photo.height));
      c.width = Math.round(job.photo.width * s);
      c.height = Math.round(job.photo.height * s);
      c.getContext("2d")!.drawImage(job.photo, 0, 0, c.width, c.height);
      $("magic-paper").style.setProperty("--ratio", String(c.width / c.height));
    }
    this.shownState = key;
    this.current = job;

    const spot = $("magic-spot");
    const box = job.star?.box;
    const blocked = job.state === "failed" && !!job.blocked;
    spot.hidden = !box || job.state === "nothing" || blocked;
    if (box) {
      spot.style.left = `${box[0] / 10 - 2}%`;
      spot.style.top = `${box[1] / 10 - 2}%`;
      spot.style.width = `${(box[2] - box[0]) / 10 + 4}%`;
      spot.style.height = `${(box[3] - box[1]) / 10 + 4}%`;
    }
    const working = job.state === "waiting" || job.state === "looking" || job.state === "lifting";
    $("magic-stage").classList.toggle("is-working", working);
    $("magic-stage").classList.toggle("is-blocked", blocked);
    const againBtn = $("magic-again");
    againBtn.hidden = job.state !== "nothing" && !blocked;
    againBtn.textContent = job.prepared ? "✏️ Try another drawing" : "📷 Try another photo";
    $("magic-retry").hidden = job.state !== "failed" || !!job.resting || blocked;
    $("magic-original").hidden = (job.state !== "nothing" && !job.resting) || blocked;
    $("magic-play").textContent = working || this.queue.busy ? "Keep playing while I work" : "Back to the village";

    const title = $("magic-title"), line = $("magic-line");
    clearInterval(this.lineTimer);
    switch (job.state) {
      case "waiting":
      case "looking":
        title.textContent = "Ooh, let me see…";
        line.textContent = "Looking at every line and color.";
        break;
      case "lifting": {
        const s = job.star;
        if (job.prepared) {
          title.textContent = `Meet ${job.prepared.identity.name}!`;
          line.textContent = "Making room in the village…";
          break;
        }
        title.textContent = s ? `I see ${article(s.kind)} ${s.kind}!` : "I see it!";
        const lines = liftLines(job);
        this.lineIndex = 0;
        line.textContent = lines[0]!;
        this.lineTimer = window.setInterval(() => {
          this.lineIndex = Math.min(lines.length - 1, this.lineIndex + 1);
          line.textContent = lines[this.lineIndex]!;
        }, 3400);
        break;
      }
      case "done":
        title.textContent = `${job.prepared?.identity.name || job.star?.name || "Your drawing"} is in the village!`;
        line.textContent = "Go and say hello.";
        break;
      case "nothing":
        oops();
        title.textContent = "I couldn’t find a drawing";
        line.textContent = "Try cutting out the original, or take a closer photo.";
        break;
      case "failed":
        oops();
        if (blocked) {
          title.textContent = "Let’s try a different one!";
          line.textContent =
            job.blockedMessage || "Let’s keep our village friendly for kids! Please try a different drawing.";
        } else {
          title.textContent = job.resting ? "The magic is resting" : "The magic fizzled";
          line.textContent = job.resting
            ? "You can still use your original drawing. Preview the cutout first."
            : "Your drawing is safe. Check the internet and try again.";
        }
        break;
    }
  }

  private updatePill() {
    const jobs = this.queue.jobs;
    const left = jobs.filter((j) => j.state === "waiting" || j.state === "looking" || j.state === "lifting").length;
    const stuck = jobs.filter((j) => j.state === "failed" || j.state === "nothing").length;
    const pill = $("batch-pill");
    pill.hidden = this.isOpen || (left === 0 && stuck === 0);
    pill.classList.toggle("has-error", left === 0 && stuck > 0);
    $("batch-pill-text").textContent =
      left > 0 ? (left === 1 ? "Waking up your drawing…" : `Waking up ${left} drawings…`) : stuck === 1 ? "One photo needs another look" : `${stuck} photos need another look`;
    $("batch-pill-fill").style.width = `${this.added ? Math.round(((this.added - left) / this.added) * 100) : 0}%`;
  }
}
