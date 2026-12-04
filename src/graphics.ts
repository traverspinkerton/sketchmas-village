import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { Theme } from "./theme.ts";

/**
 * Cozy Diorama / Storybook / Plush rendering pipeline on top of Three.js.
 *
 * Provides:
 *  - Four live-switchable art-direction presets (`diorama`, `storybook`, `plush`, `classic`)
 *  - Shared reactive shader uniforms (`graphicsUniforms`) so world, plushie, and penguin
 *    materials update instantaneously when switching styles with zero scene rebuild
 *  - Procedural studio IBL (`RoomEnvironment` via `PMREMGenerator`) for soft toy/snow reflections
 *  - Post-processing pipeline (`EffectComposer` with WebGL2 MSAA render target, selective
 *    `UnrealBloomPass`, `OutputPass`, and a single-pass miniature tilt-shift + storybook color
 *    grading + paper grain + vignette shader)
 *  - Automatic tier scaling: full pipeline on `high`, lightweight bloom+grade on `medium`,
 *    direct forward render on `low` or `classic`.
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
  { id: "diorama", label: "Diorama", emoji: "✨", tagline: "Miniature toy village · bloom · tilt-shift" },
  { id: "storybook", label: "Storybook", emoji: "📖", tagline: "Illustrated picture-book · paper grain · warm glow" },
  { id: "plush", label: "Plush Clay", emoji: "🧸", tagline: "Tactile felt & claymation · cozy soft rim" },
  { id: "classic", label: "Classic", emoji: "❄️", tagline: "Original crisp low-poly look" },
];

export const GRAPHICS_STYLE_IDS: readonly GraphicsStyle[] = GRAPHICS_STYLES.map((s) => s.id);

interface StylePreset {
  // World & creature shader knobs
  styleAmount: number;
  rimStrength: number;
  grainStrength: number;
  aoStrength: number;
  wrapStrength: number;
  windStrength: number;
  // Lighting & environment
  envIntensity: number;
  exposure: number;
  // Post-processing
  usePost: boolean;
  bloomStrength: number;
  bloomRadius: number;
  bloomThreshold: number;
  tiltShiftStrength: number;
  tiltShiftFocusY: number;
  tiltShiftBand: number;
  vignetteStrength: number;
  paperGrain: number;
  saturation: number;
  warmth: number;
  shadowLift: number;
}

const PRESETS: Record<GraphicsStyle, StylePreset> = {
  diorama: {
    styleAmount: 1.0,
    rimStrength: 0.3,
    grainStrength: 0.04,
    aoStrength: 0.34,
    wrapStrength: 0.24,
    windStrength: 1.0,
    envIntensity: 0.45,
    exposure: 1.26,
    usePost: true,
    bloomStrength: 0.32,
    bloomRadius: 0.55,
    bloomThreshold: 0.9,
    tiltShiftStrength: 1.0,
    tiltShiftFocusY: 0.47,
    tiltShiftBand: 0.22,
    vignetteStrength: 0.22,
    paperGrain: 0.0,
    saturation: 1.12,
    warmth: 0.055,
    shadowLift: 0.028,
  },
  storybook: {
    styleAmount: 1.0,
    rimStrength: 0.24,
    grainStrength: 0.08,
    aoStrength: 0.3,
    wrapStrength: 0.32,
    windStrength: 0.85,
    envIntensity: 0.35,
    exposure: 1.28,
    usePost: true,
    bloomStrength: 0.24,
    bloomRadius: 0.65,
    bloomThreshold: 0.92,
    tiltShiftStrength: 0.55,
    tiltShiftFocusY: 0.48,
    tiltShiftBand: 0.28,
    vignetteStrength: 0.28,
    paperGrain: 0.042,
    saturation: 1.06,
    warmth: 0.085,
    shadowLift: 0.042,
  },
  plush: {
    styleAmount: 1.0,
    rimStrength: 0.46,
    grainStrength: 0.095,
    aoStrength: 0.42,
    wrapStrength: 0.34,
    windStrength: 0.65,
    envIntensity: 0.52,
    exposure: 1.24,
    usePost: true,
    bloomStrength: 0.26,
    bloomRadius: 0.48,
    bloomThreshold: 0.92,
    tiltShiftStrength: 1.2,
    tiltShiftFocusY: 0.46,
    tiltShiftBand: 0.2,
    vignetteStrength: 0.25,
    paperGrain: 0.015,
    saturation: 1.16,
    warmth: 0.06,
    shadowLift: 0.032,
  },
  classic: {
    styleAmount: 0.0,
    rimStrength: 0.0,
    grainStrength: 0.0,
    aoStrength: 0.0,
    wrapStrength: 0.0,
    windStrength: 0.0,
    envIntensity: 0.0,
    exposure: 1.3,
    usePost: false,
    bloomStrength: 0.0,
    bloomRadius: 0.0,
    bloomThreshold: 1.0,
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
 * and player.ts. Updating `.value` updates the entire scene immediately.
 */
