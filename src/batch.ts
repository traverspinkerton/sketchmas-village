import { analyze, makeCutout, splitAnalysis, type Analysis, type Cutout, type SplitDrawing } from "./cutout.ts";
import { MAX_CREATIONS_PER_WORLD, type Creation } from "./shared.ts";

export const MAX_BATCH_SIZE = 30;
export const UPLOAD_CONCURRENCY = 2;

export type BatchItemStatus = "pending" | "waiting" | "uploading" | "done" | "failed";

export interface SourcePhoto {
  id: string;
  label: string;
  fullAnalysis: Analysis;
  /** Number of drawings auto-detected on this page (>1 means splittable). */
  splitCount: number;
  /** When true, treat the whole page as a single drawing instead of splitting. */
  keepAsOne: boolean;
  /** Cached split drawings so toggling "Keep as one drawing" is instant. */
  splits: SplitDrawing[];
}

export interface BatchItem {
  id: string;
  sourceId: string;
  analysis: Analysis;
  /** Sibling drawing mask when split from a multi-drawing page. */
  excluded?: Uint8Array;
  /** User eraser mask in analysis-pixel coordinates. */
  erased: Uint8Array;
  threshold: number;
  cutout: Cutout | null;
  hint: string;
  /** Optional per-item artist name; empty means use the shared artist field. */
  artistOverride: string;
  /** Per-item googly-eyes choice; undefined means use the batch-wide toggle. */
  googlyEyes?: boolean;
  status: BatchItemStatus;
  error?: string;
  creation?: Creation;
}

export interface BatchStats {
  total: number;
  pending: number;
  waiting: number;
  uploading: number;
  done: number;
  failed: number;
  /** Items ready to upload (pending or failed, with a valid cutout). */
  uploadable: number;
  /** Whether any upload is currently queued or in-flight. */
  active: boolean;
}

export interface AddImageResult {
  source: SourcePhoto | null;
  added: BatchItem[];
  splitCount: number;
  capped: number;
}

export type BatchUploader = (
  item: BatchItem,
  artist: string,
  slotIndex: number,
  totalSlots: number,
) => Promise<Creation>;

let nextId = 1;
const uid = (prefix: string) => `${prefix}-${nextId++}`;

/**
 * Holds pending drawings for batch capture/review and runs a concurrency-limited
 * background upload queue (2 at a time) with per-item status and retry support.
 */
export class BatchManager {
  readonly sources = new Map<string, SourcePhoto>();
  items: BatchItem[] = [];
  sharedArtist = "";
  notice: string | null = null;

  private queue: Array<{ item: BatchItem; slotIndex: number; totalSlots: number }> = [];
  private inFlight = 0;
  private activeUploader: BatchUploader | null = null;
  private batchSlotBase = 0;
  private batchSlotTotal = 0;
  private onChange: () => void;
  private onComplete?: (summary: { done: number; failed: number }) => void;

  constructor(
    onChange: () => void,
    onComplete?: (summary: { done: number; failed: number }) => void,
  ) {
    this.onChange = onChange;
    this.onComplete = onComplete;
  }

  get isUploading(): boolean {
    return this.inFlight > 0 || this.queue.length > 0;
  }

  stats(): BatchStats {
    let pending = 0, waiting = 0, uploading = 0, done = 0, failed = 0, uploadable = 0;
    for (const item of this.items) {
      if (item.status === "pending") {
        pending++;
        if (item.cutout) uploadable++;
      } else if (item.status === "waiting") {
        waiting++;
      } else if (item.status === "uploading") {
        uploading++;
      } else if (item.status === "done") {
        done++;
      } else if (item.status === "failed") {
        failed++;
        if (item.cutout) uploadable++;
      }
    }
    return {
      total: this.items.length,
      pending,
      waiting,
      uploading,
      done,
      failed,
      uploadable,
      active: waiting > 0 || uploading > 0 || this.isUploading,
    };
  }

  /** Multi-drawing sources that still have at least one editable (not done/uploading) item. */
  splittableSources(): SourcePhoto[] {
    const out: SourcePhoto[] = [];
    for (const src of this.sources.values()) {
      if (src.splitCount <= 1) continue;
      const locked = this.items.some(
        (it) => it.sourceId === src.id && (it.status === "uploading" || it.status === "waiting" || it.status === "done"),
      );
      if (!locked) out.push(src);
    }
    return out;
  }

