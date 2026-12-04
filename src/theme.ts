import {
  HEX_COLOR_RE,
  THEME_IDS,
  type ParticleKind,
  type ThemeId,
  type ThemeSettings,
} from "./shared.ts";

export { THEME_IDS, type ParticleKind, type ThemeId, type ThemeSettings };

/**
 * Village themes. Each village stores its chosen preset and optional colour /
 * particle overrides (defaulting to Christmas). `?theme=` remains a preview
 * override in the URL.
 */
export interface Theme {
  id: ThemeId;
  /** Short display name for theme picker cards. */
  label: string;
  /** Used in AI prompts ("a cozy Christmas village"). */
  holiday: string;
  title: string;
  tagline: string;
  sky: { top: string; horizon: string; bottom: string };
  fog: string;
  ground: string;
  groundShade: string;
  path: string;
  sun: { color: string; intensity: number };
  hemi: { sky: string; ground: string; intensity: number };
  /** Foliage colors for the scattered trees. */
  foliage: string[];
  /** Whether trees are pines (with snow caps) or round deciduous trees. */
  pines: boolean;
  snowCaps: boolean;
  particles: ParticleKind;
  particleColors: string[];
  pondFrozen: boolean;
  /** Accent palette for ornaments, flowers, gifts, lights. */
  accents: string[];
  hat: "santa" | "beanie" | "sunhat" | "witch" | "none";
  music: "jingle" | "twinkle" | "spooky";
}

const base = {
  path: "#d9d2e6",
  hemi: { sky: "#dfe9ff", ground: "#c8b8d8", intensity: 1.15 },
};

export const PARTICLE_COLORS: Record<ParticleKind, string[]> = {
  snow: ["#ffffff"],
  petals: ["#ffc2dc", "#ffffff", "#ffd6e8"],
  fireflies: ["#fff59d"],
  leaves: ["#e76f51", "#f4a261", "#e9c46a"],
  none: [],
};

export const THEMES: Record<ThemeId, Theme> = {
  christmas: {
    ...base,
    id: "christmas",
    label: "Christmas",
    holiday: "Christmas",
    title: "Sketch Village",
    tagline: "Draw something. Hold it up. Watch it come to life in the snow.",
    sky: { top: "#6f8fd8", horizon: "#f6c9d9", bottom: "#fde7ef" },
    fog: "#f1dbe8",
    ground: "#f7f9ff",
    groundShade: "#dfe6f7",
    path: "#e9dcd2",
    sun: { color: "#ffe2c4", intensity: 1.9 },
    foliage: ["#2f7d5b", "#256b4c", "#3b8f67", "#1f5e44"],
    pines: true,
    snowCaps: true,
    particles: "snow",
    particleColors: ["#ffffff"],
    pondFrozen: true,
    accents: ["#e63946", "#f4c430", "#2a9d8f", "#ffffff", "#c77dff", "#ff8fab", "#4cc9f0"],
    hat: "santa",
    music: "jingle",
  },
  winter: {
    ...base,
    id: "winter",
    label: "Winter",
    holiday: "winter",
    title: "Sketch Village",
    tagline: "Draw something. Hold it up. Watch it come to life in the snow.",
    sky: { top: "#7ea6e0", horizon: "#e3ecfb", bottom: "#f4f8ff" },
    fog: "#e6eefb",
    ground: "#f7faff",
    groundShade: "#dbe5f5",
    sun: { color: "#fff3e0", intensity: 1.8 },
    foliage: ["#3d7a63", "#2f6b56", "#4a8a70"],
    pines: true,
    snowCaps: true,
    particles: "snow",
    particleColors: ["#ffffff"],
    pondFrozen: true,
    accents: ["#4cc9f0", "#ffffff", "#c77dff", "#ff8fab", "#f4c430"],
    hat: "beanie",
    music: "twinkle",
  },
  spring: {
    ...base,
    id: "spring",
    label: "Spring",
    holiday: "springtime",
    title: "Sketch Village",
    tagline: "Draw something. Hold it up. Watch it bloom into the meadow.",
    sky: { top: "#78b7f0", horizon: "#fde2f0", bottom: "#fff6fb" },
    fog: "#f5e6f2",
    ground: "#9fd889",
    groundShade: "#86c472",
    path: "#e8d9b8",
    hemi: { sky: "#f2f8ff", ground: "#a6cf8e", intensity: 1.1 },
    sun: { color: "#fff6dc", intensity: 2.0 },
    foliage: ["#ffb7d5", "#ffc8e0", "#f7a8c8", "#a8e6a1"],
    pines: false,
    snowCaps: false,
    particles: "petals",
    particleColors: ["#ffc2dc", "#ffffff", "#ffd6e8"],
    pondFrozen: false,
    accents: ["#ff8fab", "#ffd166", "#c77dff", "#ffffff", "#4cc9f0"],
    hat: "sunhat",
    music: "twinkle",
  },
  summer: {
    ...base,
    id: "summer",
    label: "Summer",
    holiday: "summer",
    title: "Sketch Village",
    tagline: "Draw something. Hold it up. Watch it come to life in the sunshine.",
    sky: { top: "#3d9be9", horizon: "#bfe7ff", bottom: "#eaf8ff" },
    fog: "#cdeefe",
    ground: "#8fd16f",
    groundShade: "#78bd5a",
    path: "#f3e2b3",
    hemi: { sky: "#eaf6ff", ground: "#9ccf7e", intensity: 1.1 },
    sun: { color: "#fff4d6", intensity: 2.3 },
    foliage: ["#4caf50", "#5cbf60", "#3e9a45"],
    pines: false,
    snowCaps: false,
    particles: "fireflies",
    particleColors: ["#fff59d"],
    pondFrozen: false,
    accents: ["#ff6b6b", "#ffd166", "#06d6a0", "#118ab2", "#ffffff"],
    hat: "sunhat",
    music: "twinkle",
  },
  autumn: {
    ...base,
    id: "autumn",
    label: "Autumn",
    holiday: "autumn",
    title: "Sketch Village",
    tagline: "Draw something. Hold it up. Watch it come to life among the leaves.",
    sky: { top: "#6e9ad6", horizon: "#ffd9b0", bottom: "#fff0de" },
    fog: "#f6dcc0",
    ground: "#c9b77a",
    groundShade: "#b3a066",
    path: "#e0c9a0",
    hemi: { sky: "#fff1de", ground: "#c7a873", intensity: 1.1 },
    sun: { color: "#ffd9a8", intensity: 2.0 },
    foliage: ["#e76f51", "#f4a261", "#e9c46a", "#d1495b"],
    pines: false,
    snowCaps: false,
    particles: "leaves",
    particleColors: ["#e76f51", "#f4a261", "#e9c46a"],
    pondFrozen: false,
    accents: ["#f4a261", "#e76f51", "#e9c46a", "#8d5524", "#ffffff"],
    hat: "beanie",
    music: "twinkle",
  },
  halloween: {
    ...base,
    id: "halloween",
    label: "Halloween",
    holiday: "Halloween",
    title: "Sketch Village",
    tagline: "Draw something. Hold it up. Watch it come to life under the moon.",
    sky: { top: "#2b2a5a", horizon: "#c06c84", bottom: "#f8b195" },
    fog: "#6c5b7b",
    ground: "#7a8c5a",
    groundShade: "#647448",
    path: "#b8a487",
    hemi: { sky: "#b9a8e0", ground: "#6d6450", intensity: 1.0 },
    sun: { color: "#ffc996", intensity: 1.6 },
    foliage: ["#e76f51", "#8d5524", "#f4a261"],
    pines: false,
    snowCaps: false,
    particles: "leaves",
    particleColors: ["#e76f51", "#f4a261", "#8d5524"],
    pondFrozen: false,
    accents: ["#ff7b00", "#8e5cd9", "#06d6a0", "#ffffff"],
    hat: "witch",
    music: "spooky",
  },
};

