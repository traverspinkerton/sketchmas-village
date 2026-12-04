import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { FXAAShader } from "three/examples/jsm/shaders/FXAAShader.js";
import type { Theme } from "./theme.ts";

/**
 * Cozy Diorama / Storybook / Plush rendering pipeline on top of Three.js.
 *
 * Provides:
 *  - Four live-switchable art-direction presets (`diorama`, `storybook`, `plush`, `classic`)
 *  - Shared reactive shader uniforms (`graphicsUniforms`) so world, plushie, and character
 *    materials update instantaneously when switching styles with zero scene rebuild
 *  - Gentle theme-tinted PMREM sky-dome IBL (replaces harsh bright studio lightboxes so
 *    snowy themes keep crisp blue-lavender shadow depth instead of blowing out)
 *  - Post-processing pipeline (`EffectComposer` with standard HalfFloat targets for 100%
 *    WebGL2/Safari compatibility, high-threshold selective `UnrealBloomPass` that blooms
 *    only true light emitters, `OutputPass`, single-pass miniature tilt-shift + storybook
 *    color grading + paper grain + vignette, and `FXAAShader` antialiasing)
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
    rimStrength: 0.28,
    grainStrength: 0.04,
    aoStrength: 0.32,
    wrapStrength: 0.16,
    windStrength: 1.0,
    envIntensity: 0.22,
    exposure: 1.08,
    usePost: true,
    bloomStrength: 0.24,
    bloomRadius: 0.42,
    bloomThreshold: 1.38,
    tiltShiftStrength: 0.9,
    tiltShiftFocusY: 0.47,
    tiltShiftBand: 0.26,
    vignetteStrength: 0.18,
    paperGrain: 0.0,
    saturation: 1.12,
    warmth: 0.55,
    shadowLift: 0.018,
  },
  storybook: {
    styleAmount: 1.0,
    rimStrength: 0.22,
    grainStrength: 0.075,
    aoStrength: 0.28,
    wrapStrength: 0.22,
    windStrength: 0.85,
    envIntensity: 0.18,
    exposure: 1.1,
    usePost: true,
    bloomStrength: 0.18,
    bloomRadius: 0.5,
    bloomThreshold: 1.42,
    tiltShiftStrength: 0.45,
    tiltShiftFocusY: 0.48,
    tiltShiftBand: 0.3,
    vignetteStrength: 0.24,
    paperGrain: 0.036,
    saturation: 1.06,
    warmth: 0.8,
    shadowLift: 0.026,
  },
  plush: {
    styleAmount: 1.0,
    rimStrength: 0.44,
    grainStrength: 0.09,
    aoStrength: 0.4,
    wrapStrength: 0.24,
    windStrength: 0.65,
    envIntensity: 0.26,
    exposure: 1.06,
    usePost: true,
    bloomStrength: 0.2,
    bloomRadius: 0.38,
    bloomThreshold: 1.4,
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
    envIntensity: 0.0,
    exposure: 1.18,
    usePost: false,
    bloomStrength: 0.0,
    bloomRadius: 0.0,
    bloomThreshold: 2.0,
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
  uRimStrength: { value: 0.28 },
  uGrainStrength: { value: 0.04 },
  uAoStrength: { value: 0.32 },
  uWrapStrength: { value: 0.16 },
  uWindStrength: { value: 1.0 },
  uRimColor: { value: new THREE.Color("#fff3e2") },
  uShadowTint: { value: new THREE.Color("#7b90cf") },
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

/**
 * Builds a gentle, theme-matched PMREM environment from a soft sky/ground dome.
 * Gives ornaments, candy canes, ice, and characters natural tinted reflections
 * without flooding snowy terrain in blinding white studio light.
 */
