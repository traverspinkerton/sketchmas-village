import * as THREE from "three";
import type { Theme } from "./theme.ts";

/**
 * Art direction for the village: Storybook (default), Diorama, Plush Clay and
 * Classic presets plus the shared shader knobs that go with them.
 *
 * Rendering is done by Google Filament (see `src/filament/bridge.ts` and
 * `docs/renderer-migration.md`). This module only owns *what* the look is:
 *  - `PRESETS`: per-style lighting, stylisation and post-processing values
 *    that the Filament materials and post chain read every frame
 *  - `graphicsUniforms`: shared values (time, rim/shadow/ink colours, ...)
 *    the bridge copies into Filament material globals
 *  - `createStyleController()`: the current style + quality tier
 *
 * Styles are selectable via `?style=diorama|plush|classic|storybook` or
 * `sketchVillage.graphics.setStyle(...)`.
 */

export type GraphicsStyle = "diorama" | "storybook" | "plush" | "classic";
export type GraphicsTier = "high" | "medium" | "low";

export interface StyleMeta {
  id: GraphicsStyle;
  label: string;
  emoji: string;
  tagline: string;
}

export const GRAPHICS_STYLES: readonly StyleMeta[] = [
  { id: "storybook", label: "Storybook", emoji: "📖", tagline: "Hand-inked picture-book · gouache · watercolor paper" },
  { id: "diorama", label: "Diorama", emoji: "✨", tagline: "Miniature toy village · bloom · tilt-shift" },
  { id: "plush", label: "Plush Clay", emoji: "🧸", tagline: "Tactile felt & claymation · cozy soft rim" },
  { id: "classic", label: "Classic", emoji: "❄️", tagline: "Original crisp low-poly look" },
];

export const GRAPHICS_STYLE_IDS: readonly GraphicsStyle[] = GRAPHICS_STYLES.map((s) => s.id);

export interface StylePreset {
  // World & creature shader knobs
  styleAmount: number;
  rimStrength: number;
  grainStrength: number;
  aoStrength: number;
  wrapStrength: number;
  windStrength: number;
  gouacheStrength: number;
  hatchStrength: number;
  // Lighting & environment
  envIntensity: number;
  exposure: number;
  // Post-processing
  usePost: boolean;
  bloomStrength: number;
  bloomRadius: number;
  bloomThreshold: number;
  inkStrength: number;
  inkThickness: number;
  inkDetailStrength: number;
  tiltShiftStrength: number;
  tiltShiftFocusY: number;
  tiltShiftBand: number;
  vignetteStrength: number;
  paperGrain: number;
  saturation: number;
  warmth: number;
  shadowLift: number;
}

export const PRESETS: Record<GraphicsStyle, StylePreset> = {
  storybook: {
    styleAmount: 1.0,
    rimStrength: 0.26,
    grainStrength: 0.052,
    aoStrength: 0.34,
    wrapStrength: 0.24,
    windStrength: 0.9,
    gouacheStrength: 0.92,
    hatchStrength: 0.62,
    envIntensity: 0.16,
    exposure: 1.09,
    usePost: true,
    bloomStrength: 0.3,
    bloomRadius: 0.52,
    bloomThreshold: 1.38,
    inkStrength: 0.49,
    inkThickness: 1.05,
    inkDetailStrength: 0.18,
    tiltShiftStrength: 0.3,
    tiltShiftFocusY: 0.48,
    tiltShiftBand: 0.32,
    vignetteStrength: 0.26,
    paperGrain: 0.022,
    saturation: 1.12,
    warmth: 0.38,
    shadowLift: 0.032,
  },
  diorama: {
    styleAmount: 1.0,
    rimStrength: 0.28,
    grainStrength: 0.04,
    aoStrength: 0.32,
    wrapStrength: 0.16,
    windStrength: 1.0,
    gouacheStrength: 0.0,
    hatchStrength: 0.0,
    envIntensity: 0.22,
    exposure: 1.08,
    usePost: true,
    bloomStrength: 0.24,
    bloomRadius: 0.42,
    bloomThreshold: 1.38,
    inkStrength: 0.0,
    inkThickness: 1.0,
    inkDetailStrength: 0.0,
    tiltShiftStrength: 0.9,
    tiltShiftFocusY: 0.47,
    tiltShiftBand: 0.26,
    vignetteStrength: 0.18,
    paperGrain: 0.0,
    saturation: 1.12,
    warmth: 0.55,
    shadowLift: 0.018,
  },
  plush: {
    styleAmount: 1.0,
    rimStrength: 0.44,
    grainStrength: 0.09,
    aoStrength: 0.4,
    wrapStrength: 0.24,
    windStrength: 0.65,
    gouacheStrength: 0.0,
    hatchStrength: 0.0,
    envIntensity: 0.26,
    exposure: 1.06,
    usePost: true,
    bloomStrength: 0.2,
    bloomRadius: 0.38,
    bloomThreshold: 1.4,
    inkStrength: 0.0,
    inkThickness: 1.0,
    inkDetailStrength: 0.0,
    tiltShiftStrength: 1.05,
    tiltShiftFocusY: 0.46,
    tiltShiftBand: 0.24,
    vignetteStrength: 0.22,
    paperGrain: 0.014,
    saturation: 1.16,
    warmth: 0.6,
    shadowLift: 0.02,
  },
  classic: {
    styleAmount: 0.0,
    rimStrength: 0.0,
    grainStrength: 0.0,
    aoStrength: 0.0,
    wrapStrength: 0.0,
    windStrength: 0.0,
    gouacheStrength: 0.0,
    hatchStrength: 0.0,
    envIntensity: 0.0,
    exposure: 1.18,
    usePost: false,
    bloomStrength: 0.0,
    bloomRadius: 0.0,
    bloomThreshold: 2.0,
    inkStrength: 0.0,
    inkThickness: 1.0,
    inkDetailStrength: 0.0,
    tiltShiftStrength: 0.0,
    tiltShiftFocusY: 0.5,
    tiltShiftBand: 0.5,
    vignetteStrength: 0.0,
    paperGrain: 0.0,
    saturation: 1.0,
    warmth: 0.0,
    shadowLift: 0.0,
  },
};

