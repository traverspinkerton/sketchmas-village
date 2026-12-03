/** Tiny WebAudio synth: sleigh-bell sparkles, a pop, and a music-box tune. */

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

function ac(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = 0.5;
    master.connect(ctx.destination);
  }
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

function bell(freq: number, when: number, dur = 1.2, vol = 0.18) {
  const a = ac();
  const out = a.createGain();
  out.gain.setValueAtTime(0, when);
  out.gain.linearRampToValueAtTime(vol, when + 0.005);
  out.gain.exponentialRampToValueAtTime(0.0001, when + dur);
  out.connect(master!);
  for (const [mult, amp] of [[1, 1], [2.76, 0.35], [5.4, 0.15]] as const) {
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = "sine";
    o.frequency.value = freq * mult;
    g.gain.value = amp;
    o.connect(g).connect(out);
    o.start(when);
    o.stop(when + dur);
  }
}

export function sparkle() {
  const a = ac();
  const notes = [1568, 1976, 2349, 3136];
  notes.forEach((f, i) => bell(f, a.currentTime + i * 0.07, 0.8, 0.08));
  // Sleigh-bell shimmer: filtered noise bursts.
  const len = a.sampleRate * 0.6;
  const buf = a.createBuffer(1, len, a.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3) * (Math.sin(i / 900) > 0 ? 1 : 0.4);
  const src = a.createBufferSource();
  src.buffer = buf;
  const hp = a.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 6000;
  const g = a.createGain();
  g.gain.value = 0.12;
  src.connect(hp).connect(g).connect(master!);
  src.start();
}

export function pop() {
  const a = ac();
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = "triangle";
  o.frequency.setValueAtTime(420, a.currentTime);
  o.frequency.exponentialRampToValueAtTime(1100, a.currentTime + 0.12);
  g.gain.setValueAtTime(0.2, a.currentTime);
  g.gain.exponentialRampToValueAtTime(0.001, a.currentTime + 0.2);
  o.connect(g).connect(master!);
  o.start();
  o.stop(a.currentTime + 0.22);
}

export function shutter() {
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

export function startMusic(tune: string) {
  stopMusic();
  const notes = TUNES[tune] ?? TUNES.twinkle!;
  const beat = tune === "jingle" ? 0.28 : 0.42;
  const a = ac();
  let next = a.currentTime + 0.1;
  let i = 0;
  const schedule = () => {
    while (next < a.currentTime + 1.5) {
      const [midi, beats] = notes[i % notes.length]!;
      bell(440 * Math.pow(2, (midi - 69) / 12), next, Math.max(0.6, beats * beat * 2), 0.05);
      next += beats * beat;
      i++;
      if (i % notes.length === 0) next += beat * 4;
    }
  };
  schedule();
  musicTimer = window.setInterval(schedule, 400);
}

export function stopMusic() {
  if (musicTimer !== null) clearInterval(musicTimer);
  musicTimer = null;
}
