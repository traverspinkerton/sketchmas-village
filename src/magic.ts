/**
 * Photo in, living characters out. Nobody has to crop, erase, split or approve anything:
 *   look (who is in the photo?) -> lift (each one off the paper) -> cut out -> ready.
 * If the server's models are down, the drawing is cut straight out of the photo instead.
 */
import { analyze, makeCutout, splitAnalysis, toImageData } from "./cutout.ts";
import { cutoutFromLifted, cutoutFromScribble, type CutoutImage } from "./lift.ts";
import { ApiError, liftDrawing, lookAtPhoto, type Subject } from "./net.ts";
import { makeFriend, type Friend } from "./sketch-friend.ts";
import { emptyRig, type Facing, type Rig } from "./shared.ts";

const MAX_PHOTO = 1800;
const SEND_SIZE = 1024;
const AT_ONCE = 3;
/** Below this the copy is a different picture; the child's own strokes win. */
const TOO_DIFFERENT = 7;

export interface Newcomer {
  cutout: CutoutImage;
  rig: Rig;
  /** Missing when the models were down: the server then names it while saving. */
  identity: (Pick<Subject, "kind" | "name" | "greeting" | "behavior" | "size" | "alive"> & { facing: Facing; hasEyes: boolean }) | null;
  /** The bit of the photo it came from. */
  paper: HTMLCanvasElement;
  artist: string;
  /** Came along with the star of the same page. */
  friend: boolean;
}

export type JobState = "waiting" | "looking" | "lifting" | "done" | "nothing" | "failed";

export interface Job {
  id: number;
  photo: HTMLCanvasElement;
  artist: string;
  state: JobState;
  star: Subject | null;
  friends: number;
  /** Failed because today's AI allowance is used up. */
  resting?: boolean;
  /** Blocked by kid-friendly content moderation. */
  blocked?: boolean;
  /** User-facing message explaining why the drawing was blocked. */
  blockedMessage?: string;
  /** Ready to publish, without another model pass on upload retry. */
  prepared?: Friend;
}

const isResting = (err: unknown) => err instanceof ApiError && err.status === 429;
const isBlocked = (err: unknown) => err instanceof ApiError && err.code === "MODERATION_BLOCKED";

function draw(src: CanvasImageSource, sx: number, sy: number, sw: number, sh: number, max: number): HTMLCanvasElement {
  const s = Math.min(1, max / Math.max(sw, sh));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(sw * s));
  c.height = Math.max(1, Math.round(sh * s));
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}

const jpeg = (c: HTMLCanvasElement, q = 0.9) =>
  new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("encode failed"))), "image/jpeg", q));

/** Any picture file -> upright canvas of a sensible size. Throws if the browser can't read it. */
export async function photoFromFile(file: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    return draw(bmp, 0, 0, bmp.width, bmp.height, MAX_PHOTO);
  } finally {
    bmp.close();
  }
}

async function decode(dataUrl: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  return img;
}

/** No models: the biggest drawing the classic ink detector can find. */
function plainCutout(src: HTMLCanvasElement): CutoutImage | null {
  const a = analyze(toImageData(src, src.width, src.height));
  const pieces = splitAnalysis(a).map((d) => makeCutout(d.analysis, d.analysis.autoThreshold, undefined, d.excluded)).filter((c) => c !== null);
  pieces.sort((p, q) => q.crop.w * q.crop.h - p.crop.w * p.crop.h);
  return pieces[0] ?? makeCutout(a, a.autoThreshold);
}

/** An explicit photo rescue previews only the detected ink before saving. */
export function rescueOriginal(job: Job): Friend | null {
  const source = job.star ? cropSubject(job.photo, job.star, 0.08, SEND_SIZE) : job.photo;
  const cutout = plainCutout(source);
  if (!cutout) return null;
  return makeFriend(cutout, cutout.preview, job.artist);
}

/** The subject's part of the photo, with a little room around it. */
function cropSubject(photo: HTMLCanvasElement, s: Subject, room: number, max: number): HTMLCanvasElement {
  const W = photo.width, H = photo.height;
  const [a, b, c, d] = [(s.box[0] / 1000) * W, (s.box[1] / 1000) * H, (s.box[2] / 1000) * W, (s.box[3] / 1000) * H];
  const m = room * Math.max(c - a, d - b);
  const x0 = Math.max(0, a - m), y0 = Math.max(0, b - m);
  return draw(photo, x0, y0, Math.min(W, c + m) - x0, Math.min(H, d + m) - y0, max);
}

/** Brightens a dim kitchen-table photo and gives it a crisp white edge, so it reads as a sheet of paper in the village. */
function asPaper(src: HTMLCanvasElement): HTMLCanvasElement {
  const ctx = src.getContext("2d", { willReadFrequently: true })!;
  const img = ctx.getImageData(0, 0, src.width, src.height);
  const d = img.data;
  const levels: number[][] = [[], [], []];
  for (let p = 0; p < d.length; p += 4 * 37) for (let c = 0; c < 3; c++) levels[c]!.push(d[p + c]!);
  const gain = levels.map((l) => Math.min(1.9, 250 / Math.max(90, l.sort((a, b) => a - b)[Math.floor(l.length * 0.8)] ?? 250)));
  for (let p = 0; p < d.length; p += 4) for (let c = 0; c < 3; c++) d[p + c] = d[p + c]! * gain[c]!;
  ctx.putImageData(img, 0, 0);
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = src.width * 0.035;
  ctx.strokeRect(0, 0, src.width, src.height);
  return src;
}

