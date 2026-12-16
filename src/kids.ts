/**
 * Kid-friendly features for 5-year-olds (pre-readers / early readers):
 *  - GrownUpGate: parental check (a maths question; wrong guesses pause the choices)
 *    guarding settings, sharing, deleting drawings, and leaving the village.
 *  - Celebration: colorful confetti/sparkles overlay + cheer when a drawing arrives.
 *  - PenguinDance: joyful wave/dance animation for the penguin.
 *  - FriendFinder: gentle on-screen directional arrow + thumbnail pill to find drawings.
 *  - friendlyError: character-voiced error messages instead of technical jargon.
 */
import type * as THREE from "three";
import { cheer, oops, pop, tap, wiggleSound } from "./audio.ts";

const prefersReducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

const CLOSE_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/></svg>`;

// ---------------------------------------------------------------------------
// Grown-up Gate

interface MathProblem {
  a: number;
  b: number;
  answer: number;
  choices: number[];
}

function makeProblem(): MathProblem {
  // Addition with two numbers 4..9 (sum 8..18): easy for a parent, tricky for a 5-year-old.
  const a = 4 + Math.floor(Math.random() * 6);
  const b = 4 + Math.floor(Math.random() * 6);
  const answer = a + b;
  const set = new Set<number>([answer]);
  const offsets = [-3, -2, -1, 1, 2, 3, 4];
  while (set.size < 4) {
    const delta = offsets[Math.floor(Math.random() * offsets.length)]!;
    const candidate = answer + delta;
    if (candidate >= 5 && candidate <= 22) set.add(candidate);
  }
  const choices = [...set].sort(() => Math.random() - 0.5);
  return { a, b, answer, choices };
}

export class GrownUpGate {
  private el: HTMLElement;
  private card: HTMLElement;
  private reasonEl: HTMLElement;
  private questionEl: HTMLElement;
  private choicesEl: HTMLElement;
  private feedbackEl: HTMLElement;
  private closeBtn: HTMLButtonElement;

  private problem: MathProblem = makeProblem();
  private onCancel?: () => void;
  private onPass: (() => void) | null = null;
  private returnFocus: HTMLElement | null = null;
  /** Wrong guesses in this session; each one pauses the choices for longer so a child can't guess through. */
  private misses = 0;
  /** Choices stay disabled until this time, even if the gate is closed and reopened. */
  private lockedUntil = 0;
  private refreshTimer = 0;

  constructor() {
    const el = document.createElement("div");
    el.id = "grownup-gate";
    el.className = "gate-overlay";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-labelledby", "gate-title");
    el.setAttribute("aria-describedby", "gate-reason");
    el.innerHTML = `
      <div class="gate-card">
        <button id="gate-close" type="button" class="close kid-close" aria-label="Close grown-up check">${CLOSE_SVG}</button>
        <div class="gate-badge" aria-hidden="true">🧑‍🤝‍🧑</div>
        <h3 id="gate-title">Grown-ups only!</h3>
        <p id="gate-reason" class="gate-reason">Ask a grown-up to help with this.</p>
        <div class="gate-math">
          <p id="gate-question" class="gate-question" aria-live="polite"></p>
          <div id="gate-choices" class="gate-choices" role="group" aria-label="Answer choices"></div>
          <p id="gate-feedback" class="gate-feedback" role="status" aria-live="polite"></p>
        </div>
      </div>
    `;
    document.body.append(el);
    this.el = el;
    this.card = el.querySelector(".gate-card")!;
    this.reasonEl = el.querySelector("#gate-reason")!;
    this.questionEl = el.querySelector("#gate-question")!;
    this.choicesEl = el.querySelector("#gate-choices")!;
    this.feedbackEl = el.querySelector("#gate-feedback")!;
    this.closeBtn = el.querySelector("#gate-close")!;

    this.closeBtn.onclick = () => {
      tap();
      this.close();
    };
    el.addEventListener("click", (e) => {
      if (e.target === el) {
        tap();
        this.close();
      }
    });
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.isOpen) this.close();
    });
  }

  get isOpen(): boolean {
    return this.el.classList.contains("open");
  }

  /**
   * Opens the parental check before running a grown-up action.
   * The action only executes after the maths question is answered correctly.
   */
  require(reason: string, onPass: () => void, onCancel?: () => void): void {
    this.onCancel = onCancel;
    this.returnFocus = document.activeElement as HTMLElement | null;
    this.onPass = onPass;
    this.reasonEl.textContent = `Grown-ups, answer this to ${reason}.`;
    this.feedbackEl.textContent = "";
    this.renderNewProblem();
    this.el.classList.add("open");
    this.closeBtn.focus();
  }

  close(): void {
    clearTimeout(this.refreshTimer);
    this.el.classList.remove("open");
    this.onPass = null;
    this.returnFocus?.focus?.();
    this.onCancel?.();
    this.onCancel = undefined;
  }

  private pass(): void {
    this.misses = 0;
    const fn = this.onPass;
    this.onCancel = undefined;
    this.onPass = null;
    pop();
    clearTimeout(this.refreshTimer);
    this.el.classList.remove("open");
    fn?.();
  }

  private renderNewProblem(): void {
    this.problem = makeProblem();
    const { a, b, answer, choices } = this.problem;
    this.questionEl.textContent = `What is ${a} + ${b}?`;
    this.el.dataset.answer = String(answer);
    this.choicesEl.replaceChildren(
      ...choices.map((val) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "gate-choice";
        btn.textContent = String(val);
        btn.dataset.choice = String(val);
        btn.setAttribute("aria-label", `Answer ${val}`);
        btn.onclick = () => this.choose(val, btn);
        return btn;
      }),
    );
    const wait = this.lockedUntil - Date.now();
    if (wait > 0) {
      this.choicesEl.querySelectorAll<HTMLButtonElement>("button").forEach((b) => (b.disabled = true));
      this.feedbackEl.textContent = "Ask a grown-up to help.";
      clearTimeout(this.refreshTimer);
      this.refreshTimer = window.setTimeout(() => {
        if (this.isOpen) {
          this.feedbackEl.textContent = "";
          this.renderNewProblem();
        }
      }, wait);
    }
  }

  private choose(val: number, btn: HTMLButtonElement): void {
    if (val === this.problem.answer) {
      this.pass();
      return;
    }
    oops();
    btn.classList.add("wrong");
    this.feedbackEl.textContent = "Not quite! Ask a grown-up to help.";
    if (!prefersReducedMotion()) {
      this.card.classList.remove("shake");
      void this.card.offsetWidth;
      this.card.classList.add("shake");
    }
    clearTimeout(this.refreshTimer);
    // Lock all choices for a while (5s, then 10s, 20s… up to a minute) so guessing is slow and boring.
    this.misses++;
    const waitMs = Math.min(60_000, 5000 * 2 ** (this.misses - 1));
    this.lockedUntil = Date.now() + waitMs;
    this.choicesEl.querySelectorAll<HTMLButtonElement>("button").forEach((b) => (b.disabled = true));
    this.refreshTimer = window.setTimeout(() => {
      if (this.isOpen) {
        this.feedbackEl.textContent = "";
        this.renderNewProblem();
      }
    }, waitMs);
  }
}

// ---------------------------------------------------------------------------
// Celebration (confetti + sparkles + cheerful banner)

interface ConfettiPiece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  vr: number;
  color: string;
  shape: "rect" | "circle" | "star";
  life: number;
  maxLife: number;
}

const CONFETTI_COLORS = ["#e63946", "#ffd54a", "#2f7d5b", "#4cc9f0", "#ff8fab", "#c77dff", "#ff9f1c"];

const UNIT_STAR_PATH: Path2D | null = (() => {
  if (typeof Path2D === "undefined") return null;
  const p = new Path2D();
  const spikes = 5, outer = 0.65, inner = 0.3;
  let rot = -Math.PI / 2;
  const step = Math.PI / spikes;
  p.moveTo(0, -outer);
  for (let i = 0; i < spikes; i++) {
    p.lineTo(Math.cos(rot) * outer, Math.sin(rot) * outer);
    rot += step;
    p.lineTo(Math.cos(rot) * inner, Math.sin(rot) * inner);
    rot += step;
  }
  p.closePath();
  return p;
})();

export class Celebration {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private banner: HTMLElement;
  private pieces: ConfettiPiece[] = [];
  private raf = 0;
  private lastT = 0;
  private bannerTimer = 0;
  private w = 0;
  private h = 0;

  constructor() {
    const canvas = document.createElement("canvas");
    canvas.id = "confetti-canvas";
    canvas.className = "confetti-canvas";
    canvas.width = 0;
    canvas.height = 0;
    canvas.setAttribute("aria-hidden", "true");

    const banner = document.createElement("div");
    banner.id = "celebrate-banner";
    banner.className = "celebrate-banner";
    banner.setAttribute("role", "status");
    banner.setAttribute("aria-live", "polite");

    document.body.append(canvas, banner);
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    this.banner = banner;
  }

  trigger(name: string, opts?: { artist?: string }): void {
    cheer();

    const by = opts?.artist ? ` <small>by ${esc(opts.artist)}</small>` : "";
    this.banner.innerHTML = `<span class="celebrate-icon" aria-hidden="true">🎉</span><span class="celebrate-text">Yay! Meet <b>${esc(name)}</b>!${by}</span><span class="celebrate-icon" aria-hidden="true">✨</span>`;
    this.banner.classList.add("show");
    clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => this.banner.classList.remove("show"), 3800);

    if (prefersReducedMotion()) return;
    this.spawnBurst();
  }

  private spawnBurst(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.w = w;
    this.h = h;
    // Confetti is fast-moving particles: DPR 1 cuts backing store & fill cost 4x on retina.
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);

    const shapes: Array<ConfettiPiece["shape"]> = ["rect", "circle", "star"];
    for (let i = 0; i < 84; i++) {
      const fromTop = i < 48;
      const angle = fromTop ? Math.PI * 0.2 + Math.random() * Math.PI * 0.6 : Math.random() * Math.PI * 2;
      const speed = fromTop ? 140 + Math.random() * 260 : 180 + Math.random() * 320;
      const maxLife = 1.9 + Math.random() * 1.1;
      this.pieces.push({
        x: fromTop ? Math.random() * w : w * 0.5 + (Math.random() - 0.5) * 80,
        y: fromTop ? -12 - Math.random() * 40 : h * 0.36 + (Math.random() - 0.5) * 40,
        vx: Math.cos(angle) * speed * (fromTop ? 0.5 : 1),
        vy: fromTop ? Math.abs(Math.sin(angle)) * speed * 0.6 : Math.sin(angle) * speed - 180,
        size: 7 + Math.random() * 8,
        rot: Math.random() * Math.PI * 2,
        vr: (Math.random() - 0.5) * 9,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length]!,
        shape: shapes[i % shapes.length]!,
        life: maxLife,
        maxLife,
      });
    }

    if (!this.raf) {
      this.lastT = performance.now();
      this.raf = requestAnimationFrame(this.tick);
    }
  }

  private tick = (now: number) => {
    if (document.hidden) {
      this.pieces.length = 0;
      this.canvas.width = 0;
      this.canvas.height = 0;
      this.raf = 0;
      return;
    }
    const dt = Math.min(0.05, (now - this.lastT) / 1000);
    this.lastT = now;
    const w = this.w;
    const h = this.h;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const p = this.pieces[i]!;
      p.life -= dt;
      if (p.life <= 0 || p.y > h + 40) {
        this.pieces.splice(i, 1);
        continue;
      }
      p.vy += 420 * dt;
      p.vx *= 1 - Math.min(0.4, dt * 0.6);
      p.x += p.vx * dt + Math.sin(now * 0.006 + i) * 18 * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;

      const alpha = Math.min(1, p.life / 0.5);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      if (p.shape === "circle") {
        ctx.beginPath();
        ctx.arc(0, 0, p.size * 0.45, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.shape === "star") {
        if (UNIT_STAR_PATH) {
          ctx.scale(p.size, p.size);
          ctx.fill(UNIT_STAR_PATH);
        } else {
          drawStar(ctx, 5, p.size * 0.65, p.size * 0.3);
          ctx.fill();
        }
      } else {
        ctx.fillRect(-p.size * 0.5, -p.size * 0.32, p.size, p.size * 0.64);
      }
      ctx.restore();
    }

    if (this.pieces.length > 0) {
      this.raf = requestAnimationFrame(this.tick);
    } else {
      // Release backing buffer memory when idle.
      this.canvas.width = 0;
      this.canvas.height = 0;
      this.raf = 0;
    }
  };
}

function drawStar(ctx: CanvasRenderingContext2D, spikes: number, outer: number, inner: number) {
  let rot = -Math.PI / 2;
  const step = Math.PI / spikes;
  ctx.beginPath();
  ctx.moveTo(0, -outer);
  for (let i = 0; i < spikes; i++) {
    ctx.lineTo(Math.cos(rot) * outer, Math.sin(rot) * outer);
    rot += step;
    ctx.lineTo(Math.cos(rot) * inner, Math.sin(rot) * inner);
    rot += step;
  }
  ctx.closePath();
}

// ---------------------------------------------------------------------------
// Penguin Dance / Wave (overlays cleanly onto player.penguin without editing player.ts)

export class PenguinDance {
  private timer = 0;
  private readonly duration = 1.7;

  get active(): boolean {
    return this.timer > 0;
  }

  trigger(withSound = true): void {
    this.timer = this.duration;
    if (withSound) wiggleSound();
  }

  apply(
    penguin: { root: THREE.Group; body: THREE.Group; flippers: THREE.Mesh[]; feet: THREE.Mesh[] },
    t: number,
    dt: number,
  ): void {
    if (this.timer <= 0) return;
    this.timer = Math.max(0, this.timer - dt);
    const k = 1 - this.timer / this.duration;
    const env = Math.sin(k * Math.PI);
    const wave = Math.sin(t * 20);
    penguin.body.rotation.z += wave * 0.26 * env;
    const bounce = Math.abs(Math.sin(t * 14)) * 0.18 * env;
    penguin.body.position.y += bounce;
    for (const foot of penguin.feet) foot.position.y += bounce;
    penguin.flippers[0]!.rotation.z = -0.30 - (1.45 + wave * 0.45) * env;
    penguin.flippers[1]!.rotation.z = 0.30 + (1.45 - wave * 0.45) * env;
    penguin.flippers[0]!.rotation.x = 0;
    penguin.flippers[1]!.rotation.x = 0;
  }
}

// ---------------------------------------------------------------------------
// Find Your Friends on-screen compass pill

export interface FriendTarget {
  id: string;
  name: string;
  imgSrc: string;
}

export class FriendFinder {
  private btn: HTMLButtonElement;
  private img: HTMLImageElement;
  private label: HTMLElement;
  private arrow: HTMLElement;
  private target: FriendTarget | null = null;
  private lastNear: boolean | null = null;
  private lastAngleBucket = NaN;

  constructor(onTap: (id: string) => void) {
    const btn = document.createElement("button");
    btn.id = "friend-finder";
    btn.type = "button";
    btn.className = "friend-finder";
    btn.hidden = true;
    btn.setAttribute("aria-label", "Take me to my drawing");
    btn.innerHTML = `
      <span class="ff-thumb"><img alt="" /></span>
      <span class="ff-text">
        <small>Find friend</small>
        <b class="ff-name"></b>
      </span>
      <span class="ff-arrow" aria-hidden="true">
        <svg viewBox="0 0 24 24"><path d="M12 3l7 10h-4.5v8h-5v-8H5z" fill="currentColor"/></svg>
      </span>
    `;
    btn.onclick = () => {
      if (!this.target) return;
      tap();
      onTap(this.target.id);
    };
    document.body.append(btn);
    this.btn = btn;
    this.img = btn.querySelector("img")!;
    this.label = btn.querySelector(".ff-name")!;
    this.arrow = btn.querySelector(".ff-arrow")!;
  }

  setTarget(target: FriendTarget | null): void {
    this.target = target;
    if (!target) {
      this.btn.hidden = true;
      return;
    }
    this.btn.hidden = false;
    if (this.img.src !== target.imgSrc) this.img.src = target.imgSrc;
    this.label.textContent = target.name;
    this.btn.setAttribute("aria-label", `Take me to ${target.name}`);
  }

  get targetId(): string | null {
    return this.target?.id ?? null;
  }

  /** Rotates the arrow to point toward the target drawing relative to the camera's forward heading. */
  update(playerPos: { x: number; z: number }, cameraYaw: number, targetPos: { x: number; z: number } | null): void {
    if (!this.target || !targetPos) return;
    const dx = targetPos.x - playerPos.x;
    const dz = targetPos.z - playerPos.z;
    const distSq = dx * dx + dz * dz;
    const near = distSq < 5.5 * 5.5;
    if (near !== this.lastNear) {
      this.lastNear = near;
      this.btn.classList.toggle("is-near", near);
    }
    if (distSq < 0.04) return;
    // Camera forward in XZ is (-sin(yaw), -cos(yaw)); right is (cos(yaw), -sin(yaw)).
    const sinY = Math.sin(cameraYaw);
    const cosY = Math.cos(cameraYaw);
    const forwardDot = -dx * sinY - dz * cosY;
    const rightDot = dx * cosY - dz * sinY;
    const screenAngleRad = Math.atan2(rightDot, forwardDot);
    const bucket = Math.round(screenAngleRad * 200);
    if (bucket !== this.lastAngleBucket) {
      this.lastAngleBucket = bucket;
      this.arrow.style.transform = `rotate(${(bucket / 200).toFixed(3)}rad)`;
    }
  }
}

// ---------------------------------------------------------------------------
// Friendly character-voiced errors

export function friendlyError(err: unknown, fallback = "🐧 Oops! The penguin tripped over a snowball. Let's try again!"): string {
  if (!(err instanceof Error)) return fallback;
  const code = "code" in err ? (err as { code?: unknown }).code : undefined;
  const msg = err.message || "";
  if (code === "MODERATION_BLOCKED" || code === "MODERATION_UNAVAILABLE") {
    return msg ? `🐧 ${msg}` : fallback;
  }
  if (/password/i.test(msg)) return "🔒 Hmm, that password didn't match. Ask a grown-up to check it!";
  if (/network|failed to fetch|load failed|timeout/i.test(msg)) {
    return "🐧 Oops! The village is playing hide-and-seek. Let's tap Try again!";
  }
  if (/too large|max|size/i.test(msg)) {
    return "🖼️ That photo is super big! Let's try another photo.";
  }
  if (/500|502|503|504|upload failed|could not/i.test(msg)) {
    return "🐧 Oh no, the magic wand wiggled! Your drawing is safe right here — tap Try again!";
  }
  return msg.length > 0 && msg.length < 110 ? `🐧 ${msg}` : fallback;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
