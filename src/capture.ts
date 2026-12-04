import { loadImageForAnalysis, makeCutout, toImageData, type Analysis, type Cutout } from "./cutout.ts";
import { BatchManager, MAX_BATCH_SIZE, type BatchItem, type BatchUploader } from "./batch.ts";
import { oops, shutter, tap } from "./audio.ts";
import { friendlyError } from "./kids.ts";
import type { Creation } from "./shared.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export interface Details {
  /** What the drawing is, in the artist's words. */
  hint: string;
  /** First name of whoever drew it. */
  artist: string;
  /** Add googly eyes if the drawing has none of its own (false = never add them). */
  googlyEyes: boolean;
  /** Let the AI tidy up and complete the drawing before it comes to life. */
  polish: boolean;
}

const POLISH_PREF_KEY = "magic-polish";
function loadPolishPref(): boolean {
  try {
    return localStorage.getItem(POLISH_PREF_KEY) !== "off";
  } catch {
    return true;
  }
}
function savePolishPref(on: boolean) {
  try {
    localStorage.setItem(POLISH_PREF_KEY, on ? "on" : "off");
  } catch {}
}
function syncPolishToggles(on: boolean) {
  for (const id of ["polish-toggle", "batch-polish-toggle"]) {
    const btn = document.getElementById(id);
    if (!btn) continue;
    btn.setAttribute("aria-pressed", String(on));
    btn.innerHTML = `🪄 Magic polish: <b>${on ? "On" : "Off"}</b>`;
  }
}

const EYES_PREF_KEY = "googly-eyes";
function loadEyesPref(): boolean {
  try {
    return localStorage.getItem(EYES_PREF_KEY) !== "off";
  } catch {
    return true;
  }
}
function saveEyesPref(on: boolean) {
  try {
    localStorage.setItem(EYES_PREF_KEY, on ? "on" : "off");
  } catch {}
}
function syncEyesToggle(id: string, on: boolean) {
  const btn = $(id);
  btn.setAttribute("aria-pressed", String(on));
  btn.innerHTML = `👀 Googly eyes: <b>${on ? "On" : "Off"}</b>`;
}

export interface CaptureCallbacks {
  onSubmit: (
    cutout: Cutout,
    details: Details,
    options?: { spot?: { x: number; z: number }; quiet?: boolean },
  ) => Promise<Creation>;
  allocateSpots?: (count: number) => Array<{ x: number; z: number }>;
  getWorldCount?: () => number;
  onToast?: (html: string, ms?: number) => void;
  /** Redraws a cutout with the AI "magic polish"; null if it didn't work out. */
  polish?: (cutout: Cutout, hint: string) => Promise<Cutout | null>;
}

const MAX_UNDO = 20;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i;
const isImageFile = (f: File) => f.type.startsWith("image/") || IMAGE_EXT_RE.test(f.name);
const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/**
 * The "Add a drawing" sheet: live camera viewfinder (single or multi-snap),
 * multi-file upload & drag-and-drop, automatic multi-drawing page splitting,
 * batch review grid with concurrency-limited background uploads, and the
 * single-drawing cutout/eraser editor.
 */
export class Capture {
  private sheet = $("capture");
  private finder = $<HTMLCanvasElement>("finder");
  private video = document.createElement("video");
  private stream: MediaStream | null = null;
  private facing: "environment" | "user" = "environment";
  private raf = 0;

  // Single-drawing / fine-tune editor state
  private analysis: Analysis | null = null;
  private excluded: Uint8Array | undefined = undefined;
  private cutout: Cutout | null = null;
  private editingItemId: string | null = null;
  private standaloneItemId: string | null = null;
  /** Googly-eyes choice shown in the review/fine-tune editor. */
  private reviewEyes = loadEyesPref();
  /** Batch-wide googly-eyes choice; items without their own choice follow it. */
  private batchEyes = loadEyesPref();
  /** One shared "magic polish" choice for single drawings and batches. */
  private polish = loadPolishPref();
  /** Single-drawing flow: the choice being made on the compare step. */
  private pending: { hint: string; artist: string; googlyEyes: boolean; polished: Cutout | null; run: number } | null = null;
  private guide = { x: 0, y: 0, s: 0 };
  private cover = { scale: 1, ox: 0, oy: 0 };

  // Eraser state. `erased` lives in analysis-pixel space so rub-outs survive
  // slider changes and re-crops.
  private erased: Uint8Array | null = null;
  private undoStack: Uint8Array[] = [];
  private erasing = false;
  private brushRadius = 15; // on-screen pixels
  private stroke: { crop: Cutout["crop"]; last: { x: number; y: number; cx: number; cy: number } | null; id: number; dirty: boolean } | null = null;

  // Batch & multi-snap state
  private batch: BatchManager;
  private multiSnap = false;
  private snapCounter = 0;
  private thumbCache = new WeakMap<Cutout, string>();
  private renderedItemIds: string[] = [];
  private currentSpots: Array<{ x: number; z: number }> = [];
  private closeAfterCompleteTimer = 0;
  private ingesting = false;
  private dragDepth = 0;

  private callbacks: CaptureCallbacks;