async function wakeUp(world: string, job: Job, s: Subject): Promise<Newcomer | null> {
  const crop = cropSubject(job.photo, s, 0.1, SEND_SIZE);
  type Made = { cutout: CutoutImage; rig: Rig };
  let made = null as Made | null;
  let facing: Facing = "front";
  if (!s.scribble) {
    const lifted = await liftDrawing(world, { crop: await jpeg(crop, 0.92), aspect: crop.width / crop.height, subject: s }).catch((err) => {
      if (isResting(err) || isBlocked(err)) throw err;
      console.warn("Lift failed", err);
      return null;
    });
    if (lifted && lifted.faithful !== null && lifted.faithful >= TOO_DIFFERENT) {
      try {
        const cut = cutoutFromLifted(await decode(lifted.image), lifted.rig, s.alive);
        if (cut) {
          facing = lifted.facing;
          made = { cutout: cut.cutout, rig: cut.rig ?? emptyRig() };
        }
      } catch (err) {
        // A partial or invalid response should not lose the original.
        console.warn("Unreadable lift", err);
      }
    }
    if (!made && s.role === "friend") return null;
  }
  if (!made) {
    // Preserve fine outlines before trying the much softer scribble mask.
    const original = !s.scribble && plainCutout(crop);
    if (original) made = { cutout: original, rig: emptyRig() };
    else {
      made = cutoutFromScribble(cropSubject(job.photo, s, 0.02, SEND_SIZE));
      if (!made && s.scribble) {
        const cutout = plainCutout(crop);
        if (cutout) made = { cutout, rig: emptyRig() };
      }
    }
  }
  if (!made) return null;
  // A plain cutout has no rig to tell us about eyes, but the description does.
  const hasEyes = made.rig.eyes.length > 0 || (!s.scribble && /\beye/i.test(s.look));
  return {
    ...made,
    identity: { kind: s.kind, name: s.name, greeting: s.greeting, behavior: s.behavior, size: s.size, alive: s.alive, facing, hasEyes },
    paper: asPaper(cropSubject(job.photo, s, 0.08, 512)),
    artist: job.artist,
    friend: s.role === "friend",
  };
}

export class MagicQueue {
  jobs: Job[] = [];
  private nextId = 1;
  private running = 0;

  constructor(
    private world: string,
    private holiday: () => string,
    private onChange: () => void,
    /** Saves the newcomer and lets it into the village. */
    private onReady: (n: Newcomer) => Promise<void>,
  ) {}

  get busy() {
    return this.jobs.some((j) => j.state === "waiting" || j.state === "looking" || j.state === "lifting");
  }

  add(photo: HTMLCanvasElement, artist: string, prepared?: Friend): Job {
    const job: Job = { id: this.nextId++, photo, artist, prepared, state: "waiting", star: null, friends: 0 };
    this.jobs.push(job);
    this.pump();
    return job;
  }

  retry(job: Job, prepared?: Friend) {
    if (job.blocked) return;
    if (job.state !== "failed" && !(job.state === "nothing" && prepared)) return;
    if (prepared) job.prepared = prepared;
    job.resting = false;
    job.blocked = false;
    job.blockedMessage = undefined;
    job.state = "waiting";
    this.pump();
  }

  remove(job: Job) {
    this.jobs = this.jobs.filter((j) => j !== job);
    this.onChange();
  }

  /** Forgets finished photos. */
  tidy() {
    this.jobs = this.jobs.filter((j) => j.state !== "done" && j.state !== "nothing" && !j.blocked);
  }

  private set(job: Job, state: JobState) {
    job.state = state;
    this.onChange();
  }

  private pump() {
    while (this.running < AT_ONCE) {
      const job = this.jobs.find((j) => j.state === "waiting");
      if (!job) break;
      this.running++;
      this.set(job, job.prepared ? "lifting" : "looking");
      void this.run(job).finally(() => {
        this.running--;
        this.pump();
      });
    }
    this.onChange();
  }

  private async run(job: Job) {
    try {
      if (job.prepared) {
        await this.onReady(job.prepared);
        return this.set(job, "done");
      }
      const photo = draw(job.photo, 0, 0, job.photo.width, job.photo.height, SEND_SIZE);
      const subjects = await lookAtPhoto(this.world, { photo: await jpeg(photo, 0.88), holiday: this.holiday(), artist: job.artist }).catch((err) => {
        if (isResting(err) || isBlocked(err)) throw err;
        console.warn("Look failed", err);
        return null;
      });
      if (!subjects) {
        const cutout = plainCutout(job.photo);
        if (!cutout) return this.set(job, "nothing");
        this.set(job, "lifting");
        const paper = asPaper(draw(job.photo, 0, 0, job.photo.width, job.photo.height, 512));
        await this.onReady({ cutout, rig: emptyRig(), identity: null, paper, artist: job.artist, friend: false });
        return this.set(job, "done");
      }
      if (subjects.length === 0) return this.set(job, "nothing");
      job.star = subjects[0]!;
      job.friends = subjects.length - 1;
      this.set(job, "lifting");
      // The star is what the child is waiting for; friends slip in behind it.
      let starIn: (ok: boolean) => void = () => {};
      const afterStar = new Promise<boolean>((r) => (starIn = r));
      const friends = subjects.slice(1).map(async (s) => {
        const n = await wakeUp(this.world, job, s);
        if (n && await afterStar) await this.onReady(n);
      });
      void Promise.allSettled(friends);
      let saved = false;
      try {
        const star = await wakeUp(this.world, job, job.star);
        if (!star) return this.set(job, "nothing");
        await this.onReady(star);
        saved = true;
      } finally {
        starIn(saved);
      }
      this.set(job, "done");
    } catch (err) {
      console.warn("Magic failed", err);
      job.resting = isResting(err);
      job.blocked = isBlocked(err);
      job.blockedMessage = job.blocked && err instanceof ApiError ? err.message : undefined;
      this.set(job, "failed");
    }
  }
}
