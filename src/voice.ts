/**
 * Optional friendly spoken prompts and character greetings via the Web Speech API
 * (speechSynthesis) for pre-readers / 5-year-olds, with mute persistence and rate limiting.
 */

const STORAGE_KEY = "kids-voice";

let voiceEnabled = loadPreference();
let lastSpokenAt = 0;
const lastCreatureSpokenAt = new Map<string, number>();

function loadPreference(): boolean {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v === "off") return false;
    if (v === "on") return true;
  } catch {}
  return true;
}

function supported(): boolean {
  return (
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof window.speechSynthesis?.speak === "function" &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

export function isVoiceSupported(): boolean {
  return supported();
}

export function isVoiceOn(): boolean {
  return voiceEnabled;
}

export function setVoiceOn(on: boolean): void {
  voiceEnabled = on;
  try {
    localStorage.setItem(STORAGE_KEY, on ? "on" : "off");
  } catch {}
  if (!on) stopSpeaking();
}

export function stopSpeaking(): void {
  if (!supported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {}
}

function pickFriendlyVoice(): SpeechSynthesisVoice | null {
  if (!supported()) return null;
  try {
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return null;
    const preferred = [
      /samantha/i,
      /karen/i,
      /moira/i,
      /tessa/i,
      /google us english/i,
      /google uk english female/i,
      /aria|jenny|zira/i,
    ];
    for (const re of preferred) {
      const hit = voices.find((v) => re.test(v.name) && /^en/i.test(v.lang));
      if (hit) return hit;
    }
    return voices.find((v) => /^en/i.test(v.lang)) ?? voices[0] ?? null;
  } catch {
    return null;
  }
}

export function speak(
  text: string,
  opts: { interrupt?: boolean; rate?: number; pitch?: number; minGapMs?: number } = {},
): void {
  if (!voiceEnabled || !supported() || document.hidden) return;
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return;

  const now = performance.now();
  const minGap = opts.minGapMs ?? 400;
  if (now - lastSpokenAt < minGap) return;
  lastSpokenAt = now;

  try {
    const synth = window.speechSynthesis;
    if (opts.interrupt !== false) synth.cancel();
    const utter = new SpeechSynthesisUtterance(clean);
    const voice = pickFriendlyVoice();
    if (voice) utter.voice = voice;
    utter.lang = voice?.lang || "en-US";
    utter.rate = opts.rate ?? 0.96;
    utter.pitch = opts.pitch ?? 1.12;
    utter.volume = 0.92;
    synth.speak(utter);
  } catch {}
}

/**
 * Speaks a character's greeting aloud when tapped or approached, rate-limited so
 * characters never talk over each other or spam.
 */
export function speakGreeting(
  id: string,
  name: string,
  greeting: string,
  opts: { tapped?: boolean } = {},
): void {
  if (!voiceEnabled || !supported() || document.hidden) return;
  const now = performance.now();
  const globalCooldown = opts.tapped ? 1400 : 4500;
  const perCreatureCooldown = opts.tapped ? 2500 : 12000;
  if (now - lastSpokenAt < globalCooldown) return;
  const lastForThis = lastCreatureSpokenAt.get(id) ?? -1e9;
  if (now - lastForThis < perCreatureCooldown) return;

  lastCreatureSpokenAt.set(id, now);
  const g = greeting.trim();
  if (!g) return;
  const saysName = g.toLowerCase().includes(name.toLowerCase());
  const line = saysName ? g : `${name} says: ${g}`;
  speak(line, { interrupt: true, pitch: 1.18, rate: 0.98, minGapMs: 0 });
}