  worldCapWarning(currentWorldCount: number): string | null {
    const toAdd = this.items.filter((it) => it.status !== "done" && it.cutout !== null).length;
    if (toAdd === 0) return null;
    const overflow = currentWorldCount + toAdd - MAX_CREATIONS_PER_WORLD;
    if (overflow <= 0) return null;
    return `This world holds up to ${MAX_CREATIONS_PER_WORLD} drawings (currently ${currentWorldCount}). Adding ${toAdd} more will replace the oldest ${overflow}.`;
  }

  /** Analyses one photo, auto-splitting if multiple separate drawings are detected. */
  addImageData(img: ImageData, label: string): AddImageResult {
    const remaining = MAX_BATCH_SIZE - this.items.length;
    if (remaining <= 0) {
      this.notice = `You can bring up to ${MAX_BATCH_SIZE} drawings at once — finish or remove some first!`;
      this.emit();
      return { source: null, added: [], splitCount: 0, capped: 1 };
    }

    const fullAnalysis = analyze(img);
    const splits = splitAnalysis(fullAnalysis);
    const sourceId = uid("src");
    const isMulti = splits.length > 1;

    const source: SourcePhoto = {
      id: sourceId,
      label,
      fullAnalysis,
      splitCount: isMulti ? splits.length : 1,
      keepAsOne: !isMulti,
      splits: isMulti ? splits : [],
    };
    this.sources.set(sourceId, source);

    const added: BatchItem[] = [];
    let capped = 0;

    if (isMulti) {
      const slice = splits.slice(0, remaining);
      capped = splits.length - slice.length;
      for (const sp of slice) {
        const erased = new Uint8Array(sp.analysis.w * sp.analysis.h);
        const cutout = makeCutout(sp.analysis, sp.analysis.autoThreshold, erased, sp.excluded);
        added.push({
          id: uid("item"),
          sourceId,
          analysis: sp.analysis,
          excluded: sp.excluded,
          erased,
          threshold: sp.analysis.autoThreshold,
          cutout,
          hint: "",
          artistOverride: "",
          status: "pending",
        });
      }
      if (capped > 0) {
        this.notice = `You can bring up to ${MAX_BATCH_SIZE} drawings at once — kept the first ${MAX_BATCH_SIZE}!`;
      }
    } else {
      const erased = new Uint8Array(fullAnalysis.w * fullAnalysis.h);
      const cutout = makeCutout(fullAnalysis, fullAnalysis.autoThreshold, erased);
      added.push({
        id: uid("item"),
        sourceId,
        analysis: fullAnalysis,
        erased,
        threshold: fullAnalysis.autoThreshold,
        cutout,
        hint: "",
        artistOverride: "",
        status: "pending",
      });
    }

    this.items.push(...added);
    this.emit();
    return { source, added, splitCount: source.splitCount, capped };
  }

  /** Toggles a multi-drawing page between split drawings and one combined drawing. */
  toggleKeepAsOne(sourceId: string): boolean {
    const src = this.sources.get(sourceId);
    if (!src || src.splitCount <= 1) return false;
    const locked = this.items.some(
      (it) => it.sourceId === sourceId && (it.status === "uploading" || it.status === "waiting" || it.status === "done"),
    );
    if (locked) return false;

    const firstIdx = this.items.findIndex((it) => it.sourceId === sourceId);
    const insertAt = firstIdx >= 0 ? firstIdx : this.items.length;
    const existingHint = this.items.find((it) => it.sourceId === sourceId && it.hint)?.hint ?? "";
    const existingArtist = this.items.find((it) => it.sourceId === sourceId && it.artistOverride)?.artistOverride ?? "";
    const others = this.items.filter((it) => it.sourceId !== sourceId);

    src.keepAsOne = !src.keepAsOne;
    const replacements: BatchItem[] = [];

    if (src.keepAsOne) {
      const erased = new Uint8Array(src.fullAnalysis.w * src.fullAnalysis.h);
      const cutout = makeCutout(src.fullAnalysis, src.fullAnalysis.autoThreshold, erased);
      replacements.push({
        id: uid("item"),
        sourceId,
        analysis: src.fullAnalysis,
        erased,
        threshold: src.fullAnalysis.autoThreshold,
        cutout,
        hint: existingHint,
        artistOverride: existingArtist,
        status: "pending",
      });
    } else {
      const remaining = MAX_BATCH_SIZE - others.length;
      const slice = src.splits.slice(0, Math.max(0, remaining));
      if (slice.length < src.splits.length) {
        this.notice = `You can bring up to ${MAX_BATCH_SIZE} drawings at once — kept the first ${MAX_BATCH_SIZE}!`;
      }
      for (const sp of slice) {
        const erased = new Uint8Array(sp.analysis.w * sp.analysis.h);
        const cutout = makeCutout(sp.analysis, sp.analysis.autoThreshold, erased, sp.excluded);
        replacements.push({
          id: uid("item"),
          sourceId,
          analysis: sp.analysis,
          excluded: sp.excluded,
          erased,
          threshold: sp.analysis.autoThreshold,
          cutout,
          hint: "",
          artistOverride: existingArtist,
          status: "pending",
        });
      }
    }

    others.splice(Math.min(insertAt, others.length), 0, ...replacements);
    this.items = others;
    this.emit();
    return true;
  }