/**
 * Shared uniform objects bound by custom shaders across world.ts, cartoon.ts,
 * and characters.ts. Updating `.value` updates the entire scene immediately.
 */
export const graphicsUniforms = {
  uTime: { value: 0 },
  uStyleAmount: { value: 1.0 },
  uRimStrength: { value: 0.26 },
  uGrainStrength: { value: 0.095 },
  uAoStrength: { value: 0.34 },
  uWrapStrength: { value: 0.24 },
  uWindStrength: { value: 0.9 },
  uGouacheStrength: { value: 0.92 },
  uHatchStrength: { value: 0.62 },
  uRimColor: { value: new THREE.Color("#fff4e2") },
  uShadowTint: { value: new THREE.Color("#6e7ec4") },
  uInkColor: { value: new THREE.Color("#322c4a") },
};

export function resolveInitialStyle(search = location.search): GraphicsStyle {
  const param = new URLSearchParams(search).get("style")?.toLowerCase();
  if (param && (GRAPHICS_STYLE_IDS as readonly string[]).includes(param)) {
    return param as GraphicsStyle;
  }
  try {
    const saved = localStorage.getItem("village-look");
    if (saved && GRAPHICS_STYLE_IDS.includes(saved as GraphicsStyle)) return saved as GraphicsStyle;
  } catch {}
  return "storybook";
}

// ---------------------------------------------------------------------------
// Style controller

/** What the rest of the app talks to; implemented by the Filament renderer. */
export interface GraphicsPipeline {
  readonly style: GraphicsStyle;
  readonly postActive: boolean;
  setStyle(style: GraphicsStyle, persist?: boolean): void;
  cycleStyle(): GraphicsStyle;
  setTier(tier: GraphicsTier): void;
  resize(width: number, height: number, dpr: number): void;
  update(t: number): void;
  render(): void;
  onChange(fn: (style: GraphicsStyle) => void): () => void;
  dispose(): void;
}

/** Current style and quality tier; keeps `graphicsUniforms` in sync with them. */
export interface StyleController {
  readonly style: GraphicsStyle;
  readonly tier: GraphicsTier;
  /** Post-processing (bloom, ink, grading...) runs for this style and tier. */
  readonly postActive: boolean;
  setStyle(style: GraphicsStyle, persist?: boolean): void;
  cycleStyle(): GraphicsStyle;
  setTier(tier: GraphicsTier): void;
  update(t: number): void;
  onChange(fn: (style: GraphicsStyle) => void): () => void;
}

export function createStyleController(theme: Theme, initialTier: GraphicsTier): StyleController {
  let currentStyle: GraphicsStyle = resolveInitialStyle();
  let currentTier: GraphicsTier = initialTier;
  const listeners = new Set<(style: GraphicsStyle) => void>();

  // Theme-adapted rim, shadow & ink palette so every season feels hand-illustrated
  const isSpooky = theme.id === "halloween";
  const isSnow = theme.snowCaps;
  graphicsUniforms.uRimColor.value.set(isSpooky ? "#ffbe98" : isSnow ? "#fff4e2" : "#fff7dc");
  graphicsUniforms.uShadowTint.value.set(
    isSpooky ? "#594388" : isSnow ? "#6d82c9" : theme.id === "autumn" ? "#84627a" : "#5e7bb3",
  );
  graphicsUniforms.uInkColor.value.set(
    isSpooky ? "#271d3a" : theme.id === "autumn" ? "#3e2b33" : isSnow ? "#302b4b" : "#2f3648",
  );

  function syncSettings() {
    const p = PRESETS[currentStyle];
    graphicsUniforms.uStyleAmount.value = p.styleAmount;
    graphicsUniforms.uRimStrength.value = p.rimStrength;
    graphicsUniforms.uGrainStrength.value = p.grainStrength;
    graphicsUniforms.uAoStrength.value = p.aoStrength;
    graphicsUniforms.uWrapStrength.value = p.wrapStrength;
    graphicsUniforms.uWindStrength.value = currentTier === "low" ? p.windStrength * 0.5 : p.windStrength;
    graphicsUniforms.uGouacheStrength.value = p.gouacheStrength;
    graphicsUniforms.uHatchStrength.value = currentTier === "low" ? p.hatchStrength * 0.45 : p.hatchStrength;
  }

  function setStyle(style: GraphicsStyle, persist = false) {
    if (!(GRAPHICS_STYLE_IDS as readonly string[]).includes(style)) return;
    currentStyle = style;
    if (persist) {
      try { localStorage.setItem("village-look", style); } catch {}
    }
    syncSettings();
    for (const fn of listeners) fn(currentStyle);
  }

  syncSettings();

  return {
    get style() {
      return currentStyle;
    },
    get tier() {
      return currentTier;
    },
    get postActive() {
      return PRESETS[currentStyle].usePost && currentTier !== "low";
    },
    setStyle,
    cycleStyle() {
      const idx = GRAPHICS_STYLE_IDS.indexOf(currentStyle);
      const next = GRAPHICS_STYLE_IDS[(idx + 1) % GRAPHICS_STYLE_IDS.length]!;
      setStyle(next, false);
      return next;
    },
    setTier(tier: GraphicsTier) {
      currentTier = tier;
      syncSettings();
    },
    update(t: number) {
      graphicsUniforms.uTime.value = t;
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
