/** Tiny WebAudio synth: sleigh-bell sparkles, a pop, and a music-box tune. */

export let effectsOn = true;
try { effectsOn = localStorage.getItem("village-effects") !== "off"; } catch {}

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let shimmerBuf: AudioBuffer | null = null;
let visibilityBound = false;

function ac(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = effectsOn ? 0.5 : 0;
    master.connect(ctx.destination);
    if (!visibilityBound && typeof document !== "undefined") {
      visibilityBound = true;
      document.addEventListener("visibilitychange", () => {
        if (!ctx) return;
        if (document.hidden) {
          if (musicTimer !== null) {
            clearInterval(musicTimer);
            musicTimer = null;
          }
          if (ctx.state === "running") void ctx.suspend();
        } else if (musicSchedule) {
          if (ctx.state === "suspended") void ctx.resume();
          musicSchedule();
          if (musicTimer === null) musicTimer = window.setInterval(musicSchedule, 240);
        }
      });
    }
  }
  if (!document.hidden && ctx.state === "suspended") void ctx.resume();
  return ctx;
}

function getShimmerBuffer(a: AudioContext): AudioBuffer {
  if (shimmerBuf && shimmerBuf.sampleRate === a.sampleRate) return shimmerBuf;
  const len = Math.floor(a.sampleRate * 0.6);
  const buf = a.createBuffer(1, len, a.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) {
    const env = 1 - i / len;
    data[i] = (Math.random() * 2 - 1) * env * env * env * (Math.sin(i / 900) > 0 ? 1 : 0.4);
  }
  shimmerBuf = buf;
  return buf;
}

function bell(freq: number, when: number, dur = 1.2, vol = 0.18, bus = master!) {
  const a = ac();
  const out = a.createGain();
  out.gain.setValueAtTime(0, when);
  out.gain.linearRampToValueAtTime(vol, when + 0.005);
  out.gain.exponentialRampToValueAtTime(0.0001, when + dur);
  out.connect(bus);
  const partials = [[1, 1], [2.76, 0.35], [5.4, 0.15]] as const;
  for (let i = 0; i < partials.length; i++) {
    const [mult, amp] = partials[i]!;
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = "sine";
    o.frequency.value = freq * mult;
    g.gain.value = amp;
    o.connect(g).connect(out);
    if (i === 0) o.onended = () => out.disconnect();
    o.start(when);
    o.stop(when + dur);
  }
}

export function sparkle() {
  if (document.hidden) return;
  const a = ac();
  const now = a.currentTime;
  const notes = [1568, 1976, 2349, 3136];
  for (let i = 0; i < notes.length; i++) bell(notes[i]!, now + i * 0.07, 0.8, 0.08);
  // Sleigh-bell shimmer: cached filtered noise burst.
  const src = a.createBufferSource();
  src.buffer = getShimmerBuffer(a);
  const hp = a.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 6000;
  const g = a.createGain();
  g.gain.value = 0.12;
  src.connect(hp).connect(g).connect(master!);
  src.onended = () => g.disconnect();
  src.start();
}

export function pop() {
  if (document.hidden) return;
  const a = ac();
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = "triangle";
  o.frequency.setValueAtTime(420, a.currentTime);
  o.frequency.exponentialRampToValueAtTime(1100, a.currentTime + 0.12);
  g.gain.setValueAtTime(0.2, a.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 0.2);
  o.connect(g).connect(master!);
  o.onended = () => g.disconnect();
  o.start();
  o.stop(a.currentTime + 0.22);
}

export function shutter() {
  if (document.hidden) return;
  const a = ac();
  bell(880, a.currentTime, 0.25, 0.08);
  bell(1320, a.currentTime + 0.06, 0.3, 0.06);
}

// "Pencil Parade", an eight-bar call and answer for celesta and plucked strings.
// Each row is a bar, in eighth notes. The second pass adds a little counterpoint.
const melody = [
  [76, 0, 79, 81, 0, 79, 76, 0], [74, 0, 71, 0, 67, 0, 0, 0],
  [69, 72, 76, 0, 79, 0, 76, 72], [77, 0, 76, 0, 72, 0, 0, 0],
  [76, 0, 79, 81, 0, 84, 83, 79], [81, 0, 77, 0, 76, 74, 72, 0],
  [71, 0, 74, 0, 79, 77, 74, 71], [72, 0, 0, 0, 0, 0, 67, 0],
];
const roots = [48, 43, 45, 41, 48, 41, 43, 48];
const hz = (note: number) => 440 * Math.pow(2, (note - 69) / 12);
let musicTimer: number | null = null;
let musicSchedule: (() => void) | null = null;
let score: GainNode | null = null;
let stride = 0;

export function setStride(speed: number) {
  stride = Math.min(1, speed / 6);
}