  getItem(id: string): BatchItem | undefined {
    return this.items.find((it) => it.id === id);
  }

  removeItem(id: string): boolean {
    const idx = this.items.findIndex((it) => it.id === id);
    if (idx < 0) return false;
    const item = this.items[idx]!;
    if (item.status === "uploading") return false;
    this.queue = this.queue.filter((q) => q.item.id !== id);
    this.items.splice(idx, 1);
    if (!this.items.some((it) => it.sourceId === item.sourceId)) {
      this.sources.delete(item.sourceId);
    }
    if (this.items.length < MAX_BATCH_SIZE && this.notice?.includes(`up to ${MAX_BATCH_SIZE}`)) {
      this.notice = null;
    }
    this.emit();
    return true;
  }

  updateItem(
    id: string,
    patch: Partial<Pick<BatchItem, "threshold" | "erased" | "cutout" | "hint" | "artistOverride" | "googlyEyes">>,
  ) {
    const item = this.getItem(id);
    if (!item) return;
    Object.assign(item, patch);
    this.emit();
  }

  clear() {
    if (this.isUploading) return;
    this.items = [];
    this.sources.clear();
    this.queue = [];
    this.notice = null;
    this.emit();
  }

  /** Starts uploading pending (and optionally failed) items with concurrency 2. */
  startUpload(uploader: BatchUploader, onlyFailed = false): number {
    const eligible = this.items.filter(
      (it) =>
        it.cutout !== null &&
        (onlyFailed ? it.status === "failed" : it.status === "pending" || it.status === "failed"),
    );
    if (eligible.length === 0) return 0;

    this.activeUploader = uploader;
    this.notice = null;

    const alreadyQueued = this.queue.length + this.inFlight;
    if (alreadyQueued === 0) {
      this.batchSlotBase = 0;
      this.batchSlotTotal = eligible.length;
    } else {
      this.batchSlotTotal += eligible.length;
    }

    for (const item of eligible) {
      item.status = "waiting";
      item.error = undefined;
      this.queue.push({ item, slotIndex: this.batchSlotBase++, totalSlots: this.batchSlotTotal });
    }
    this.emit();
    this.pump();
    return eligible.length;
  }

  retryItem(id: string, uploader: BatchUploader): boolean {
    const item = this.getItem(id);
    if (!item || item.status !== "failed" || !item.cutout) return false;
    this.activeUploader = uploader;
    item.status = "waiting";
    item.error = undefined;
    if (this.queue.length + this.inFlight === 0) {
      this.batchSlotBase = 0;
      this.batchSlotTotal = 1;
    } else {
      this.batchSlotTotal += 1;
    }
    this.queue.push({ item, slotIndex: this.batchSlotBase++, totalSlots: this.batchSlotTotal });
    this.emit();
    this.pump();
    return true;
  }

  private pump() {
    while (this.inFlight < UPLOAD_CONCURRENCY && this.queue.length > 0) {
      const next = this.queue.shift()!;
      const uploader = this.activeUploader;
      if (!uploader) break;
      this.inFlight++;
      next.item.status = "uploading";
      this.emit();

      const artist = (next.item.artistOverride || this.sharedArtist).trim();
      void uploader(next.item, artist, next.slotIndex, next.totalSlots)
        .then((creation) => {
          next.item.status = "done";
          next.item.creation = creation;
          next.item.error = undefined;
        })
        .catch((err) => {
          next.item.status = "failed";
          next.item.error = err instanceof Error ? err.message : "Upload failed";
        })
        .finally(() => {
          this.inFlight--;
          this.emit();
          if (this.queue.length > 0) {
            this.pump();
          } else if (this.inFlight === 0) {
            const s = this.stats();
            this.onComplete?.({ done: s.done, failed: s.failed });
          }
        });
    }
  }

