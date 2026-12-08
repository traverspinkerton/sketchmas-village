/** Tiny WebAudio synth: sleigh-bell sparkles, a pop, and a music-box tune. */

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let shimmerBuf: AudioBuffer | null = null;
let visibilityBound = false;

function ac(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = 0.5;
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
          if (musicTimer === null) musicTimer = window.setInterval(musicSchedule, 400);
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

function bell(freq: number, when: number, dur = 1.2, vol = 0.18) {
  const a = ac();
  const out = a.createGain();
  out.gain.setValueAtTime(0, when);
  out.gain.linearRampToValueAtTime(vol, when + 0.005);
  out.gain.exponentialRampToValueAtTime(0.0001, when + dur);
  out.connect(master!);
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

// Public-domain melodies, as [MIDI note, beats].
const TUNES: Record<string, Array<[number, number]>> = {
  // "Jingle Bells" chorus (James Lord Pierpont, 1857)
  jingle: [
    [76, 1], [76, 1], [76, 2], [76, 1], [76, 1], [76, 2], [76, 1], [79, 1], [72, 1.5], [74, 0.5], [76, 4],
    [77, 1], [77, 1], [77, 1.5], [77, 0.5], [77, 1], [76, 1], [76, 1], [76, 0.5], [76, 0.5], [76, 1], [74, 1], [74, 1], [76, 1], [74, 2], [79, 2],
    [76, 1], [76, 1], [76, 2], [76, 1], [76, 1], [76, 2], [76, 1], [79, 1], [72, 1.5], [74, 0.5], [76, 4],
    [77, 1], [77, 1], [77, 1.5], [77, 0.5], [77, 1], [76, 1], [76, 1], [76, 0.5], [76, 0.5], [79, 1], [79, 1], [77, 1], [74, 1], [72, 4],
  ],
  // "Twinkle Twinkle Little Star" (traditional)
  twinkle: [
    [72, 1], [72, 1], [79, 1], [79, 1], [81, 1], [81, 1], [79, 2], [77, 1], [77, 1], [76, 1], [76, 1], [74, 1], [74, 1], [72, 2],
    [79, 1], [79, 1], [77, 1], [77, 1], [76, 1], [76, 1], [74, 2], [79, 1], [79, 1], [77, 1], [77, 1], [76, 1], [76, 1], [74, 2],
  ],
  // A gentle minor-key wander for Halloween
  spooky: [
    [69, 1], [72, 1], [76, 1], [75, 2], [72, 1], [69, 2], [68, 1], [71, 1], [74, 1], [73, 2], [71, 1], [68, 2],
    [69, 1], [72, 1], [76, 1], [81, 2], [79, 1], [76, 2], [74, 1], [72, 1], [71, 1], [69, 4],
  ],
};

let musicTimer: number | null = null;
let musicSchedule: (() => void) | null = null;

export function startMusic(tune: string) {
  stopMusic();
  const notes = TUNES[tune] ?? TUNES.twinkle!;
  const beat = tune === "jingle" ? 0.28 : 0.42;
  const a = ac();
  let next = a.currentTime + 0.1;
  let i = 0;
  const schedule = () => {
    if (document.hidden || a.state !== "running") return;
    if (next < a.currentTime) next = a.currentTime + 0.05;
    while (next < a.currentTime + 1.5) {
      const [midi, beats] = notes[i % notes.length]!;
      bell(440 * Math.pow(2, (midi - 69) / 12), next, Math.max(0.6, beats * beat * 2), 0.05);
      next += beats * beat;
      i++;
      if (i % notes.length === 0) next += beat * 4;
    }
  };
  musicSchedule = schedule;
  if (!document.hidden) {
    schedule();
    musicTimer = window.setInterval(schedule, 400);
  }
}

export function stopMusic() {
  musicSchedule = null;
  if (musicTimer !== null) clearInterval(musicTimer);
  musicTimer = null;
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
