import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { Pass, FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { CopyShader } from "three/examples/jsm/shaders/CopyShader.js";
import { FXAAShader } from "three/examples/jsm/shaders/FXAAShader.js";
import type { Theme } from "./theme.ts";

/**
 * Illustrated Storybook / Diorama / Plush rendering pipeline on top of Three.js.
 *
 * Storybook (default) delivers a living children's picture-book look:
 *  - Hand-inked silhouette & detail outlines via perspective-exact 1/z Laplacian
 *    depth edge detection + subtle organic pen-wobble + atmospheric distance fade
 *  - Painterly gouache pigment wash, soft color-stepped shadows, and delicate
 *    hand-drawn diagonal pencil hatching in shadowed recesses
 *  - Cold-press watercolor paper tooth texture + warm-cool storybook color grading
 *  - High-threshold selective bloom so windows, tree star, lanterns, and fireflies
 *    glow warmly without ever blowing out snow or sky
 *
 * Diorama, Plush Clay, and Classic presets remain saved and selectable via
 * `?style=diorama|plush|classic|storybook` or `sketchVillage.graphics.setStyle(...)`.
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
    grainStrength: 0.095,
    aoStrength: 0.34,
    wrapStrength: 0.24,
    windStrength: 0.9,
    gouacheStrength: 0.92,
    hatchStrength: 0.62,
    envIntensity: 0.16,
    exposure: 1.09,
    usePost: true,
    bloomStrength: 0.22,
    bloomRadius: 0.52,
    bloomThreshold: 1.38,
    inkStrength: 0.82,
    inkThickness: 1.25,
    inkDetailStrength: 0.34,
    tiltShiftStrength: 0.3,
    tiltShiftFocusY: 0.48,
    tiltShiftBand: 0.32,
    vignetteStrength: 0.26,
    paperGrain: 0.058,
    saturation: 1.12,
    warmth: 0.92,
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
  return "storybook";
}

/**
 * Builds a gentle, theme-matched PMREM environment from a soft sky/ground dome.
 * Gives ornaments, candy canes, ice, and characters natural tinted reflections
 * without flooding snowy terrain in harsh white light.
 */
function createCozyEnvironment(renderer: THREE.WebGLRenderer, theme: Theme): THREE.WebGLRenderTarget | null {
  try {
    const envScene = new THREE.Scene();
    const domeGeo = new THREE.SphereGeometry(10, 16, 12);
    const domeMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        uTop: { value: new THREE.Color(theme.sky.top).multiplyScalar(0.62) },
        uHorizon: { value: new THREE.Color(theme.sky.horizon).multiplyScalar(0.52) },
        uGround: { value: new THREE.Color(theme.groundShade).multiplyScalar(0.32) },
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
          float sunSpot = pow(max(dot(d, uSunDir), 0.0), 12.0) * 0.6;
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

/**
 * Blits a dedicated scene render target into the composer's writeBuffer so that
 * `sceneRT.depthTexture` can be safely sampled by downstream passes with zero
 * framebuffer feedback loops regardless of buffer swaps.
 */
class SceneBlitPass extends Pass {
  private fsQuad: FullScreenQuad;
  private uniforms: { tDiffuse: { value: THREE.Texture | null }; opacity: { value: number } };

  constructor(private sourceRT: THREE.WebGLRenderTarget) {
    super();
    this.needsSwap = true;
    this.uniforms = THREE.UniformsUtils.clone(CopyShader.uniforms) as {
      tDiffuse: { value: THREE.Texture | null };
      opacity: { value: number };
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: CopyShader.vertexShader,
      fragmentShader: CopyShader.fragmentShader,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });
    this.fsQuad = new FullScreenQuad(mat);
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget) {
    this.uniforms.tDiffuse.value = this.sourceRT.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.fsQuad.render(renderer);
  }

  override dispose() {
    (this.fsQuad.material as THREE.Material).dispose();
    this.fsQuad.dispose();
  }
}

// ---------------------------------------------------------------------------
// Single-pass Hand-Inked Outlines + Cold-Press Watercolor Paper + Tilt-Shift + Grading

const StorybookPostShader = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    tDepth: { value: null as THREE.Texture | null },
    uHasDepth: { value: 0.0 },
    uCameraNear: { value: 0.1 },
    uCameraFar: { value: 280.0 },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uDpr: { value: 1.0 },
    uInkStrength: { value: 0.82 },
    uInkThickness: { value: 1.25 },
    uInkDetailStrength: { value: 0.34 },
    uInkColor: { value: new THREE.Color("#322c4a") },
    uTiltStrength: { value: 0.3 },
    uFocusY: { value: 0.48 },
    uFocusBand: { value: 0.32 },
    uVignette: { value: 0.26 },
    uPaperGrain: { value: 0.058 },
    uSaturation: { value: 1.12 },
    uWarmth: { value: 0.92 },
    uShadowLift: { value: 0.032 },
    uShadowTint: { value: new THREE.Color("#6e7ec4") },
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
    uniform sampler2D tDepth;
    uniform float uHasDepth;
    uniform float uCameraNear;
    uniform float uCameraFar;
    uniform vec2 uResolution;
    uniform float uDpr;
    uniform float uInkStrength;
    uniform float uInkThickness;
    uniform float uInkDetailStrength;
    uniform vec3 uInkColor;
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

    // Linear eye-space distance in world units (0.1 .. 280.0)
    float readLinearDepth(vec2 uv) {
      float z = texture2D(tDepth, clamp(uv, 0.001, 0.999)).x * 2.0 - 1.0;
      return (2.0 * uCameraNear * uCameraFar) / max(0.0001, (uCameraFar + uCameraNear - z * (uCameraFar - uCameraNear)));
    }

    void main() {
      vec2 texel = 1.0 / max(uResolution, vec2(1.0));
      vec4 base = texture2D(tDiffuse, vUv);
      vec3 col = base.rgb;

      // 1. Optional Miniature Tilt-Shift Depth of Field (subtle in Storybook, fuller in Diorama/Plush)
      if (uTiltStrength > 0.01) {
        float distFromBand = max(0.0, abs(vUv.y - uFocusY) - uFocusBand);
        float edgeWeight = vUv.y > uFocusY ? 1.0 : 0.65;
        float blurAmt = smoothstep(0.0, 0.34, distFromBand) * edgeWeight * uTiltStrength;
        if (blurAmt > 0.01) {
          float r = blurAmt * 2.3;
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

      // 2. Hand-Inked Storybook Outlines (perspective-exact 1/z Laplacian + gentle pen wobble)
      if (uInkStrength > 0.01 && uHasDepth > 0.5) {
        vec2 px = vUv * uResolution;
        // Organic paper-tooth pen wobble so lines feel hand-drawn instead of sterile vectors
        float wx = (paperNoise(px * 0.055) - 0.5) * 0.9;
        float wy = (paperNoise(px * 0.055 + vec2(17.3, 9.1)) - 0.5) * 0.9;
        vec2 inkUv = vUv + vec2(wx, wy) * texel * max(1.0, uDpr * 0.8);

        float stepPx = uInkThickness * max(1.0, uDpr * 0.85);
        vec2 dx = vec2(texel.x * stepPx, 0.0);
        vec2 dy = vec2(0.0, texel.y * stepPx);

        float dC = readLinearDepth(inkUv);
        float dL = readLinearDepth(inkUv - dx);
        float dR = readLinearDepth(inkUv + dx);
        float dU = readLinearDepth(inkUv + dy);
        float dD = readLinearDepth(inkUv - dy);

        // In perspective projection, 1/z is strictly linear along any flat plane,
        // so the Laplacian of 1/z is ZERO across flat snow/grass at any viewing angle,
        // while jumping crisply on every silhouette & crease!
        float invC = 1.0 / dC;
        float invL = 1.0 / dL;
        float invR = 1.0 / dR;
        float invU = 1.0 / dU;
        float invD = 1.0 / dD;

        // Foreground-hugging silhouette Laplacian (positive only on the closer object's rim)
        float lapH = max(0.0, 2.0 * invC - invL - invR);
        float lapV = max(0.0, 2.0 * invC - invU - invD);
        // Normalize by depth so outlines keep consistent sensitivity from 3m to 45m
        float depthEdgeRaw = (lapH + lapV) * dC;
        float depthEdge = smoothstep(0.055, 0.19, depthEdgeRaw);

        // Soft interior pen-detail accents (door frames, beams, ribbons, snowman scarf, characters)
        float detailEdge = 0.0;
        if (uInkDetailStrength > 0.01 && dC < 44.0) {
          vec3 cL = texture2D(tDiffuse, inkUv - dx).rgb;
          vec3 cR = texture2D(tDiffuse, inkUv + dx).rgb;
          vec3 cU = texture2D(tDiffuse, inkUv + dy).rgb;
          vec3 cD = texture2D(tDiffuse, inkUv - dy).rgb;
          float colGrad = length(cR - cL) + length(cU - cD);
          // Near-field fade so interior details stay crisp up close and never clutter far trees
          float nearMask = 1.0 - smoothstep(14.0, 42.0, dC);
          detailEdge = smoothstep(0.28, 0.62, colGrad) * nearMask * uInkDetailStrength;
        }

        // Fade outlines smoothly into distant storybook mist (never outline the sky)
        float skyMask = 1.0 - smoothstep(160.0, 210.0, dC);
        float distFade = 1.0 - smoothstep(34.0, 96.0, dC);
        // Subtle hand-inked pressure variation along strokes
        float penPressure = 0.82 + 0.18 * paperNoise(px * 0.16);
        float inkMask = clamp(max(depthEdge, detailEdge) * distFade * skyMask * penPressure * uInkStrength, 0.0, 0.88);

        // Colored storybook ink: blends deep warm sepia-indigo with a touch of the surface hue
        vec3 tintedInk = mix(uInkColor, col * uInkColor * 1.45, 0.35);
        col = mix(col, tintedInk, inkMask);
      }

      // 3. Cozy Storybook / Diorama Color Grading (multiplicative highlight warmth preserves snow detail)
      float luma = dot(col, vec3(0.299, 0.587, 0.114));
      float chroma = max(max(col.r, col.g), col.b) - min(min(col.r, col.g), col.b);
      float satBoost = mix(uSaturation, 1.0, smoothstep(0.65, 1.0, chroma));
      col = mix(vec3(luma), col, satBoost);

      float shadowMask = pow(1.0 - clamp(luma, 0.0, 1.0), 2.1);
      float highlightMask = smoothstep(0.45, 0.96, luma);
      col += uShadowTint * shadowMask * uShadowLift;
      // Creamy illustrated-page highlight tint
      col *= mix(vec3(1.0), vec3(1.022, 0.992, 0.935), highlightMask * uWarmth);

      // 4. Cold-press watercolor paper tooth (layered multi-scale paper grain)
      if (uPaperGrain > 0.001) {
        vec2 px = vUv * uResolution / max(1.0, uDpr * 0.75);
        float fineTooth = paperNoise(px * 0.52);
        float crossFiber = paperNoise(px * vec2(0.15, 0.68)) * 0.5 + paperNoise(px * vec2(0.68, 0.15)) * 0.5;
        float broadWash = paperNoise(px * 0.045);
        float paper = (fineTooth * 0.45 + crossFiber * 0.35 + broadWash * 0.20) - 0.5;
        // Real watercolor paper tooth shows strongest on creamy paper lights & midtones
        float toothWeight = 0.4 + 0.6 * smoothstep(0.12, 0.85, luma);
        col *= 1.0 + paper * 2.1 * uPaperGrain * toothWeight;
      }

      // 5. Cozy illustrated-page vignette (warms and frames the corners gently)
      if (uVignette > 0.001) {
        vec2 centered = (vUv - 0.5) * vec2(1.12, 1.0);
        float vig = smoothstep(0.36, 0.96, dot(centered, centered));
        vec3 vigTint = mix(vec3(1.0), vec3(0.95, 0.91, 0.87) * (1.0 - uVignette), vig);
        col *= vigTint;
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

  // Soft theme-matched sky-dome IBL
  const envRT = createCozyEnvironment(renderer, theme);
  if (envRT) scene.environment = envRT.texture;

  // Dedicated linear HDR scene target with hardware DepthTexture for ink outlines
  const supportsDepthTex = renderer.capabilities.isWebGL2 || !!renderer.extensions.get("WEBGL_depth_texture");
  const depthTexture = supportsDepthTex ? new THREE.DepthTexture(256, 256) : null;
  const sceneRT = new THREE.WebGLRenderTarget(256, 256, {
    type: THREE.HalfFloatType,
    depthBuffer: true,
    depthTexture: depthTexture ?? undefined,
  });

  // Ping-pong post-processing composer (no depth buffer needed on post buffers)
  const composerRT = new THREE.WebGLRenderTarget(256, 256, {
    type: THREE.HalfFloatType,
    depthBuffer: false,
  });
  const composer = new EffectComposer(renderer, composerRT);
  const blitPass = new SceneBlitPass(sceneRT);
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.22, 0.52, 1.38);
  const outputPass = new OutputPass();
  const storybookPass = new ShaderPass(StorybookPostShader);
  const fxaaPass = new ShaderPass(FXAAShader);

  storybookPass.uniforms["tDepth"]!.value = depthTexture;
  storybookPass.uniforms["uHasDepth"]!.value = depthTexture ? 1.0 : 0.0;
  storybookPass.uniforms["uCameraNear"]!.value = camera.near;
  storybookPass.uniforms["uCameraFar"]!.value = camera.far;
  storybookPass.uniforms["uShadowTint"]!.value.copy(graphicsUniforms.uShadowTint.value);
  storybookPass.uniforms["uInkColor"]!.value.copy(graphicsUniforms.uInkColor.value);

  composer.addPass(blitPass);
  composer.addPass(bloomPass);
  composer.addPass(outputPass);
  composer.addPass(storybookPass);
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
    graphicsUniforms.uGouacheStrength.value = p.gouacheStrength;
    graphicsUniforms.uHatchStrength.value = currentTier === "low" ? p.hatchStrength * 0.45 : p.hatchStrength;

    scene.environmentIntensity = currentTier === "low" ? p.envIntensity * 0.6 : p.envIntensity;
    renderer.toneMappingExposure = p.exposure;

    postActive = p.usePost && currentTier !== "low";

    bloomPass.enabled = postActive && p.bloomStrength > 0.001;
    bloomPass.strength = currentTier === "medium" ? p.bloomStrength * 0.78 : p.bloomStrength;
    bloomPass.radius = p.bloomRadius;
    bloomPass.threshold = p.bloomThreshold;

    const u = storybookPass.uniforms;
    u["uInkStrength"]!.value = p.inkStrength;
    u["uInkThickness"]!.value = p.inkThickness;
    u["uInkDetailStrength"]!.value = currentTier === "high" ? p.inkDetailStrength : p.inkDetailStrength * 0.6;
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
    if (depthTexture) {
      depthTexture.image.width = effW;
      depthTexture.image.height = effH;
    }
    sceneRT.setSize(effW, effH);
    composer.setPixelRatio(dpr);
    composer.setSize(w, h);
    bloomPass.resolution.set(effW, effH);
    storybookPass.uniforms["uResolution"]!.value.set(effW, effH);
    storybookPass.uniforms["uDpr"]!.value = dpr;
    fxaaPass.uniforms["resolution"]!.value.set(1 / effW, 1 / effH);
  }

  function setStyle(style: GraphicsStyle, persist = false) {
    if (!(GRAPHICS_STYLE_IDS as readonly string[]).includes(style)) return;
    currentStyle = style;
    void persist;
    syncSettings();
    for (const fn of listeners) fn(currentStyle);
  }

  function cycleStyle(): GraphicsStyle {
    const idx = GRAPHICS_STYLE_IDS.indexOf(currentStyle);
    const next = GRAPHICS_STYLE_IDS[(idx + 1) % GRAPHICS_STYLE_IDS.length]!;
    setStyle(next, false);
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
        renderer.setRenderTarget(sceneRT);
        renderer.clear();
        renderer.render(scene, camera);
        renderer.setRenderTarget(null);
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
      composerRT.dispose();
      sceneRT.dispose();
      depthTexture?.dispose();
      envRT?.dispose();
    },
  };
}