  constructor(callbacks: CaptureCallbacks | ((cutout: Cutout, details: Details) => Promise<void>)) {
    this.callbacks =
      typeof callbacks === "function"
        ? {
            onSubmit: async (cutout, details) => {
              await callbacks(cutout, details);
              return {} as Creation;
            },
          }
        : callbacks;

    this.batch = new BatchManager(
      () => this.onBatchChange(),
      (summary) => this.onBatchComplete(summary),
    );
    try {
      this.batch.sharedArtist = localStorage.getItem("artist") ?? "";
    } catch {}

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

    syncEyesToggle("eyes-toggle", this.reviewEyes);
    syncEyesToggle("batch-eyes-toggle", this.batchEyes);
    $("eyes-toggle").onclick = () => {
      tap();
      this.reviewEyes = !this.reviewEyes;
      syncEyesToggle("eyes-toggle", this.reviewEyes);
    };
    $("batch-eyes-toggle").onclick = () => {
      tap();
      this.batchEyes = !this.batchEyes;
      saveEyesPref(this.batchEyes);
      syncEyesToggle("batch-eyes-toggle", this.batchEyes);
    };

    syncPolishToggles(this.polish);
    for (const id of ["polish-toggle", "batch-polish-toggle"]) {
      const btn = document.getElementById(id);
      if (!btn) continue;
      btn.onclick = () => {
        tap();
        this.polish = !this.polish;
        savePolishPref(this.polish);
        syncPolishToggles(this.polish);
      };
    }

    $("capture-close").onclick = () => {
      tap();
      this.close();
    };
    $("snap").onclick = () => this.snap();
    $("flip").onclick = () => {
      tap();
      this.facing = this.facing === "environment" ? "user" : "environment";
      void this.startCamera();
    };
    $("multi-snap-toggle").onclick = () => {
      tap();
      this.setMultiSnap(!this.multiSnap);
    };
    $("camera-review").onclick = () => {
      tap();
      this.openReviewOrBatch();
    };

    $("retake").onclick = () => {
      tap();
      this.clearError();
      this.batch.clear();
      this.standaloneItemId = null;
      this.showStep("camera");
    };
    $<HTMLInputElement>("upload").onchange = (e) => void this.fromFiles(e, "append");
    $<HTMLInputElement>("upload2").onchange = (e) => void this.fromFiles(e, "replace-if-single");
    $<HTMLInputElement>("upload-batch").onchange = (e) => void this.fromFiles(e, "append");
    $<HTMLInputElement>("sensitivity").oninput = () => this.recut();
    $("bring").onclick = () => {
      tap();
      void this.submitSingle();
    };

    $("polish-keep").onclick = () => {
      tap();
      if (this.cutout) void this.uploadSingle(this.cutout);
    };
    $("polish-use").onclick = () => {
      tap();
      const chosen = this.pending?.polished;
      if (chosen) void this.uploadSingle(chosen);
    };
    $("polish-redo").onclick = () => {
      tap();
      void this.runPolish();
    };

    $("edit-cancel").onclick = () => this.closeItemEditor(false);
    $("edit-save").onclick = () => this.closeItemEditor(true);
    $("review-split-btn").onclick = () => this.toggleStandaloneSplit();

    $("batch-camera").onclick = () => {
      this.setMultiSnap(true);
      this.showStep("camera");
      this.renderCameraTray();
    };
    $("batch-clear").onclick = () => {
      if (this.batch.isUploading) return;
      this.batch.clear();
      this.setMultiSnap(false);
      this.showStep("camera");
    };
    $("batch-walk").onclick = () => this.close();
    $("bring-all").onclick = () => this.startBatchUpload();
    $<HTMLInputElement>("batch-artist").oninput = (e) => {
      this.batch.sharedArtist = (e.target as HTMLInputElement).value;
      try {
        localStorage.setItem("artist", this.batch.sharedArtist.trim());
      } catch {}
    };
    $("batch-pill").onclick = () => this.openBatchView();

    this.setupEraser();
    this.setupDragAndDrop();

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.sheet.classList.contains("open")) {
        if (this.editingItemId) this.closeItemEditor(false);
        else this.close();
      }
    });
  }

  get isOpen() {
    return this.sheet.classList.contains("open");
  }

  open() {
    clearTimeout(this.closeAfterCompleteTimer);
    this.sheet.classList.add("open");
    const savedArtist = this.loadSavedArtist();
    $<HTMLInputElement>("artist").value = savedArtist;
    $<HTMLInputElement>("batch-artist").value = this.batch.sharedArtist || savedArtist;
    this.batch.sharedArtist = $<HTMLInputElement>("batch-artist").value;

    const stats = this.batch.stats();
    if (stats.active || stats.failed > 0 || (stats.total > 1 && stats.pending > 0)) {
      this.showStep("batch");
      this.renderBatch();
      this.updateProgressPill();
      return;
    }

    // Fresh start when nothing is active in the background.
    this.batch.clear();
    this.standaloneItemId = null;
    this.editingItemId = null;
    this.setMultiSnap(false);
    $<HTMLInputElement>("what").value = "";
    this.showStep("camera");
    this.updateProgressPill();
  }

  openBatchView() {
    clearTimeout(this.closeAfterCompleteTimer);
    this.sheet.classList.add("open");
    this.editingItemId = null;
    this.showStep("batch");
    this.renderBatch();
    this.updateProgressPill();
  }

  close() {
    clearTimeout(this.closeAfterCompleteTimer);
    this.sheet.classList.remove("open");
    this.stopCamera();
    this.editingItemId = null;
    this.updateProgressPill();
  }

  private loadSavedArtist(): string {
    try {
      return localStorage.getItem("artist") ?? "";
    } catch {
      return "";
    }
  }

  private saveArtist(artist: string) {
    this.batch.sharedArtist = artist;
    try {
      localStorage.setItem("artist", artist);
    } catch {}
  }

  private setMultiSnap(on: boolean) {
    this.multiSnap = on;
    const btn = $("multi-snap-toggle");
    btn.setAttribute("aria-pressed", String(on));
    btn.textContent = on ? "📸 Grown-ups: Keep snapping ON" : "📸 Grown-ups: Keep snapping";
    this.renderCameraTray();
  }

  private showError(message: string, onRetry?: () => void) {
    const box = $("capture-error");
    const txt = $("capture-error-text");
    const btn = $<HTMLButtonElement>("capture-error-retry");
    txt.textContent = message;
    if (onRetry) {
      btn.hidden = false;
      btn.onclick = () => {
        tap();
        this.clearError();
        onRetry();
      };
    } else {
      btn.hidden = true;
      btn.onclick = null;
    }
    box.hidden = false;
    oops();
  }

  private clearError() {
    const box = document.getElementById("capture-error");
    if (box) box.hidden = true;
  }

  private showStep(step: "camera" | "review" | "batch" | "busy" | "polish") {
    this.sheet.dataset.step = step;
    if (step === "camera") {
      this.clearError();
      void this.startCamera();
      this.renderCameraTray();
    } else {
      this.stopCamera();
    }
    if (step === "batch") this.renderBatch();
  }

  private showBusy(title: string, tip: string) {
    $("busy-title").textContent = title;
    $("busy-tip").textContent = tip;
    this.showStep("busy");
  }

  // ---------------------------------------------------------------------------
  // Camera viewfinder

  private async startCamera() {
    this.stopCamera();
    const msg = $("camera-msg");
    msg.textContent = "Waking up the camera…";
    msg.hidden = false;
    if (!navigator.mediaDevices?.getUserMedia) {
      msg.textContent = "📷 No camera here — tap Pick photo below!";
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
    } catch {
      msg.textContent = "📷 Camera is resting — tap Pick photo below!";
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
    this.snapCounter++;
    const stayInCamera = this.multiSnap || this.batch.items.length > 0;
    if (!stayInCamera) this.batch.clear();
    this.batch.addImageData(img, `Photo ${this.snapCounter}`);
    if (stayInCamera) {
      this.renderCameraTray();
    } else {
      this.openReviewOrBatch();
    }
  }

  private renderCameraTray() {
    const tray = $("camera-tray");
    const thumbs = $("camera-tray-thumbs");
    const countEl = $("camera-tray-count");
    const items = this.batch.items;
    tray.hidden = items.length === 0;
    if (items.length === 0) return;

    countEl.textContent = String(items.length);
    thumbs.replaceChildren(
      ...items.slice(-8).map((item) => {
        const div = document.createElement("div");
        div.className = "camera-tray-item";
        if (item.cutout) {
          const img = document.createElement("img");
          img.alt = "";
          img.src = this.getThumbUrl(item.cutout);
          div.appendChild(img);
        } else {
          div.textContent = "?";
        }
        return div;
      }),
    );
    thumbs.scrollLeft = thumbs.scrollWidth;
  }

  private flash() {
    const f = $("flash");
    f.classList.remove("go");
    void f.offsetWidth;
    f.classList.add("go");
  }

  // ---------------------------------------------------------------------------
  // Multi-file & drag-and-drop ingestion

  private async fromFiles(e: Event, mode: "append" | "replace-if-single") {
    const input = e.target as HTMLInputElement;
    const files = input.files ? Array.from(input.files) : [];
    input.value = "";
    if (!files.length) return;
    await this.ingestFiles(files, mode);
  }

  async ingestFiles(rawFiles: File[], mode: "append" | "replace-if-single" = "append") {
    if (this.ingesting) return;
    const files = rawFiles.filter(isImageFile);
    if (!files.length) {
      this.callbacks.onToast?.("Drop or choose image files (PNG, JPG, WebP) to add drawings!");
      return;
    }
    if (this.batch.isUploading) {
      this.callbacks.onToast?.("Wait for the current upload to finish before adding more drawings.");
      this.openBatchView();
      return;
    }

    // Dismiss welcome screen if the user dropped files directly onto the page.
    const welcome = document.getElementById("welcome");
    if (welcome && !welcome.classList.contains("gone")) welcome.classList.add("gone");

    if (!this.isOpen) {
      this.sheet.classList.add("open");
      const saved = this.loadSavedArtist();
      $<HTMLInputElement>("artist").value = saved;
      $<HTMLInputElement>("batch-artist").value = this.batch.sharedArtist || saved;
      this.batch.sharedArtist = $<HTMLInputElement>("batch-artist").value;
    }

    // If the previous batch finished cleanly with no failures, clear it first.
    const prevStats = this.batch.stats();
    if (prevStats.total > 0 && prevStats.done === prevStats.total) {
      this.batch.clear();
    }

    if (mode === "replace-if-single" && files.length === 1 && this.batch.items.length <= 1) {
      this.batch.clear();
    }

    const total = files.length;
    if (total > 1) {
      this.showBusy(`Reading ${total} photos…`, "Downscaling and finding every drawing on each page.");
    }

    this.ingesting = true;
    let decodedAny = false;
    let failedReads = 0;

    try {
      for (let i = 0; i < total; i++) {
        const file = files[i]!;
        if (this.batch.items.length >= MAX_BATCH_SIZE) {
          this.batch.notice = `You can bring up to ${MAX_BATCH_SIZE} drawings at once — kept the first ${MAX_BATCH_SIZE}!`;
          break;
        }
        if (total > 1) {
          $("busy-title").textContent = `Reading photo ${i + 1} of ${total}…`;
          await nextFrame();
        }
        try {
          const img = await loadImageForAnalysis(file);
          this.batch.addImageData(img, file.name || `Photo ${i + 1}`);
          decodedAny = true;
        } catch (err) {
          console.warn("Failed to read image", file.name, err);
          failedReads++;
        }
      }
    } finally {
      this.ingesting = false;
    }

    if (!decodedAny) {
      if (this.batch.items.length === 0) {
        this.showStep("camera");
        this.showError("🐧 Hmm, that photo didn't open. Let's pick another one!");
      } else {
        this.openReviewOrBatch();
      }
      return;
    }

    if (failedReads > 0 && !this.batch.notice) {
      this.batch.notice = `${failedReads} file${failedReads === 1 ? "" : "s"} couldn't be opened and ${failedReads === 1 ? "was" : "were"} skipped.`;
    }

    this.openReviewOrBatch();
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
      if (files.length) void this.ingestFiles(files, "append");
    });
  }

  private openReviewOrBatch() {
    const items = this.batch.items;
    if (items.length === 0) {
      this.showStep("camera");
      return;
    }
    if (items.length === 1 && !this.batch.isUploading && items[0]!.status === "pending") {
      this.openStandaloneReview(items[0]!);
      return;
    }
    this.standaloneItemId = null;
    this.editingItemId = null;
    this.showStep("batch");
    this.renderBatch();
  }

  // ---------------------------------------------------------------------------
  // Single-drawing review & batch item fine-tune editor

  private openStandaloneReview(item: BatchItem) {
    this.standaloneItemId = item.id;
    this.editingItemId = null;
    this.clearError();
    this.reviewEyes = loadEyesPref();
    syncEyesToggle("eyes-toggle", this.reviewEyes);
    $("review-title").textContent = "✨ Look at your drawing!";
    $("review-single-actions").hidden = false;
    $("review-edit-actions").hidden = true;
    const grownups = document.getElementById("review-grownups") as HTMLDetailsElement | null;
    if (grownups) grownups.open = false;

    const src = this.batch.sources.get(item.sourceId);
    const splitBar = $("review-split-bar");
    if (src && src.splitCount > 1 && src.keepAsOne) {
      splitBar.hidden = false;
      $("review-split-text").textContent = `Kept as 1 drawing (${src.splitCount} detected)`;
      $("review-split-btn").textContent = `Split into ${src.splitCount}`;
    } else {
      splitBar.hidden = true;
    }

    $<HTMLInputElement>("what").value = item.hint;
    $<HTMLInputElement>("artist").value = item.artistOverride || this.batch.sharedArtist || this.loadSavedArtist();
    $<HTMLInputElement>("artist").placeholder = "Artist’s first name";

    this.loadIntoEditor(item.analysis, item.threshold, item.erased, item.excluded);
    this.showStep("review");
  }

  private toggleStandaloneSplit() {
    if (!this.standaloneItemId) return;
    const item = this.batch.getItem(this.standaloneItemId);
    if (!item) return;
    if (this.batch.toggleKeepAsOne(item.sourceId)) {
      this.openReviewOrBatch();
    }
  }

  private openItemEditor(itemId: string) {
    const item = this.batch.getItem(itemId);
    if (!item || item.status === "uploading" || item.status === "waiting" || item.status === "done") return;
    this.editingItemId = item.id;
    this.standaloneItemId = null;
    this.clearError();
    $("review-title").textContent = "Fine-tune this drawing";
    $("review-split-bar").hidden = true;
    $("review-single-actions").hidden = true;
    $("review-edit-actions").hidden = false;
    const grownups = document.getElementById("review-grownups") as HTMLDetailsElement | null;
    if (grownups) grownups.open = true;

    $<HTMLInputElement>("what").value = item.hint;
    const artistInput = $<HTMLInputElement>("artist");
    artistInput.value = item.artistOverride;
    artistInput.placeholder = this.batch.sharedArtist ? `Shared: ${this.batch.sharedArtist}` : "Artist’s first name (optional)";
    this.reviewEyes = item.googlyEyes ?? this.batchEyes;
    syncEyesToggle("eyes-toggle", this.reviewEyes);

    this.loadIntoEditor(item.analysis, item.threshold, item.erased.slice(), item.excluded);
    this.showStep("review");
  }

  private closeItemEditor(save: boolean) {
    const id = this.editingItemId;
    if (save && id && this.analysis && this.erased) {
      const t = 1 - Number($<HTMLInputElement>("sensitivity").value);
      const latestCutout = makeCutout(this.analysis, t, this.erased, this.excluded);
      this.batch.updateItem(id, {
        threshold: t,
        erased: this.erased.slice(),
        cutout: latestCutout,
        hint: $<HTMLInputElement>("what").value.trim(),
        artistOverride: $<HTMLInputElement>("artist").value.trim(),
        // Only pin a per-item choice when it differs from the batch-wide toggle.
        googlyEyes: this.reviewEyes === this.batchEyes ? undefined : this.reviewEyes,
      });
    }
    this.editingItemId = null;
    this.showStep("batch");
    this.renderBatch();
  }

  private loadIntoEditor(analysis: Analysis, threshold: number, erased: Uint8Array, excluded?: Uint8Array) {
    this.analysis = analysis;
    this.excluded = excluded;
    this.erased = erased;
    this.undoStack = [];
    this.setErasing(false);
    this.updateUndo();
    const slider = $<HTMLInputElement>("sensitivity");
    // Slider runs "less ↔ more" of the page, so invert the threshold.
    slider.value = String(1 - threshold);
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
      this.cutout = makeCutout(this.analysis, t, this.erased ?? undefined, this.excluded);
      const view = $<HTMLCanvasElement>("cutout-view");
      const ctx = view.getContext("2d")!;
      const status = $("review-msg");
      const bring = $<HTMLButtonElement>("bring");
      const saveBtn = $<HTMLButtonElement>("edit-save");
      if (!this.cutout) {
        view.width = view.height = 10;
        ctx.clearRect(0, 0, 10, 10);
        status.textContent = this.undoStack.length
          ? "🐧 Oops, that rubbed out everything! Tap Undo to bring it back."
          : "🐧 I can't spot a drawing yet! Grown-ups can slide toward “more” below, or tap Retake.";
        const grownups = document.getElementById("review-grownups") as HTMLDetailsElement | null;
        if (grownups) grownups.open = true;
        bring.disabled = true;
        saveBtn.disabled = false;
        return;
      }
      const src = this.cutout.canvas;
      view.width = src.width;
      view.height = src.height;
      ctx.clearRect(0, 0, src.width, src.height);
      ctx.drawImage(src, 0, 0);
      bring.disabled = false;
      saveBtn.disabled = false;
      if (this.cutout.coverage > 0.85) {
        const grownups = document.getElementById("review-grownups") as HTMLDetailsElement | null;
        if (grownups) grownups.open = true;
      }
      status.textContent =
        this.cutout.coverage > 0.85
          ? "🐧 That looks like the whole page! Grown-ups can slide toward “less” below."
          : this.erasing
            ? "Rub over anything that isn’t part of your drawing."
            : "Ready! Tap the big green button below!";
    });
  }

  private async submitSingle() {
    if (!this.cutout) return;
    this.clearError();
    const hint = $<HTMLInputElement>("what").value.trim();
    const artist = $<HTMLInputElement>("artist").value.trim();
    this.saveArtist(artist);
    const googlyEyes = this.reviewEyes;
    saveEyesPref(googlyEyes);
    this.pending = { hint, artist, googlyEyes, polished: null, run: 0 };
    if (this.polish && this.callbacks.polish) await this.runPolish();
    else await this.uploadSingle(this.cutout);
  }

  /** Asks for a (new) magic version, then lets the child pick between the two. */
  private async runPolish() {
    const pending = this.pending;
    const original = this.cutout;
    if (!pending || !original || !this.callbacks.polish) return;
    this.clearError();
    const run = ++pending.run;
    this.showBusy(
      pending.polished ? "🔄 Trying another magic version…" : "🪄 Polishing your drawing…",
      "The village elves are adding a little sparkle. Almost there!",
    );
    const polished = await this.callbacks.polish(original, pending.hint);
    // Ignore stale results (sheet closed, drawing changed, or a newer try started).
    if (this.pending !== pending || pending.run !== run || !this.isOpen || this.cutout !== original) return;
    if (!polished) {
      if (pending.polished) {
        // Keep the previous magic version on screen.
        this.showStep("polish");
        this.showError("🪄 The magic wand needs a rest. Pick one of these, or tap Try again!");
        return;
      }
      this.showStep("review");
      this.showError(
        "🪄 The magic polish fizzled this time. Tap Try again, or turn Magic polish off to use your drawing just as it is.",
        () => void this.runPolish(),
      );
      return;
    }
    pending.polished = polished;
    drawFit($<HTMLCanvasElement>("polish-mine"), original.canvas);
    drawFit($<HTMLCanvasElement>("polish-magic"), polished.canvas);
    this.showStep("polish");
  }

  private async uploadSingle(chosen: Cutout) {
    const pending = this.pending;
    if (!pending) return;
    const fromCompare = this.sheet.dataset.step === "polish";
    this.clearError();
    this.showBusy("✨ Sprinkling village magic…", "Your drawing is waking up right now!");
    try {
      await this.callbacks.onSubmit(chosen, {
        hint: pending.hint,
        artist: pending.artist,
        googlyEyes: pending.googlyEyes,
        polish: false, // already decided on the compare step (or polish is off)
      });
      this.pending = null;
      this.batch.clear();
      this.standaloneItemId = null;
      this.close();
    } catch (err) {
      this.showStep(fromCompare ? "polish" : "review");
      this.showError(
        friendlyError(err, "🐧 Oh no, the magic wand wiggled! Your drawing is still safe right here — tap Try again!"),
        () => void this.uploadSingle(chosen),
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Batch review & background upload UI

  private getThumbUrl(cutout: Cutout): string {
    let url = this.thumbCache.get(cutout);
    if (!url) {
      url = cutout.canvas.toDataURL("image/png");
      this.thumbCache.set(cutout, url);
    }
    return url;
  }

  private startBatchUpload(onlyFailed = false) {
    const artist = $<HTMLInputElement>("batch-artist").value.trim();
    this.saveArtist(artist);

    const eligibleCount = this.batch.items.filter(
      (it) => it.cutout !== null && (onlyFailed ? it.status === "failed" : it.status === "pending" || it.status === "failed"),
    ).length;
    if (eligibleCount === 0) return;

    this.currentSpots = this.callbacks.allocateSpots ? this.callbacks.allocateSpots(eligibleCount) : [];
    const uploader = this.makeUploader();
    this.batch.startUpload(uploader, onlyFailed);
  }

  private makeUploader(): BatchUploader {
    return async (item, artist, slotIndex) => {
      if (!item.cutout) throw new Error("No drawing detected");
      const spot =
        this.currentSpots[slotIndex] ??
        (this.callbacks.allocateSpots ? this.callbacks.allocateSpots(1)[0] : undefined);
      const googlyEyes = item.googlyEyes ?? this.batchEyes;
      return this.callbacks.onSubmit(item.cutout, { hint: item.hint.trim(), artist, googlyEyes, polish: this.polish }, { spot, quiet: true });
    };
  }

  private onBatchChange() {
    if (this.sheet.dataset.step === "batch") this.renderBatch();
    if (this.sheet.dataset.step === "camera") this.renderCameraTray();
    this.updateProgressPill();
  }

  private onBatchComplete(summary: { done: number; failed: number }) {
    this.updateProgressPill();
    if (summary.failed === 0 && summary.done > 0) {
      const msg =
        summary.done === 1
          ? "Your drawing came to life!"
          : `All <b>${summary.done}</b> drawings came to life!`;
      this.callbacks.onToast?.(msg, 4500);
      if (this.isOpen && this.sheet.dataset.step === "batch") {
        clearTimeout(this.closeAfterCompleteTimer);
        this.closeAfterCompleteTimer = window.setTimeout(() => {
          if (!this.batch.isUploading && this.batch.stats().failed === 0) {
            this.batch.clear();
            this.close();
          }
        }, 700);
      } else {
        this.batch.clear();
      }
    } else if (summary.failed > 0) {
      const label =
        summary.done > 0
          ? `<b>${summary.done}</b> came to life, <b>${summary.failed}</b> couldn’t upload — tap to retry.`
          : `<b>${summary.failed}</b> drawing${summary.failed === 1 ? "" : "s"} couldn’t upload — tap to retry.`;
      this.callbacks.onToast?.(label, 5000);
    }
  }

  private renderBatch() {
    const items = this.batch.items;
    const stats = this.batch.stats();

    // Header
    if (stats.active) {
      $("batch-title").textContent = "Bringing drawings to life…";
    } else if (stats.failed > 0 && stats.done > 0) {
      $("batch-title").textContent = `${stats.done} added · ${stats.failed} need retry`;
    } else if (stats.done > 0 && stats.done === stats.total) {
      $("batch-title").textContent = "All drawings came to life!";
    } else {
      $("batch-title").textContent = `Your drawings (${stats.total})`;
    }

    // Split-page toggle banners
    const splitsEl = $("batch-splits");
    const splittable = this.batch.splittableSources();
    if (splittable.length > 0 && !stats.active) {
      splitsEl.hidden = false;
      splitsEl.replaceChildren(
        ...splittable.map((src) => {
          const bar = document.createElement("div");
          bar.className = "split-bar";
          const txt = document.createElement("span");
          const pageName = splittable.length === 1 && this.batch.sources.size === 1 ? "this page" : src.label;
          txt.textContent = src.keepAsOne
            ? `${pageName}: kept as 1 drawing`
            : `Found ${src.splitCount} drawings on ${pageName}`;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ghost-btn compact-btn";
          btn.textContent = src.keepAsOne ? `Split into ${src.splitCount}` : "Keep as one drawing";
          btn.onclick = () => {
            if (this.batch.toggleKeepAsOne(src.id)) {
              this.openReviewOrBatch();
            }
          };
          bar.append(txt, btn);
          return bar;
        }),
      );
    } else {
      splitsEl.hidden = true;
      splitsEl.replaceChildren();
    }

    // Notices & world cap warning
    const noticeEl = $("batch-notice");
    if (this.batch.notice) {
      noticeEl.textContent = this.batch.notice;
      noticeEl.hidden = false;
    } else {
      noticeEl.hidden = true;
    }

    const capWarnEl = $("batch-cap-warn");
    const capMsg = this.callbacks.getWorldCount ? this.batch.worldCapWarning(this.callbacks.getWorldCount()) : null;
    if (capMsg && !stats.active) {
      capWarnEl.textContent = capMsg;
      capWarnEl.hidden = false;
    } else {
      capWarnEl.hidden = true;
    }

    // Overall progress bar
    const prog = $("batch-progress");
    const showProg = stats.active || stats.done > 0 || stats.failed > 0;
    prog.hidden = !showProg;
    if (showProg) {
      const completed = stats.done + stats.failed;
      const pct = stats.total > 0 ? Math.round((completed / stats.total) * 100) : 0;
      $("batch-progress-count").textContent = `${stats.done} / ${stats.total}`;
      $("batch-progress-fill").style.width = `${Math.max(stats.active ? 6 : 0, pct)}%`;
      if (stats.active) {
        $("batch-progress-text").textContent = "Bringing drawings to life… you can close this and keep walking!";
      } else if (stats.failed > 0) {
        $("batch-progress-text").textContent = `${stats.done} came to life · ${stats.failed} couldn’t upload`;
      } else {
        $("batch-progress-text").textContent = "All done! Say hello in the village!";
      }
    }

    // Thumbnail grid: patch in-place when ids match to preserve focus & avoid flicker.
    const grid = $("batch-grid");
    const ids = items.map((it) => it.id);
    const sameOrder =
      ids.length === this.renderedItemIds.length && ids.every((id, i) => id === this.renderedItemIds[i]);
    if (!sameOrder) {
      this.renderedItemIds = ids;
      grid.replaceChildren(...items.map((item) => this.buildCard(item)));
    } else {
      items.forEach((item, idx) => {
        const card = grid.children[idx] as HTMLElement | undefined;
        if (card) this.patchCard(card, item);
      });
    }

    // Shared artist input
    const sharedWrap = $("batch-shared");
    const artistInput = $<HTMLInputElement>("batch-artist");
    sharedWrap.hidden = stats.done === stats.total && stats.total > 0;
    artistInput.disabled = stats.active;
    if (document.activeElement !== artistInput && artistInput.value !== this.batch.sharedArtist) {
      artistInput.value = this.batch.sharedArtist;
    }

    // Footer buttons
    const camBtn = $("batch-camera");
    const addLabel = $("batch-add-photos-label");
    const clearBtn = $("batch-clear");
    const walkBtn = $("batch-walk");
    const bringAll = $<HTMLButtonElement>("bring-all");

    const locked = stats.active;
    camBtn.hidden = locked || (stats.done > 0 && stats.pending === 0);
    addLabel.hidden = locked || (stats.done > 0 && stats.pending === 0) || stats.total >= MAX_BATCH_SIZE;
    walkBtn.hidden = !locked;
    clearBtn.hidden = locked || (stats.failed === 0 && stats.done === 0);

    if (locked) {
      bringAll.hidden = true;
    } else if (stats.failed > 0 && stats.pending === 0) {
      bringAll.hidden = false;
      bringAll.disabled = false;
      bringAll.textContent = `Retry failed (${stats.failed})`;
      bringAll.onclick = () => this.startBatchUpload(true);
    } else if (stats.done === stats.total && stats.total > 0) {
      bringAll.hidden = true;
    } else {
      bringAll.hidden = false;
      bringAll.disabled = stats.uploadable === 0;
      bringAll.textContent =
        stats.uploadable === 1
          ? "Bring it to life (1)"
          : `Bring them all to life (${stats.uploadable})`;
      bringAll.onclick = () => this.startBatchUpload(false);
    }
  }

  private buildCard(item: BatchItem): HTMLElement {
    const card = document.createElement("div");
    card.className = "batch-card";
    card.setAttribute("role", "listitem");
    card.dataset.id = item.id;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "batch-remove";
    removeBtn.setAttribute("aria-label", "Remove drawing");
    removeBtn.innerHTML = `<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>`;
    removeBtn.onclick = (e) => {
      e.stopPropagation();
      if (this.batch.removeItem(item.id)) {
        if (this.batch.items.length === 0) this.showStep("camera");
      }
    };

    const thumbBtn = document.createElement("button");
    thumbBtn.type = "button";
    thumbBtn.className = "batch-thumb";
    thumbBtn.title = "Tap to fine-tune cutout or erase";
    thumbBtn.onclick = () => this.openItemEditor(item.id);

    const img = document.createElement("img");
    img.className = "batch-thumb-img";
    img.alt = "Drawing preview";

    const emptyLabel = document.createElement("span");
    emptyLabel.className = "batch-empty-label";
    emptyLabel.textContent = "Tap to adjust";

    const editBadge = document.createElement("span");
    editBadge.className = "batch-edit-badge";
    editBadge.textContent = "Edit";

    const overlay = document.createElement("div");
    overlay.className = "batch-status-overlay";

    thumbBtn.append(img, emptyLabel, editBadge, overlay);

    const hintInput = document.createElement("input");
    hintInput.type = "text";
    hintInput.className = "batch-hint-input";
    hintInput.maxLength = 40;
    hintInput.placeholder = "What is it?";
    hintInput.autocomplete = "off";
    hintInput.value = item.hint;
    hintInput.oninput = () => {
      item.hint = hintInput.value;
    };

    const footer = document.createElement("div");
    footer.className = "batch-card-footer";

    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "batch-retry-btn";
    retryBtn.textContent = "Retry";
    retryBtn.onclick = () => {
      this.currentSpots = this.callbacks.allocateSpots ? this.callbacks.allocateSpots(1) : [];
      this.batch.retryItem(item.id, this.makeUploader());
    };

    const meta = document.createElement("span");
    meta.className = "batch-card-meta";

    footer.append(meta, retryBtn);
    card.append(removeBtn, thumbBtn, hintInput, footer);
    this.patchCard(card, item);
    return card;
  }

  private patchCard(card: HTMLElement, item: BatchItem) {
    card.dataset.status = item.status;
    const removeBtn = card.querySelector<HTMLButtonElement>(".batch-remove")!;
    const thumbBtn = card.querySelector<HTMLButtonElement>(".batch-thumb")!;
    const img = card.querySelector<HTMLImageElement>(".batch-thumb-img")!;
    const emptyLabel = card.querySelector<HTMLElement>(".batch-empty-label")!;
    const editBadge = card.querySelector<HTMLElement>(".batch-edit-badge")!;
    const overlay = card.querySelector<HTMLElement>(".batch-status-overlay")!;
    const hintInput = card.querySelector<HTMLInputElement>(".batch-hint-input")!;
    const footer = card.querySelector<HTMLElement>(".batch-card-footer")!;
    const retryBtn = card.querySelector<HTMLButtonElement>(".batch-retry-btn")!;
    const meta = card.querySelector<HTMLElement>(".batch-card-meta")!;

    if (item.cutout) {
      const url = this.getThumbUrl(item.cutout);
      if (img.src !== url) img.src = url;
      img.hidden = false;
      emptyLabel.hidden = true;
    } else {
      img.hidden = true;
      emptyLabel.hidden = false;
    }

    const editable = item.status === "pending" || item.status === "failed";
    removeBtn.hidden = item.status === "uploading" || item.status === "done";
    thumbBtn.disabled = !editable;
    editBadge.hidden = !editable;
    hintInput.disabled = !editable;
    if (document.activeElement !== hintInput && hintInput.value !== item.hint) {
      hintInput.value = item.hint;
    }

    if (item.status === "waiting") {
      overlay.hidden = false;
      overlay.innerHTML = `<span class="status-chip waiting">Waiting…</span>`;
    } else if (item.status === "uploading") {
      overlay.hidden = false;
      overlay.innerHTML = `<span class="status-chip uploading"><i class="mini-spin"></i>Coming to life…</span>`;
    } else if (item.status === "done") {
      overlay.hidden = false;
      overlay.innerHTML = `<span class="status-chip done">✓ Done</span>`;
    } else if (item.status === "failed") {
      overlay.hidden = false;
      overlay.innerHTML = `<span class="status-chip failed">Couldn’t upload</span>`;
    } else {
      overlay.hidden = true;
      overlay.textContent = "";
    }

    if (item.status === "done" && item.creation?.name) {
      footer.hidden = false;
      meta.textContent = item.creation.name;
      retryBtn.hidden = true;
    } else if (item.status === "failed") {
      footer.hidden = false;
      meta.textContent = item.error ?? "Try again";
      retryBtn.hidden = false;
    } else if (item.artistOverride) {
      footer.hidden = false;
      meta.textContent = `by ${item.artistOverride}`;
      retryBtn.hidden = true;
    } else {
      footer.hidden = true;
      meta.textContent = "";
      retryBtn.hidden = true;
    }
  }

  private updateProgressPill() {
    const pill = $("batch-pill");
    const stats = this.batch.stats();
    const show = !this.isOpen && (stats.active || stats.failed > 0);
    pill.hidden = !show;
    if (!show) return;

    pill.classList.toggle("has-error", !stats.active && stats.failed > 0);
    const fill = $("batch-pill-fill");
    const pct = stats.total > 0 ? Math.round(((stats.done + stats.failed) / stats.total) * 100) : 0;
    fill.style.width = `${Math.max(stats.active ? 10 : 100, pct)}%`;

    if (stats.active) {
      $("batch-pill-text").textContent = `Adding drawings… ${stats.done} / ${stats.total}`;
    } else {
      $("batch-pill-text").textContent = `${stats.done} added · ${stats.failed} failed — Tap to retry`;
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

/** Draws a cutout centred and scaled to fit a square preview canvas. */
function drawFit(canvas: HTMLCanvasElement, src: HTMLCanvasElement) {
  const size = 300;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = canvas.height = Math.round(size * dpr);
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  const pad = 14;
  const s = Math.min((size - pad * 2) / src.width, (size - pad * 2) / src.height);
  const w = src.width * s, h = src.height * s;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, (size - w) / 2, (size - h) / 2, w, h);
}
