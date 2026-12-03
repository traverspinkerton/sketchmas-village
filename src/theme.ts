/**
 * Seasonal themes. The world picks one from today's date (override with ?theme=).
 * Christmas is the showpiece; the others reuse the same builders with new
 * palettes, props and particles.
 */
export type ThemeId = "christmas" | "winter" | "spring" | "summer" | "autumn" | "halloween";

export interface Theme {
  id: ThemeId;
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
  particles: "snow" | "petals" | "fireflies" | "leaves";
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

export const THEMES: Record<ThemeId, Theme> = {
  christmas: {
    ...base,
    id: "christmas",
    holiday: "Christmas",
    title: "Sketchmas Village",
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
    holiday: "winter",
    title: "Snowdoodle Hollow",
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
    holiday: "springtime",
    title: "Doodle Meadow",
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
    holiday: "summer",
    title: "Doodle Island",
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
    holiday: "autumn",
    title: "Doodle Grove",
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
    holiday: "Halloween",
    title: "Spookydoodle Town",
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

export function themeForDate(d: Date): ThemeId {
  const m = d.getMonth() + 1;
  const day = d.getDate();
  if ((m === 11 && day >= 25) || m === 12 || (m === 1 && day <= 6)) return "christmas";
  if (m === 10) return "halloween";
  if (m <= 2) return "winter";
  if (m <= 5) return "spring";
  if (m <= 8) return "summer";
  return "autumn";
}

export function pickTheme(): Theme {
  const override = new URLSearchParams(location.search).get("theme") as ThemeId | null;
  if (override && override in THEMES) return THEMES[override];
  return THEMES[themeForDate(new Date())];
}