export const graphicsUniforms = {
  uTime: { value: 0 },
  uStyleAmount: { value: 1.0 },
  uRimStrength: { value: 0.3 },
  uGrainStrength: { value: 0.04 },
  uAoStrength: { value: 0.34 },
  uWrapStrength: { value: 0.24 },
  uWindStrength: { value: 1.0 },
  uRimColor: { value: new THREE.Color("#fff3e2") },
  uShadowTint: { value: new THREE.Color("#8892c8") },
};

const STORAGE_KEY = "sketch-village-graphics-style";

export function resolveInitialStyle(search = location.search): GraphicsStyle {
  const param = new URLSearchParams(search).get("style")?.toLowerCase();
  if (param && (GRAPHICS_STYLE_IDS as readonly string[]).includes(param)) {
    return param as GraphicsStyle;
  }
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && (GRAPHICS_STYLE_IDS as readonly string[]).includes(saved)) {
      return saved as GraphicsStyle;
    }
  } catch {}
  return "diorama";
}

// ---------------------------------------------------------------------------
// Single-pass Miniature Tilt-Shift + Storybook Color Grading + Paper + Vignette

const DioramaPostShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uTiltStrength: { value: 1.0 },
    uFocusY: { value: 0.47 },
    uFocusBand: { value: 0.22 },
    uVignette: { value: 0.22 },
    uPaperGrain: { value: 0.0 },
    uSaturation: { value: 1.12 },
    uWarmth: { value: 0.055 },
    uShadowLift: { value: 0.028 },
    uShadowTint: { value: new THREE.Color("#7f89c4") },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uTiltStrength;
    uniform float uFocusY;
    uniform float uFocusBand;
    uniform float uVignette;
    uniform float uPaperGrain;
    uniform float uSaturation;
    uniform float uWarmth;
    uniform float uShadowLift;
    uniform vec3 uShadowTint;
    varying vec2 vUv;

    // Fast value noise for subtle watercolor paper texture
    float hash21(vec2 p) {
      p = fract(p * vec2(234.34, 435.345));
      p += dot(p, p + 34.23);
      return fract(p.x * p.y);
    }

    float paperNoise(vec2 px) {
      vec2 i = floor(px);
      vec2 f = fract(px);
      f = f * f * (3.0 - 2.0 * f);
      float a = hash21(i);
      float b = hash21(i + vec2(1.0, 0.0));
      float c = hash21(i + vec2(0.0, 1.0));
      float d = hash21(i + vec2(1.0, 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }

    void main() {
      vec4 base = texture2D(tDiffuse, vUv);
      vec3 col = base.rgb;

      // 1. Miniature Tilt-Shift Depth of Field (soft bokeh at top & bottom bands)
      if (uTiltStrength > 0.01) {
        float distFromBand = max(0.0, abs(vUv.y - uFocusY) - uFocusBand);
        // Slightly gentler blur at the very bottom foreground so the penguin stays crisp
        float edgeWeight = vUv.y > uFocusY ? 1.0 : 0.72;
        float blurAmt = smoothstep(0.0, 0.34, distFromBand) * edgeWeight * uTiltStrength;
        if (blurAmt > 0.01) {
          vec2 texel = 1.0 / max(uResolution, vec2(1.0));
          float r = blurAmt * 3.6;
          vec3 acc = col * 0.16;
          // 8-tap golden-angle bokeh ring
          acc += texture2D(tDiffuse, vUv + texel * vec2( 1.000,  0.000) * r).rgb * 0.105;
          acc += texture2D(tDiffuse, vUv + texel * vec2(-1.000,  0.000) * r).rgb * 0.105;
          acc += texture2D(tDiffuse, vUv + texel * vec2( 0.000,  1.000) * r).rgb * 0.105;
          acc += texture2D(tDiffuse, vUv + texel * vec2( 0.000, -1.000) * r).rgb * 0.105;
          acc += texture2D(tDiffuse, vUv + texel * vec2( 0.707,  0.707) * r * 1.15).rgb * 0.105;
          acc += texture2D(tDiffuse, vUv + texel * vec2(-0.707,  0.707) * r * 1.15).rgb * 0.105;
          acc += texture2D(tDiffuse, vUv + texel * vec2( 0.707, -0.707) * r * 1.15).rgb * 0.105;
          acc += texture2D(tDiffuse, vUv + texel * vec2(-0.707, -0.707) * r * 1.15).rgb * 0.105;
          col = acc;
        }
      }

      // 2. Cozy Storybook / Diorama Color Grading
      float luma = dot(col, vec3(0.299, 0.587, 0.114));
      // Gentle vibrance/saturation boost (protects already-vivid crayon colors)
      float satBoost = mix(uSaturation, 1.0, smoothstep(0.65, 1.0, max(max(col.r, col.g), col.b) - min(min(col.r, col.g), col.b)));
      col = mix(vec3(luma), col, satBoost);

      // Warm golden highlights + dreamy cool-lavender shadow lift
      float shadowMask = pow(1.0 - clamp(luma, 0.0, 1.0), 2.0);
      float highlightMask = smoothstep(0.45, 0.98, luma);
      col += uShadowTint * shadowMask * uShadowLift;
      col += vec3(1.0, 0.86, 0.66) * highlightMask * uWarmth;

      // 3. Subtle watercolor / cotton paper grain (Storybook & Plush modes)
      if (uPaperGrain > 0.001) {
        vec2 px = vUv * uResolution;
        float fiber = paperNoise(px * 0.42) * 0.65 + paperNoise(px * vec2(0.14, 0.85)) * 0.35;
        float grain = (fiber - 0.5) * 2.0 * uPaperGrain;
        // Stronger on midtones/lights like real paper tooth
        col += grain * (0.45 + 0.55 * luma);
      }

      // 4. Cozy warm-dark vignette around screen corners
      if (uVignette > 0.001) {
        vec2 centered = (vUv - 0.5) * vec2(1.12, 1.0);
        float vig = smoothstep(0.38, 0.92, dot(centered, centered));
        col *= mix(1.0, 1.0 - uVignette, vig);
      }

      gl_FragColor = vec4(clamp(col, 0.0, 1.0), base.a);
    }
  `,
};

// ---------------------------------------------------------------------------
// Pipeline controller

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

export function createGraphicsPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  theme: Theme,
  initialTier: GraphicsTier,
): GraphicsPipeline {
  let currentStyle: GraphicsStyle = resolveInitialStyle();
  let currentTier: GraphicsTier = initialTier;
  const listeners = new Set<(style: GraphicsStyle) => void>();

  // Theme-adapted rim & shadow tints so every season feels handcrafted
  const isSpooky = theme.id === "halloween";
  const isSnow = theme.snowCaps;
  graphicsUniforms.uRimColor.value.set(isSpooky ? "#ffbe98" : isSnow ? "#fff5e4" : "#fff7dc");
  graphicsUniforms.uShadowTint.value.set(
    isSpooky ? "#5e4a8c" : isSnow ? "#7b90cf" : theme.id === "autumn" ? "#8c6d82" : "#6c87b8",
  );

  // Soft studio IBL environment (RoomEnvironment -> PMREM)
  let envRT: THREE.WebGLRenderTarget | null = null;
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    envRT = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    scene.environment = envRT.texture;
  } catch {
    // Graceful fallback if PMREM isn't supported on an older GPU
  }

  // WebGL2 MSAA render target for crisp antialiased post-processing
  const isWebGL2 = renderer.capabilities.isWebGL2;
  const maxSamples = isWebGL2 ? Math.min(4, renderer.capabilities.maxSamples || 0) : 0;
  const rt = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType,
    samples: maxSamples,
  });

  const composer = new EffectComposer(renderer, rt);
  const renderPass = new RenderPass(scene, camera);
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.32, 0.55, 0.9);
  const outputPass = new OutputPass();
  const dioramaPass = new ShaderPass(DioramaPostShader);
  dioramaPass.uniforms["uShadowTint"]!.value.copy(graphicsUniforms.uShadowTint.value);

  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(outputPass);
  composer.addPass(dioramaPass);

  let postActive = false;

  function syncSettings() {
    const p = PRESETS[currentStyle];

    // Push live shader uniforms (instant update across all village & creature materials)
    graphicsUniforms.uStyleAmount.value = p.styleAmount;
    graphicsUniforms.uRimStrength.value = p.rimStrength;
    graphicsUniforms.uGrainStrength.value = p.grainStrength;
    graphicsUniforms.uAoStrength.value = p.aoStrength;
    graphicsUniforms.uWrapStrength.value = p.wrapStrength;
    graphicsUniforms.uWindStrength.value = currentTier === "low" ? p.windStrength * 0.5 : p.windStrength;

    // Environment reflections & exposure
    scene.environmentIntensity = currentTier === "low" ? p.envIntensity * 0.6 : p.envIntensity;
    renderer.toneMappingExposure = p.exposure;

    // Post-processing adapts cleanly to quality tier:
    //  - high: full bloom + tilt-shift + color grading + vignette + paper grain
    //  - medium: bloom + color grading + vignette (gentler tilt-shift to save fill-rate)
    //  - low / classic: direct forward render (zero post-processing cost)
    postActive = p.usePost && currentTier !== "low";

    bloomPass.enabled = postActive && p.bloomStrength > 0.001;
    bloomPass.strength = currentTier === "medium" ? p.bloomStrength * 0.78 : p.bloomStrength;
    bloomPass.radius = p.bloomRadius;
    bloomPass.threshold = p.bloomThreshold;

    const u = dioramaPass.uniforms;
    u["uTiltStrength"]!.value = currentTier === "high" ? p.tiltShiftStrength : p.tiltShiftStrength * 0.45;
    u["uFocusY"]!.value = p.tiltShiftFocusY;
    u["uFocusBand"]!.value = p.tiltShiftBand;
    u["uVignette"]!.value = p.vignetteStrength;
    u["uPaperGrain"]!.value = p.paperGrain;
    u["uSaturation"]!.value = p.saturation;
    u["uWarmth"]!.value = p.warmth;
    u["uShadowLift"]!.value = p.shadowLift;
  }

  function resize(width: number, height: number, dpr: number) {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    composer.setPixelRatio(dpr);
    composer.setSize(w, h);
    bloomPass.resolution.set(w, h);
    dioramaPass.uniforms["uResolution"]!.value.set(w * dpr, h * dpr);
  }

  function setStyle(style: GraphicsStyle, persist = true) {
    if (!(GRAPHICS_STYLE_IDS as readonly string[]).includes(style)) return;
    currentStyle = style;
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEY, style);
      } catch {}
    }
    syncSettings();
    for (const fn of listeners) fn(currentStyle);
  }

  function cycleStyle(): GraphicsStyle {
    const idx = GRAPHICS_STYLE_IDS.indexOf(currentStyle);
    const next = GRAPHICS_STYLE_IDS[(idx + 1) % GRAPHICS_STYLE_IDS.length]!;
    setStyle(next, true);
    return next;
  }

  syncSettings();

  return {
    get style() {
      return currentStyle;
    },
    get postActive() {
      return postActive;
    },
    setStyle,
    cycleStyle,
    setTier(tier: GraphicsTier) {
      currentTier = tier;
      syncSettings();
    },
    resize,
    update(t: number) {
      graphicsUniforms.uTime.value = t;
    },
    render() {
      if (postActive) {
        composer.render();
      } else {
        renderer.render(scene, camera);
      }
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    dispose() {
      composer.dispose();
      rt.dispose();
      envRT?.dispose();
    },
  };
}