function parseHex(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function toHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return `#${((1 << 24) | (clamp(r) << 16) | (clamp(g) << 8) | clamp(b)).toString(16).slice(1)}`;
}

function mixHex(a: string, b: string, t: number): string {
  const [ar, ag, ab] = parseHex(a);
  const [br, bg, bb] = parseHex(b);
  return toHex(ar + (br - ar) * t, ag + (bg - ag) * t, ab + (bb - ab) * t);
}

/** Merges optional village overrides onto a base preset Theme. */
export function buildTheme(settings?: ThemeSettings | null): Theme {
  const presetId: ThemeId = settings?.preset && settings.preset in THEMES ? settings.preset : "christmas";
  const preset = THEMES[presetId];
  const theme: Theme = {
    ...preset,
    sky: { ...preset.sky },
    sun: { ...preset.sun },
    hemi: { ...preset.hemi },
    foliage: [...preset.foliage],
    particleColors: [...preset.particleColors],
    accents: [...preset.accents],
  };

  if (settings?.skyTop && HEX_COLOR_RE.test(settings.skyTop)) {
    const top = settings.skyTop.toLowerCase();
    theme.sky.top = top;
    theme.sky.horizon = mixHex(preset.sky.horizon, top, 0.25);
    theme.fog = mixHex(preset.fog, top, 0.2);
  }
  if (settings?.ground && HEX_COLOR_RE.test(settings.ground)) {
    const ground = settings.ground.toLowerCase();
    theme.ground = ground;
    theme.groundShade = mixHex(ground, "#1e2438", 0.14);
  }
  if (settings?.accent && HEX_COLOR_RE.test(settings.accent)) {
    const accent = settings.accent.toLowerCase();
    const rest = preset.accents.filter((c) => c.toLowerCase() !== accent);
    theme.accents = [accent, accent, ...rest];
  }
  if (settings?.particles && settings.particles in PARTICLE_COLORS) {
    theme.particles = settings.particles;
    theme.particleColors =
      settings.particles === preset.particles ? [...preset.particleColors] : [...PARTICLE_COLORS[settings.particles]];
  }
  return theme;
}

/**
 * Resolves the effective Theme for a village. `?theme=` acts as a preview
 * override only; otherwise the theme comes from the village settings
 * (defaulting to Christmas).
 */
export function resolveTheme(settings?: ThemeSettings | null, search = location.search): Theme {
  const override = new URLSearchParams(search).get("theme") as ThemeId | null;
  if (override && override in THEMES) return buildTheme({ preset: override });
  return buildTheme(settings);
}
