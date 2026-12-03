import { analyze, makeCutout, toImageData, type Analysis, type Cutout } from "./cutout.ts";
import { shutter } from "./audio.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface Details {
  /** What the drawing is, in the artist's words. */
  hint: string;
  /** First name of whoever drew it. */
  artist: string;
}

const MAX_UNDO = 20;

/**
 * The "Add a drawing" sheet: live camera viewfinder with a framing guide,
 * a cutout review step (sensitivity slider + eraser), then hand-off to upload.
 */
export class Capture {
  private sheet = $("capture");
  private finder = $<HTMLCanvasElement>("finder");
  private video = document.createElement("video");
  private stream: MediaStream | null = null;
  private facing: "environment" | "user" = "environment";
  private raf = 0;
  private analysis: Analysis | null = null;
  private cutout: Cutout | null = null;
  private guide = { x: 0, y: 0, s: 0 };
  private cover = { scale: 1, ox: 0, oy: 0 };

  // Eraser state. `erased` lives in analysis-pixel space so rub-outs survive
  // slider changes and re-crops.
  private erased: Uint8Array | null = null;
  private undoStack: Uint8Array[] = [];
  private erasing = false;
  private brushRadius = 15; // on-screen pixels
  private stroke: { crop: Cutout["crop"]; last: { x: number; y: number; cx: number; cy: number } | null; id: number; dirty: boolean } | null = null;