  private emit() {
    this.onChange();
  }
}

// ---------------------------------------------------------------------------
// Spawn spot spread for single and batch creations

export interface SpawnContext {
  playerX: number;
  playerZ: number;
  yaw: number;
  worldRadius: number;
  pond: { x: number; z: number; r: number };
  colliders: ReadonlyArray<{ x: number; z: number; r: number }>;
}

/**
 * Finds clear spawn spots for one or more drawings in front of the player.
 * For a single drawing, preserves the original spot-in-front behaviour.
 * For a batch, fans creatures out in welcoming concentric arcs so they don't overlap.
 */
export function allocateSpawnSpots(ctx: SpawnContext, count: number): Array<{ x: number; z: number }> {
  const fx = -Math.sin(ctx.yaw);
  const fz = -Math.cos(ctx.yaw);
  const spots: Array<{ x: number; z: number }> = [];

  const isClear = (x: number, z: number, minGap: number) =>
    Math.hypot(x, z) < ctx.worldRadius - 2 &&
    Math.hypot(x - ctx.pond.x, z - ctx.pond.z) > ctx.pond.r + 0.6 &&
    !ctx.colliders.some((c) => Math.hypot(c.x - x, c.z - z) < c.r + 1) &&
    !spots.some((s) => Math.hypot(s.x - x, s.z - z) < minGap);

  if (count <= 1) {
    for (const dist of [5, 6.5, 4, 8]) {
      for (const side of [0, 1.5, -1.5, 3, -3]) {
        const x = ctx.playerX + fx * dist + fz * side;
        const z = ctx.playerZ + fz * dist - fx * side;
        if (isClear(x, z, 1.5)) return [{ x, z }];
      }
    }
    return [{ x: ctx.playerX + fx * 3, z: ctx.playerZ + fz * 3 }];
  }

  // Generate arc candidates radiating outward in front of the player.
  const candidates: Array<{ x: number; z: number }> = [];
  const baseAngle = Math.atan2(fx, fz);
  const rings = [
    { r: 5.4, maxDeg: 62, spacing: 2.3 },
    { r: 7.8, maxDeg: 78, spacing: 2.4 },
    { r: 10.2, maxDeg: 95, spacing: 2.5 },
    { r: 12.6, maxDeg: 115, spacing: 2.5 },
    { r: 15.0, maxDeg: 140, spacing: 2.5 },
    { r: 4.0, maxDeg: 55, spacing: 2.1 },
  ];

  for (const ring of rings) {
    const stepRad = ring.spacing / ring.r;
    const maxRad = (ring.maxDeg * Math.PI) / 180;
    const halfSteps = Math.floor(maxRad / stepRad);
    // Symmetric center-out order: 0, +1, -1, +2, -2, ...
    const offsets: number[] = [0];
    for (let k = 1; k <= halfSteps; k++) offsets.push(k, -k);
    for (const k of offsets) {
      const a = baseAngle + k * stepRad;
      candidates.push({
        x: ctx.playerX + Math.sin(a) * ring.r,
        z: ctx.playerZ + Math.cos(a) * ring.r,
      });
    }
  }

  for (const minGap of [2.0, 1.2]) {
    for (const c of candidates) {
      if (spots.length >= count) break;
      if (isClear(c.x, c.z, minGap)) spots.push(c);
    }
    if (spots.length >= count) break;
  }

  // Fallback if the area is unusually packed.
  while (spots.length < count) {
    const i = spots.length;
    const angle = baseAngle + ((i % 2 === 0 ? 1 : -1) * Math.ceil(i / 2) * 0.45);
    const r = 3.5 + Math.floor(i / 6) * 2.0;
    spots.push({
      x: Math.max(-(ctx.worldRadius - 3), Math.min(ctx.worldRadius - 3, ctx.playerX + Math.sin(angle) * r)),
      z: Math.max(-(ctx.worldRadius - 3), Math.min(ctx.worldRadius - 3, ctx.playerZ + Math.cos(angle) * r)),
    });
  }

  return spots;
}