function pluck(a: AudioContext, bus: GainNode, note: number, time: number, duration: number, volume: number) {
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = "triangle";
  osc.frequency.value = hz(note);
  gain.gain.setValueAtTime(0, time);
  gain.gain.linearRampToValueAtTime(volume, time + 0.014);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);
  osc.connect(gain).connect(bus);
  osc.onended = () => gain.disconnect();
  osc.start(time);
  osc.stop(time + duration);
}

export function startMusic(tune: string) {
  stopMusic();
  const a = ac();
  const bus = score = a.createGain();
  bus.connect(a.destination);
  bus.gain.setValueAtTime(0, a.currentTime);
  bus.gain.linearRampToValueAtTime(0.42, a.currentTime + 0.45);
  const minor = tune === "spooky";
  const beat = tune === "jingle" ? 0.266 : minor ? 0.34 : 0.303;
  const shift = (n: number) => minor && [4, 9, 11].includes(n % 12) ? n - 1 : n;
  let next = a.currentTime + 0.05;
  let i = 0;
  const schedule = () => {
    if (document.hidden || a.state !== "running") return;
    if (next < a.currentTime) next = a.currentTime + 0.03;
    while (next < a.currentTime + 0.65) {
      const bar = Math.floor(i / 8) % 8;
      const beatInBar = i % 8;
      const root = shift(roots[bar]!);
      const answer = i % 128 >= 64;
      const note = melody[bar]![beatInBar]!;
      const at = next + (i % 2 ? beat * 0.09 : 0);
      if (beatInBar === 0 || beatInBar === 4) {
        pluck(a, bus, root + (beatInBar ? 7 : 0), at, 0.9, 0.105);
      } else if (i % 2 === 0) {
        pluck(a, bus, root + 12, at, 0.44, 0.045);
        pluck(a, bus, root + 19, at, 0.32, 0.03);
      }
      if (note) bell(hz(shift(note)), at, 1.15, 0.059, bus);
      if (answer && !note) pluck(a, bus, root + 24 + (i % 2 ? 7 : 0), at, 0.5, 0.045);
      if (stride > 0 && i % 2) pluck(a, bus, root + 19, at, 0.13, 0.056 * stride);
      next += beat;
      i++;
    }
  };
  musicSchedule = schedule;
  if (!document.hidden) {
    schedule();
    musicTimer = window.setInterval(schedule, 240);
  }
}

export function stopMusic() {
  musicSchedule = null;
  if (musicTimer !== null) clearInterval(musicTimer);
  musicTimer = null;
  const old = score;
  if (old && ctx) {
    old.gain.cancelScheduledValues(ctx.currentTime);
    old.gain.setValueAtTime(old.gain.value, ctx.currentTime);
    old.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.12);
    window.setTimeout(() => old.disconnect(), 180);
  }
  score = null;
}

export function setEffects(on: boolean) {
  effectsOn = on;
  if (ctx && master) master.gain.setTargetAtTime(on ? 0.5 : 0, ctx.currentTime, 0.015);
  try { localStorage.setItem("village-effects", on ? "on" : "off"); } catch {}
}