  constructor(private onSubmit: (cutout: Cutout, details: Details) => Promise<void>) {
    this.video.playsInline = true;
    this.video.muted = true;
    $("capture-close").onclick = () => this.close();
    $("snap").onclick = () => this.snap();
    $("flip").onclick = () => {
      this.facing = this.facing === "environment" ? "user" : "environment";
      void this.startCamera();
    };
    $("retake").onclick = () => this.showStep("camera");
    $<HTMLInputElement>("upload").onchange = (e) => this.fromFile(e);
    $<HTMLInputElement>("upload2").onchange = (e) => this.fromFile(e);
    $<HTMLInputElement>("sensitivity").oninput = () => this.recut();
    $("bring").onclick = () => this.submit();
    this.setupEraser();
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.sheet.classList.contains("open")) this.close();
    });
  }

  get isOpen() {
    return this.sheet.classList.contains("open");
  }

  open() {
    this.sheet.classList.add("open");
    $<HTMLInputElement>("what").value = "";
    try {
      $<HTMLInputElement>("artist").value = localStorage.getItem("artist") ?? "";
    } catch {}
    this.showStep("camera");
  }

  close() {
    this.sheet.classList.remove("open");
    this.stopCamera();
  }

  private showStep(step: "camera" | "review" | "busy") {
    this.sheet.dataset.step = step;
    if (step === "camera") void this.startCamera();
    else this.stopCamera();
  }

  private async startCamera() {
    this.stopCamera();
    const msg = $("camera-msg");
    msg.textContent = "Waking up the camera…";
    msg.hidden = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      msg.textContent = "This browser can't use the camera here. Choose a photo instead!";
      return;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: this.facing }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
      if (!this.isOpen || this.sheet.dataset.step !== "camera") return this.stopCamera();
      this.video.srcObject = this.stream;
      await this.video.play();
      msg.hidden = true;
      this.loop();
    } catch (err) {
      console.warn(err);
      msg.textContent = "We couldn't open the camera. You can choose a photo of your drawing instead!";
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
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    const ctx = c.getContext("2d")!;
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    if (!vw || !vh) return;
    const scale = Math.max(w / vw, h / vh);
    const ox = (w - vw * scale) / 2, oy = (h - vh * scale) / 2;
    this.cover = { scale, ox, oy };
    ctx.drawImage(this.video, ox, oy, vw * scale, vh * scale);

    const s = Math.min(w, h) * 0.8;
    const gx = (w - s) / 2, gy = (h - s) / 2;
    this.guide = { x: gx, y: gy, s };
    ctx.save();
    ctx.fillStyle = "rgba(20, 24, 48, 0.45)";
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.roundRect(gx, gy, s, s, 24 * dpr);
    ctx.fill("evenodd");
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 3 * dpr;
    ctx.setLineDash([10 * dpr, 10 * dpr]);
    ctx.lineDashOffset = -performance.now() / 40;
    ctx.beginPath();
    ctx.roundRect(gx, gy, s, s, 24 * dpr);
    ctx.stroke();
    ctx.restore();
  };

  private snap() {
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    if (!vw) return;
    shutter();
    const { scale, ox, oy } = this.cover;
    const g = this.guide;
    const crop = {
      x: Math.max(0, (g.x - ox) / scale),
      y: Math.max(0, (g.y - oy) / scale),
      w: Math.min(vw, g.s / scale),
      h: Math.min(vh, g.s / scale),
    };
    const img = toImageData(this.video, vw, vh, crop);
    this.flash();
    this.review(img);
  }

  private flash() {
    const f = $("flash");
    f.classList.remove("go");
    void f.offsetWidth;
    f.classList.add("go");
  }

  private async fromFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
      const img = toImageData(bmp, bmp.width, bmp.height);
      this.review(img);
    } catch {
      alert("Hmm, that photo didn't open. Try another one?");
    }
  }

  private review(img: ImageData) {
    this.showStep("review");
    this.analysis = analyze(img);
    this.erased = new Uint8Array(this.analysis.w * this.analysis.h);
    this.undoStack = [];
    this.setErasing(false);
    this.updateUndo();
    const slider = $<HTMLInputElement>("sensitivity");
    // Slider runs "less ↔ more" of the page, so invert the threshold.
    slider.value = String(1 - this.analysis.autoThreshold);
    this.recut();
  }

  private recutQueued = false;
  private recut() {
    if (this.recutQueued) return;
    this.recutQueued = true;
    requestAnimationFrame(() => {
      this.recutQueued = false;
      if (!this.analysis) return;
      const t = 1 - Number($<HTMLInputElement>("sensitivity").value);
      this.cutout = makeCutout(this.analysis, t, this.erased ?? undefined);
      const view = $<HTMLCanvasElement>("cutout-view");
      const ctx = view.getContext("2d")!;
      const status = $("review-msg");
      const bring = $<HTMLButtonElement>("bring");
      if (!this.cutout) {
        view.width = view.height = 10;
        ctx.clearRect(0, 0, 10, 10);
        status.textContent = this.undoStack.length
          ? "Oops, that rubbed out everything! Tap Undo to bring it back."
          : "I can't spot a drawing yet. Slide toward “more”, or try a photo with bolder lines.";
        bring.disabled = true;
        return;
      }
      const src = this.cutout.canvas;
      view.width = src.width;
      view.height = src.height;
      ctx.clearRect(0, 0, src.width, src.height);
      ctx.drawImage(src, 0, 0);
      bring.disabled = false;
      status.textContent =
        this.cutout.coverage > 0.85
          ? "That looks like the whole page. Slide toward “less”, or move closer with paper all around the edges."
          : this.erasing
            ? "Rub over anything that isn’t part of your drawing."
            : "Looking good! Use the slider or the eraser if bits are missing or extra.";
    });
  }

  private async submit() {
    if (!this.cutout) return;
    const hint = $<HTMLInputElement>("what").value.trim();
    const artist = $<HTMLInputElement>("artist").value.trim();
    try {
      localStorage.setItem("artist", artist);
    } catch {}
    this.showStep("busy");
    try {
      await this.onSubmit(this.cutout, { hint, artist });
      this.close();
    } catch (err) {
      console.error(err);
      alert(`Oh no, the magic fizzled: ${(err as Error).message}. Try again?`);
      this.sheet.dataset.step = "review";
    }
  }

  // ---------------------------------------------------------------------------
  // Eraser

  private setupEraser() {
    const view = $<HTMLCanvasElement>("cutout-view");
    const wrap = $("cutout-wrap");
    const brush = $("brush");
    $("erase-toggle").onclick = () => this.setErasing(!this.erasing);
    $("undo").onclick = () => this.undo();
    document.querySelectorAll<HTMLButtonElement>("#brush-sizes .size").forEach((b) => {
      b.onclick = () => {
        this.brushRadius = Number(b.dataset.size);
        document.querySelectorAll("#brush-sizes .size").forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
      };
    });
    window.addEventListener("keydown", (e) => {
      if (this.sheet.dataset.step !== "review" || !this.isOpen) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        this.undo();
      }
    });

    const moveBrush = (e: PointerEvent) => {
      const r = wrap.getBoundingClientRect();
      const d = this.brushRadius * 2;
      brush.style.width = brush.style.height = `${d}px`;
      brush.style.transform = `translate(${e.clientX - r.left - this.brushRadius}px, ${e.clientY - r.top - this.brushRadius}px)`;
    };
    view.addEventListener("pointerenter", (e) => {
      if (e.pointerType !== "touch") brush.classList.add("on");
      moveBrush(e);
    });
    view.addEventListener("pointerleave", () => brush.classList.remove("on"));
    view.addEventListener("pointerdown", (e) => {
      if (!this.erasing || !this.cutout || !this.erased) return;
      e.preventDefault();
      view.setPointerCapture(e.pointerId);
      this.undoStack.push(this.erased.slice());
      if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
      this.stroke = { crop: this.cutout.crop, last: null, id: e.pointerId, dirty: false };
      this.rub(e);
      moveBrush(e);
    });
    view.addEventListener("pointermove", (e) => {
      moveBrush(e);
      if (this.stroke?.id === e.pointerId) this.rub(e);
    });
    const end = (e: PointerEvent) => {
      if (this.stroke?.id !== e.pointerId) return;
      const dirty = this.stroke.dirty;
      this.stroke = null;
      if (dirty) this.recut();
      else this.undoStack.pop();
      this.updateUndo();
    };
    view.addEventListener("pointerup", end);
    view.addEventListener("pointercancel", end);
  }

  private setErasing(on: boolean) {
    this.erasing = on;
    $("erase-toggle").setAttribute("aria-pressed", String(on));
    if (on) this.sheet.dataset.erasing = "";
    else delete this.sheet.dataset.erasing;
    if (this.analysis) this.recut();
  }

  private updateUndo() {
    $<HTMLButtonElement>("undo").disabled = this.undoStack.length === 0;
  }

  private undo() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.erased = prev;
    this.updateUndo();
    this.recut();
  }

  /** Rubs out along the pointer's path: instantly on screen, and in the erase mask for the next re-cut. */
  private rub(e: PointerEvent) {
    const stroke = this.stroke;
    const a = this.analysis;
    if (!stroke || !a || !this.erased) return;
    const view = $<HTMLCanvasElement>("cutout-view");
    const rect = view.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const fx = (e.clientX - rect.left) / rect.width;
    const fy = (e.clientY - rect.top) / rect.height;
    const { crop } = stroke;
    const p = { x: crop.x + fx * crop.w, y: crop.y + fy * crop.h, cx: fx * view.width, cy: fy * view.height };
    const from = stroke.last ?? p;

    // Instant feedback on the preview canvas.
    const ctx = view.getContext("2d")!;
    const canvasR = (this.brushRadius / rect.width) * view.width;
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.lineCap = "round";
    ctx.lineWidth = canvasR * 2;
    ctx.beginPath();
    ctx.moveTo(from.cx, from.cy);
    ctx.lineTo(p.cx + 0.01, p.cy);
    ctx.stroke();
    ctx.restore();

    // Stamp a capsule into the erase mask (analysis pixels).
    const r = (this.brushRadius / rect.width) * crop.w;
    const x0 = Math.max(0, Math.floor(Math.min(from.x, p.x) - r));
    const x1 = Math.min(a.w - 1, Math.ceil(Math.max(from.x, p.x) + r));
    const y0 = Math.max(0, Math.floor(Math.min(from.y, p.y) - r));
    const y1 = Math.min(a.h - 1, Math.ceil(Math.max(from.y, p.y) + r));
    const dx = p.x - from.x, dy = p.y - from.y;
    const len2 = dx * dx + dy * dy;
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const t = len2 ? Math.max(0, Math.min(1, ((x - from.x) * dx + (y - from.y) * dy) / len2)) : 0;
        const ex = x - (from.x + t * dx), ey = y - (from.y + t * dy);
        if (ex * ex + ey * ey <= r * r) this.erased[y * a.w + x] = 1;
      }
    stroke.last = p;
    stroke.dirty = true;
  }
}