function createCozyEnvironment(renderer: THREE.WebGLRenderer, theme: Theme): THREE.WebGLRenderTarget | null {
  try {
    const envScene = new THREE.Scene();
    const domeGeo = new THREE.SphereGeometry(10, 16, 12);
    const domeMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        uTop: { value: new THREE.Color(theme.sky.top).multiplyScalar(0.65) },
        uHorizon: { value: new THREE.Color(theme.sky.horizon).multiplyScalar(0.55) },
        uGround: { value: new THREE.Color(theme.groundShade).multiplyScalar(0.35) },
        uSun: { value: new THREE.Color(theme.sun.color) },
        uSunDir: { value: new THREE.Vector3(18, 30, 14).normalize() },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        uniform vec3 uSun;
        uniform vec3 uSunDir;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          vec3 c = d.y >= 0.0
            ? mix(uHorizon, uTop, smoothstep(0.0, 0.7, d.y))
            : mix(uHorizon, uGround, smoothstep(0.0, -0.5, d.y));
          float sunSpot = pow(max(dot(d, uSunDir), 0.0), 12.0) * 0.65;
          gl_FragColor = vec4(c + uSun * sunSpot, 1.0);
        }
      `,
    });
    const dome = new THREE.Mesh(domeGeo, domeMat);
    envScene.add(dome);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const rt = pmrem.fromScene(envScene, 0.06);
    domeGeo.dispose();
    domeMat.dispose();
    pmrem.dispose();
    return rt;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Single-pass Miniature Tilt-Shift + Storybook Color Grading + Paper + Vignette

const DioramaPostShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uTiltStrength: { value: 0.9 },
    uFocusY: { value: 0.47 },
    uFocusBand: { value: 0.26 },
    uVignette: { value: 0.18 },
    uPaperGrain: { value: 0.0 },
    uSaturation: { value: 1.12 },
    uWarmth: { value: 0.55 },
    uShadowLift: { value: 0.018 },
    uShadowTint: { value: new THREE.Color("#7b90cf") },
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
        float edgeWeight = vUv.y > uFocusY ? 1.0 : 0.65;
        float blurAmt = smoothstep(0.0, 0.34, distFromBand) * edgeWeight * uTiltStrength;
        if (blurAmt > 0.01) {
          vec2 texel = 1.0 / max(uResolution, vec2(1.0));
          float r = blurAmt * 2.4;
          vec3 acc = col * 0.20;
          acc += texture2D(tDiffuse, vUv + texel * vec2( 1.000,  0.000) * r).rgb * 0.10;
          acc += texture2D(tDiffuse, vUv + texel * vec2(-1.000,  0.000) * r).rgb * 0.10;
          acc += texture2D(tDiffuse, vUv + texel * vec2( 0.000,  1.000) * r).rgb * 0.10;
          acc += texture2D(tDiffuse, vUv + texel * vec2( 0.000, -1.000) * r).rgb * 0.10;
          acc += texture2D(tDiffuse, vUv + texel * vec2( 0.707,  0.707) * r * 1.15).rgb * 0.10;
          acc += texture2D(tDiffuse, vUv + texel * vec2(-0.707,  0.707) * r * 1.15).rgb * 0.10;
          acc += texture2D(tDiffuse, vUv + texel * vec2( 0.707, -0.707) * r * 1.15).rgb * 0.10;
          acc += texture2D(tDiffuse, vUv + texel * vec2(-0.707, -0.707) * r * 1.15).rgb * 0.10;
          col = acc;
        }
      }

      // 2. Cozy Storybook / Diorama Color Grading (multiplicative tint so snow stays sculpted)
      float luma = dot(col, vec3(0.299, 0.587, 0.114));
      float chroma = max(max(col.r, col.g), col.b) - min(min(col.r, col.g), col.b);
      float satBoost = mix(uSaturation, 1.0, smoothstep(0.65, 1.0, chroma));
      col = mix(vec3(luma), col, satBoost);

      // Gentle cool-lavender shadow tint + warm creamy highlight balance (never clips snow to flat white)
      float shadowMask = pow(1.0 - clamp(luma, 0.0, 1.0), 2.2);
      float highlightMask = smoothstep(0.5, 0.96, luma);
      col += uShadowTint * shadowMask * uShadowLift;
      col *= mix(vec3(1.0), vec3(1.02, 0.995, 0.955), highlightMask * uWarmth);

      // 3. Subtle watercolor / cotton paper grain (Storybook & Plush modes)
      if (uPaperGrain > 0.001) {
        vec2 px = vUv * uResolution;
        float fiber = paperNoise(px * 0.42) * 0.65 + paperNoise(px * vec2(0.14, 0.85)) * 0.35;
        float grain = (fiber - 0.5) * 2.0 * uPaperGrain;
        col *= 1.0 + grain * (0.45 + 0.55 * luma);
      }

      // 4. Soft cozy corner vignette
      if (uVignette > 0.001) {
        vec2 centered = (vUv - 0.5) * vec2(1.12, 1.0);
        float vig = smoothstep(0.4, 0.96, dot(centered, centered));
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
  graphicsUniforms.uRimColor.value.set(isSpooky ? "#ffbe98" : isSnow ? "#fff4e2" : "#fff7dc");
  graphicsUniforms.uShadowTint.value.set(
    isSpooky ? "#5e4a8c" : isSnow ? "#7b90cf" : theme.id === "autumn" ? "#8c6d82" : "#6c87b8",
  );

  // Soft theme-matched sky-dome IBL
  const envRT = createCozyEnvironment(renderer, theme);
  if (envRT) scene.environment = envRT.texture;

  // Standard HalfFloat EffectComposer (samples: 0 avoids RGBA16F MSAA issues in Safari/WebGL2;
  // FXAAPass provides clean cross-browser antialiasing at the end of the chain).
  const composer = new EffectComposer(renderer);
  const renderPass = new RenderPass(scene, camera);
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.24, 0.42, 1.38);
  const outputPass = new OutputPass();
  const dioramaPass = new ShaderPass(DioramaPostShader);
  const fxaaPass = new ShaderPass(FXAAShader);
  dioramaPass.uniforms["uShadowTint"]!.value.copy(graphicsUniforms.uShadowTint.value);

  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(outputPass);
  composer.addPass(dioramaPass);
  composer.addPass(fxaaPass);

  let postActive = false;

  function syncSettings() {
    const p = PRESETS[currentStyle];

    graphicsUniforms.uStyleAmount.value = p.styleAmount;
    graphicsUniforms.uRimStrength.value = p.rimStrength;
    graphicsUniforms.uGrainStrength.value = p.grainStrength;
    graphicsUniforms.uAoStrength.value = p.aoStrength;
    graphicsUniforms.uWrapStrength.value = p.wrapStrength;
    graphicsUniforms.uWindStrength.value = currentTier === "low" ? p.windStrength * 0.5 : p.windStrength;

    scene.environmentIntensity = currentTier === "low" ? p.envIntensity * 0.6 : p.envIntensity;
    renderer.toneMappingExposure = p.exposure;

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

    fxaaPass.enabled = postActive;
  }

  function resize(width: number, height: number, dpr: number) {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const effW = Math.max(1, Math.round(w * dpr));
    const effH = Math.max(1, Math.round(h * dpr));
    composer.setPixelRatio(dpr);
    composer.setSize(w, h);
    bloomPass.resolution.set(effW, effH);
    dioramaPass.uniforms["uResolution"]!.value.set(effW, effH);
    fxaaPass.uniforms["resolution"]!.value.set(1 / effW, 1 / effH);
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
      envRT?.dispose();
    },
  };
}