// Surface sounds share a short noise buffer. No random noise generation in the render loop.
let noise: AudioBuffer | undefined;
export function footfall(surface: "snow" | "grass" | "ice" | "path", landing = false) {
  if (!effectsOn || document.hidden || !ctx || ctx.state !== "running") return;
  const a = ctx;
  if (!noise) {
    noise = a.createBuffer(1, Math.round(a.sampleRate * 0.22), a.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  const now = a.currentTime;
  const src = a.createBufferSource();
  src.buffer = noise;
  const filter = a.createBiquadFilter();
  filter.type = "bandpass";
  const freq = { snow: 1900, grass: 3400, ice: 4800, path: 720 }[surface];
  filter.frequency.setValueAtTime(freq * (0.9 + 0.2 * Math.random()), now);
  filter.frequency.exponentialRampToValueAtTime(freq * 0.36, now + 0.1);
  const g = a.createGain();
  g.gain.setValueAtTime(landing ? 0.19 : 0.072, now);
  g.gain.exponentialRampToValueAtTime(0.0001, now + (landing ? 0.21 : 0.11));
  src.connect(filter).connect(g).connect(master!);
  src.onended = () => g.disconnect();
  src.start();
  if (surface === "ice" || landing) pluck(a, master!, surface === "ice" ? 83 : 47, now, 0.19, 0.048);
}

export function starChime(index: number) {
  if (!effectsOn || document.hidden) return;
  const a = ac();
  const pitch = [60, 64, 67, 69, 72][index] ?? 72;
  for (const [i, offset] of [0, 7, 12].entries()) bell(hz(pitch + offset), a.currentTime + i * 0.085, 0.8, 0.13);
}

// ---------------------------------------------------------------------------
// [kids] Gentle kid-friendly UI & celebration sound effects

/** Soft wooden marimba tap for every kid button press. */
export function tap() {
  if (document.hidden) return;
  try {
    const a = ac();
    const now = a.currentTime;
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(520, now);
    o.frequency.exponentialRampToValueAtTime(740, now + 0.06);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.14, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0008, now + 0.11);
    o.connect(g).connect(master!);
    o.onended = () => g.disconnect();
    o.start(now);
    o.stop(now + 0.12);
  } catch {}
}

/** Playful springy boing when the penguin jumps. */
export function boing() {
  if (document.hidden) return;
  try {
    const a = ac();
    const now = a.currentTime;
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(260, now);
    o.frequency.exponentialRampToValueAtTime(640, now + 0.14);
    o.frequency.exponentialRampToValueAtTime(520, now + 0.22);
    g.gain.setValueAtTime(0.16, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    o.connect(g).connect(master!);
    o.onended = () => g.disconnect();
    o.start(now);
    o.stop(now + 0.25);
  } catch {}
}

/** Silly happy three-note wiggle for penguin dance & wave. */
export function wiggleSound() {
  if (document.hidden) return;
  try {
    const a = ac();
    const now = a.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i < notes.length; i++) {
      bell(notes[i]!, now + i * 0.075, 0.35, 0.09);
    }
  } catch {}
}

/** Celebratory rising fanfare + bell shimmer when a drawing comes to life. */
export function cheer() {
  if (document.hidden) return;
  try {
    const a = ac();
    const now = a.currentTime;
    const fanfare = [523.25, 659.25, 783.99, 1046.5, 1318.5];
    for (let i = 0; i < fanfare.length; i++) {
      bell(fanfare[i]!, now + i * 0.085, 0.85, 0.11);
    }
    // Bright top chord sparkle
    bell(1567.98, now + 0.42, 1.1, 0.09);
    bell(2093.0, now + 0.46, 1.1, 0.07);
    const src = a.createBufferSource();
    src.buffer = getShimmerBuffer(a);
    const hp = a.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 5500;
    const g = a.createGain();
    g.gain.value = 0.14;
    src.connect(hp).connect(g).connect(master!);
    src.onended = () => g.disconnect();
    src.start(now + 0.2);
  } catch {}
}

/** Happy little made-up language: big creatures rumble, tiny ones squeak. */
export function babble(size: number, seed: number) {
  if (document.hidden) return;
  try {
    const a = ac();
    const base = Math.max(150, Math.min(620, 560 / Math.pow(Math.max(0.6, size), 0.75))) * (0.9 + (seed % 1) * 0.25);
    let at = a.currentTime + 0.05;
    const syllables = 4 + Math.floor((seed * 7) % 3);
    for (let i = 0; i < syllables; i++) {
      const len = 0.085 + ((seed * (i + 3) * 1.7) % 1) * 0.07;
      const pitch = base * (1 + (((seed * (i + 1) * 3.1) % 1) - 0.45) * 0.5) * (i === syllables - 1 ? 1.2 : 1);
      const o = a.createOscillator();
      const mouth = a.createBiquadFilter();
      const g = a.createGain();
      o.type = "sawtooth";
      o.frequency.setValueAtTime(pitch, at);
      o.frequency.linearRampToValueAtTime(pitch * 1.12, at + len);
      mouth.type = "bandpass";
      mouth.Q.value = 2.2;
      mouth.frequency.setValueAtTime(pitch * 2, at);
      mouth.frequency.linearRampToValueAtTime(pitch * 3.6, at + len * 0.5);
      mouth.frequency.linearRampToValueAtTime(pitch * 1.8, at + len);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.linearRampToValueAtTime(0.11, at + len * 0.25);
      g.gain.exponentialRampToValueAtTime(0.001, at + len);
      o.connect(mouth).connect(g).connect(master!);
      o.onended = () => g.disconnect();
      o.start(at);
      o.stop(at + len + 0.02);
      at += len + 0.035;
    }
  } catch {}
}

/** Gentle, friendly two-note "oops" (never harsh). */
export function oops() {
  if (document.hidden) return;
  try {
    const a = ac();
    const now = a.currentTime;
    const notes = [440, 349.23];
    for (let i = 0; i < notes.length; i++) {
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = "triangle";
      o.frequency.setValueAtTime(notes[i]!, now + i * 0.11);
      g.gain.setValueAtTime(0.1, now + i * 0.11);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.11 + 0.16);
      o.connect(g).connect(master!);
      o.onended = () => g.disconnect();
      o.start(now + i * 0.11);
      o.stop(now + i * 0.11 + 0.17);
    }
  } catch {}
}
// [/kids]
