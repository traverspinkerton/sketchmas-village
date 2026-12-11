import * as THREE from "three";
import { at, merged, paint, box, pineTier, star } from "./village-geometry.ts";
import { mill, coloredPencils, plane, bunting } from "./landmarks.ts";
import type { Theme } from "./theme.ts";
import { graphicsUniforms } from "./graphics.ts";

/** The little village everything lives in. All geometry is procedural. */

export const RING_RADIUS = 17;
export const WORLD_RADIUS = 46;
export const POND = { x: -26, z: 9, r: 5.5 };

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function groundHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const hills = Math.sin(x * 0.15) * Math.cos(z * 0.13) * 0.55 + Math.sin((x + z) * 0.07) * 0.45;
  const pond = smoothstep(POND.r + 1, POND.r + 5, Math.hypot(x - POND.x, z - POND.z));
  // Roll into low foothills beyond the playable area, keeping the skyline visible.
  const rim = smoothstep(WORLD_RADIUS, 72, r) * 4.5;
  return hills * smoothstep(20, 30, r) * pond + rim;
}

export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Small geometry helpers (reusable scratch objects to avoid build-time churn)

const _m4 = new THREE.Matrix4();
const _v3 = new THREE.Vector3();
const _s3 = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _yAxis = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();

function freezeStatic(obj: THREE.Object3D) {
  obj.matrixAutoUpdate = false;
  obj.updateMatrix();
}

export const toonMat = (opts: THREE.MeshLambertMaterialParameters = {}) =>
  new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, ...opts });

interface ClayMatOptions {
  flatShading?: boolean;
  roughness?: number;
  metalness?: number;
  sway?: boolean;
  swayAmp?: number;
  aoMode?: "local" | "world" | "none";
}

/**
 * Tactile storybook / claymation material for village props & architecture.
 * Reacts live to `graphicsUniforms` so switching styles updates instantly.
 */
function clayToonMat(opts: ClayMatOptions = {}): THREE.MeshStandardMaterial {
  const {
    flatShading = true,
    roughness = 0.82,
    metalness = 0.02,
    sway = false,
    swayAmp = 0.085,
    aoMode = "local",
  } = opts;
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading,
    roughness,
    metalness,
    envMapIntensity: 0.35,
  });
  const cacheKey = `sv-clay-v2-${flatShading ? "f" : "s"}-${sway ? "w" : "n"}-${aoMode}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = graphicsUniforms.uTime;
    shader.uniforms.uStyleAmount = graphicsUniforms.uStyleAmount;
    shader.uniforms.uRimStrength = graphicsUniforms.uRimStrength;
    shader.uniforms.uGrainStrength = graphicsUniforms.uGrainStrength;
    shader.uniforms.uAoStrength = graphicsUniforms.uAoStrength;
    shader.uniforms.uWrapStrength = graphicsUniforms.uWrapStrength;
    shader.uniforms.uWindStrength = graphicsUniforms.uWindStrength;
    shader.uniforms.uGouacheStrength = graphicsUniforms.uGouacheStrength;
    shader.uniforms.uHatchStrength = graphicsUniforms.uHatchStrength;
    shader.uniforms.uRimColor = graphicsUniforms.uRimColor;
    shader.uniforms.uShadowTint = graphicsUniforms.uShadowTint;
    shader.uniforms.uInkColor = graphicsUniforms.uInkColor;

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uTime;
        uniform float uWindStrength;
        varying vec3 vSvWorldPos;
        varying float vSvBaseH;
        float svGroundH(vec2 p) {
          float r = length(p);
          float hills = sin(p.x * 0.15) * cos(p.y * 0.13) * 0.55 + sin((p.x + p.y) * 0.07) * 0.45;
          float pond = smoothstep(${POND.r + 1.0}, ${POND.r + 5.0}, length(p - vec2(${POND.x.toFixed(1)}, ${POND.z.toFixed(1)})));
          float rim = smoothstep(44.0, 70.0, r) * (r - 44.0) * 0.55;
          return hills * smoothstep(20.0, 30.0, r) * pond + rim;
        }`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        ${
          sway
            ? `{
          vec2 svOrigin = vec2(modelMatrix[3].x, modelMatrix[3].z);
          #ifdef USE_INSTANCING
            svOrigin += vec2(instanceMatrix[3].x, instanceMatrix[3].z);
          #endif
          float svPhase = svOrigin.x * 0.37 + svOrigin.y * 0.29;
          float svH = max(0.0, position.y - 0.35);
          float svWave = sin(uTime * 1.45 + svPhase + position.y * 0.6);
          float svWave2 = cos(uTime * 1.1 + svPhase * 1.3);
          float svAmp = ${swayAmp.toFixed(4)} * uWindStrength * smoothstep(0.0, 2.2, svH);
          transformed.x += svWave * svAmp;
          transformed.z += svWave2 * svAmp * 0.7;
        }`
            : ""
        }`,
      )
      .replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
        {
          vec4 svWp = vec4(transformed, 1.0);
          #ifdef USE_BATCHING
            svWp = batchingMatrix * svWp;
          #endif
          #ifdef USE_INSTANCING
            svWp = instanceMatrix * svWp;
          #endif
          svWp = modelMatrix * svWp;
          vSvWorldPos = svWp.xyz;
          ${
            aoMode === "local"
              ? "vSvBaseH = position.y;"
              : aoMode === "world"
                ? "vSvBaseH = svWp.y - svGroundH(svWp.xz);"
                : "vSvBaseH = 99.0;"
          }
        }`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uStyleAmount;
        uniform float uRimStrength;
        uniform float uGrainStrength;
        uniform float uAoStrength;
        uniform float uWrapStrength;
        uniform float uGouacheStrength;
        uniform float uHatchStrength;
        uniform vec3 uRimColor;
        uniform vec3 uShadowTint;
        uniform vec3 uInkColor;
        varying vec3 vSvWorldPos;
        varying float vSvBaseH;
        float svHash3(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float svNoise3(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mix(svHash3(i + vec3(0,0,0)), svHash3(i + vec3(1,0,0)), f.x),
                mix(svHash3(i + vec3(0,1,0)), svHash3(i + vec3(1,1,0)), f.x), f.y),
            mix(mix(svHash3(i + vec3(0,0,1)), svHash3(i + vec3(1,0,1)), f.x),
                mix(svHash3(i + vec3(0,1,1)), svHash3(i + vec3(1,1,1)), f.x), f.y),
            f.z
          );
        }`,
      )
      .replace(
        "#include <opaque_fragment>",
        `if (uStyleAmount > 0.01) {
          vec3 svN = normalize(normal);
          vec3 svV = normalize(vViewPosition);
          float svBaseLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          float svLitLuma = dot(outgoingLight, vec3(0.299, 0.587, 0.114));
          float svLightRatio = clamp(svLitLuma / max(0.08, svBaseLuma), 0.0, 1.8);

          // Painterly gouache brushwork + soft illustrated 3-band shading + cool-violet colored shadows
          if (uGouacheStrength > 0.01) {
            float washBroad = svNoise3(vSvWorldPos * 1.15) - 0.5;
            float washBrush = svNoise3(vSvWorldPos * vec3(4.2, 2.8, 4.2)) - 0.5;
            float brushVar = (washBroad * 0.65 + washBrush * 0.35) * 0.24 * uGouacheStrength;
            // Soft stepped storybook shading (warm lit -> midtone -> cozy violet shadow)
            float band1 = smoothstep(0.32, 0.44, svLightRatio + brushVar * 0.5);
            float band2 = smoothstep(0.68, 0.82, svLightRatio + brushVar * 0.4);
            float stepped = 0.46 + band1 * 0.30 + band2 * 0.28;
            float ratioScale = mix(1.0, stepped / max(0.22, svLightRatio), 0.52 * uGouacheStrength);
            outgoingLight *= ratioScale * (1.0 + brushVar);
            // Shift shadowed faces toward painterly cool lavender/indigo instead of dull grey
            float coolShadow = (1.0 - band1) * uGouacheStrength;
            outgoingLight = mix(outgoingLight, outgoingLight * mix(vec3(1.0), uShadowTint * 1.45, 0.48), coolShadow);
          }

          // Tactile clay / hand-painted micro-grain
          float svGrain = (svNoise3(vSvWorldPos * 3.8) - 0.5) * 0.65 + (svNoise3(vSvWorldPos * 11.5) - 0.5) * 0.35;
          outgoingLight *= 1.0 + svGrain * uGrainStrength * 2.1;

          // Soft ground-hugging contact AO so cottages & trees feel nestled into the snow/grass
          float svGroundAo = mix(1.0 - uAoStrength, 1.0, smoothstep(-0.05, 1.35, vSvBaseH));
          outgoingLight = mix(outgoingLight * mix(vec3(1.0), uShadowTint * 1.2, 0.3), outgoingLight, svGroundAo);
          outgoingLight *= svGroundAo;

          // Delicate hand-drawn diagonal pencil hatching inside deeper shadows (Storybook mode)
          if (uHatchStrength > 0.01) {
            float distFadeH = 1.0 - smoothstep(22.0, 62.0, length(vViewPosition));
            float darkMask = (1.0 - smoothstep(0.34, 0.64, svLightRatio * svGroundAo)) * distFadeH;
            if (darkMask > 0.02) {
              vec2 sc = gl_FragCoord.xy;
              float wobble = (svNoise3(vSvWorldPos * 2.5) - 0.5) * 2.6;
              float h1 = smoothstep(0.55, 0.92, sin((sc.x + sc.y) * 0.78 + wobble));
              float h2 = smoothstep(0.65, 0.95, sin((sc.x - sc.y) * 0.72 - wobble));
              float crossMask = (1.0 - smoothstep(0.18, 0.38, svLightRatio * svGroundAo)) * 0.55;
              float hatch = clamp(h1 * 0.7 + h2 * crossMask, 0.0, 1.0) * darkMask * uHatchStrength * 0.34;
              outgoingLight = mix(outgoingLight, outgoingLight * mix(vec3(1.0), uInkColor * 1.15, 0.72), hatch);
            }
          }

          // Velvety clay/felt Fresnel rim highlight (attenuated on white snow caps so they stay crisp)
          float svRim = pow(1.0 - max(dot(svN, svV), 0.0), 2.8);
          float svUpMask = smoothstep(-0.35, 0.75, svN.y);
          float svRimAtten = 1.0 - smoothstep(0.6, 0.96, svBaseLuma) * 0.7;
          outgoingLight += mix(diffuseColor.rgb, uRimColor, 0.55) * svRim * (0.5 + 0.5 * svUpMask) * uRimStrength * 0.42 * svRimAtten;
          // Subtle storybook shadow lift
          outgoingLight += diffuseColor.rgb * uWrapStrength * 0.06 * svRimAtten;
        }
        #include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => cacheKey;
  // Read by the Filament renderer (src/filament/) to rebuild the same material.
  mat.userData.clay = { flatShading, sway, swayAmp, aoMode };
  return mat;
}

let glowTex: THREE.Texture | null = null;
export function glowTexture(): THREE.Texture {
  if (glowTex) return glowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.25, "rgba(255,255,255,0.6)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

function glowSprite(color: THREE.ColorRepresentation, size: number, opacity = 0.8) {
  const s = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTexture(),
      color,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  s.scale.setScalar(size);
  return s;
}

/** Batches multiple world-space additive billboard glows into a single draw call with no point-size clamp. */
function batchedGlowBillboards(positions: Array<[number, number, number]>, color: THREE.ColorRepresentation, size: number, opacity: number) {
  const n = positions.length;
  const pos = new Float32Array(n * 4 * 3);
  const off = new Float32Array(n * 4 * 2);
  const uvs = new Float32Array(n * 4 * 2);
  const idx = new Uint16Array(n * 6);
  const hs = size * 0.5;
  const corners: ReadonlyArray<[number, number, number, number]> = [
    [-hs, -hs, 0, 0],
    [hs, -hs, 1, 0],
    [hs, hs, 1, 1],
    [-hs, hs, 0, 1],
  ];
  for (let i = 0; i < n; i++) {
    const [x, y, z] = positions[i]!;
    const vBase = i * 4;
    for (let c = 0; c < 4; c++) {
      const [ox, oy, u, v] = corners[c]!;
      const p3 = (vBase + c) * 3;
      const p2 = (vBase + c) * 2;
      pos[p3] = x;
      pos[p3 + 1] = y;
      pos[p3 + 2] = z;
      off[p2] = ox;
      off[p2 + 1] = oy;
      uvs[p2] = u;
      uvs[p2 + 1] = v;
    }
    const i6 = i * 6;
    idx[i6] = vBase;
    idx[i6 + 1] = vBase + 1;
    idx[i6 + 2] = vBase + 2;
    idx[i6 + 3] = vBase;
    idx[i6 + 4] = vBase + 2;
    idx[i6 + 5] = vBase + 3;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aOffset", new THREE.BufferAttribute(off, 2));
  geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uMap: { value: glowTexture() },
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
    },
    vertexShader: `
      attribute vec2 aOffset;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        mvPosition.xy += aOffset;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        vec4 tex = texture2D(uMap, vUv);
        gl_FragColor = vec4(uColor * tex.rgb, tex.a * uOpacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  freezeStatic(mesh);
  return mesh;
}

function stripeTexture(a: string, b: string) {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = a;
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = b;
  for (let i = -64; i < 128; i += 32) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 16, 0);
    ctx.lineTo(i + 16 + 64, 64);
    ctx.lineTo(i + 64, 64);
    ctx.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------------------------------------------------------------------------
// Props (split into trunk/caps + tintable foliage so all foliage colors share one InstancedMesh)

function pineParts(theme: Theme, distant = false): { fixed: THREE.BufferGeometry; foliage: THREE.BufferGeometry } {
  const fixed: THREE.BufferGeometry[] = [paint(at(new THREE.CylinderGeometry(0.18, 0.25, 1, 6), 0, 0.5, 0), "#7a4b2a", true)];
  const foliage: THREE.BufferGeometry[] = [];
  const tiers = [
    [1.5, 1.6, 1.5],
    [1.15, 1.4, 2.4],
    [0.8, 1.2, 3.2],
  ] as const;
  // Preserve indices for the many copies of these curved skirts. Distant trees
  // have the same silhouette but skip the rolled lip, which is subpixel there.
  const skirt = (r: number, h: number) => distant
    ? new THREE.ConeGeometry(r, h, 7).translate(0, h / 2, 0)
    : pineTier(r, h, 10);
  for (const [r, h, y] of tiers) {
    foliage.push(paint(at(skirt(r, h), 0, y - 0.5 * h, 0), "#ffffff", true));
    if (theme.snowCaps) fixed.push(paint(at(skirt(r * 0.87, h * 0.82), 0, y - h * 0.25, 0), "#f4faff", true));
  }
  return { fixed: merged(fixed), foliage: merged(foliage) };
}

function roundTreeParts(lowDetail = false): { fixed: THREE.BufferGeometry; foliage: THREE.BufferGeometry } {
  const fixed = paint(at(new THREE.CylinderGeometry(0.2, 0.3, 1.8, 6), 0, 0.9, 0), "#8a5a35");
  const blobs = [
    [0, 2.4, 0, 1.25],
    [0.7, 2.0, 0.3, 0.85],
    [-0.65, 2.1, -0.2, 0.9],
    [0.1, 3.1, -0.1, 0.8],
  ] as const;
  const foliage: THREE.BufferGeometry[] = [];
  for (const [x, y, z, r] of blobs) {
    const g = lowDetail ? new THREE.DodecahedronGeometry(r, 0) : new THREE.IcosahedronGeometry(r, 1);
    foliage.push(paint(at(g, x, y, z), "#ffffff"));
  }
  return { fixed, foliage: merged(foliage) };
}

function houseParts(theme: Theme, wall: string, roof: string, clock: boolean) {
  const parts: THREE.BufferGeometry[] = [];
  // Cozy stone foundation plinth & front doorstep
  parts.push(paint(at(new THREE.BoxGeometry(4.24, 0.36, 3.84), 0, 0.18, 0), "#9e98a6"));
  parts.push(paint(at(new THREE.BoxGeometry(1.26, 0.18, 0.56), 0, 0.09, 2.02), "#b4aebc"));
  // Cottage walls + timber corner posts
  parts.push(paint(at(new THREE.BoxGeometry(4, 3, 3.6), 0, 1.5, 0), wall));
  for (const [cx, cz] of [[-2.0, -1.8], [2.0, -1.8], [-2.0, 1.8], [2.0, 1.8]] as const) {
    parts.push(paint(at(new THREE.BoxGeometry(0.18, 2.86, 0.18), cx, 1.58, cz), "#7a4e36"));
  }
  // A gabled roof. Its eaves and snow cover share the pitch of the triangular end walls.
  const pitch = Math.atan(0.94);
  const gable = new THREE.Shape();
  gable.moveTo(-2, 0);
  gable.lineTo(0, 1.88);
  gable.lineTo(2, 0);
  gable.closePath();
  parts.push(
    paint(at(new THREE.ExtrudeGeometry(gable, { depth: 3.6, bevelEnabled: false }), 0, 3, -1.8), wall),
    box("#7a4e36", 4.36, 0.2, 3.96, 0, 2.94, 0),
  );
  for (const side of [-1, 1]) {
    const slope = [
      box(roof, 3.46, 0.33, 4.58, 0, 0, 0, 0.11),
      box("#fff2d2", 3.44, 0.13, 0.1, 0, 0, 2.29),
    ];
    if (theme.snowCaps) {
      slope.push(box("#ffffff", 3.54, 0.32, 4.66, 0, 0.26, 0, 0.15));
    } else {
      for (let j = 0; j < 5; j++) {
        slope.push(box(roof, 0.13, 0.09, 4.48, (j - 2) * 0.68, 0.16, 0));
      }
    }
    parts.push(merged(slope).rotateZ(-side * pitch).translate(side * 1.16, 3.8, 0));
  }
  // The village clock and little star medallions sit below the ridge.
  const badge = [
    paint(at(new THREE.CylinderGeometry(0.59, 0.59, 0.18, 20), 0, 3.67, 1.87, 0, Math.PI / 2), "#7c3b2b"),
    paint(at(new THREE.CylinderGeometry(0.5, 0.5, 0.06, 20), 0, 3.67, 1.98, 0, Math.PI / 2), clock ? "#fff4cf" : roof),
  ];
  if (clock) {
    for (let i = 0; i < 12; i++) {
      badge.push(box("#663c35", 0.04, 0.09, 0.03, 0, 0.4, 0).rotateZ(i * Math.PI / 6).translate(0, 3.67, 2.02));
    }
    badge.push(
      box("#382542", 0.066, 0.34, 0.05, 0, 0.14, 0).rotateZ(-1.02).translate(0, 3.67, 2.03),
      box("#382542", 0.066, 0.26, 0.05, 0, 0.1, 0).rotateZ(1.04).translate(0, 3.67, 2.03),
      paint(at(star(0.12, 0.06), 0, 3.67, 2.08), "#f5971d"),
    );
  } else {
    badge.push(paint(at(star(0.37, 0.08), 0, 3.67, 2.04), "#ffcb48"));
  }
  parts.push(...badge);
  // Chimney, front door with a striped awning, and a brass handle.
  parts.push(
    box("#b5654a", 0.62, 1.65, 0.62, 1.1, 4.42, -0.6),
    box("#8c4a35", 0.76, 0.16, 0.76, 1.1, 5.2, -0.6),
    box("#693624", 1.3, 2.28, 0.15, 0, 1.14, 1.82, 0.07),
    box(roof, 1.08, 2.04, 0.14, 0, 1.1, 1.92, 0.07),
    paint(at(new THREE.SphereGeometry(0.1, 8, 6), 0.37, 1.04, 2.01), "#ffc236"),
  );
  if (theme.snowCaps) parts.push(box("#ffffff", 0.78, 0.16, 0.78, 1.1, 5.34, -0.6, 0.08));
  for (let i = -3; i <= 3; i++) {
    const stripe = i % 2 ? roof : "#fff3cd";
    const strip = box(stripe, 0.25, 0.11, 0.86, 0, 0, 0);
    parts.push(at(strip, i * 0.25, 2.52, 2.17, 0, 0.29));
    parts.push(box(stripe, 0.25, 0.22, 0.14, i * 0.25, 2.33, 2.54, 0.06));
  }
  // Framed windows with cross mullions + little window sills
  const addWindowFrame = (x: number, y: number, z: number, ry: number) => {
    const f: THREE.BufferGeometry[] = [
      paint(at(new THREE.BoxGeometry(0.96, 0.1, 0.12), 0, 0.44, 0.02), "#7a4e36"),
      paint(at(new THREE.BoxGeometry(0.96, 0.12, 0.18), 0, -0.44, 0.04), "#7a4e36"),
      paint(at(new THREE.BoxGeometry(0.1, 0.92, 0.12), -0.44, 0, 0.02), "#7a4e36"),
      paint(at(new THREE.BoxGeometry(0.1, 0.92, 0.12), 0.44, 0, 0.02), "#7a4e36"),
      paint(at(new THREE.BoxGeometry(0.84, 0.06, 0.08), 0, 0, 0.03), "#7a4e36"),
      paint(at(new THREE.BoxGeometry(0.06, 0.84, 0.08), 0, 0, 0.03), "#7a4e36"),
    ];
    if (theme.snowCaps) f.push(paint(at(new THREE.BoxGeometry(0.92, 0.08, 0.16), 0, -0.35, 0.07), "#ffffff"));
    parts.push(at(merged(f), x, y, z, ry));
  };
  addWindowFrame(-1.35, 1.7, 1.81, 0);
  addWindowFrame(1.35, 1.7, 1.81, 0);
  addWindowFrame(2.01, 1.7, 0, Math.PI / 2);
  addWindowFrame(-2.01, 1.7, 0, -Math.PI / 2);
  // Planters underneath the front windows, with winter berry bushes or seasonal blooms.
  for (const side of [-1, 1]) {
    const x = side * 1.36;
    parts.push(box("#ad5937", 1.04, 0.27, 0.44, x, 1.06, 1.94, 0.055));
    for (let j = -1; j <= 1; j++) {
      parts.push(
        paint(at(new THREE.IcosahedronGeometry(0.21, 0), x + j * 0.32, 1.24, 2.0), "#339756"),
        paint(at(new THREE.IcosahedronGeometry(0.1, 0), x + j * 0.32, 1.32, 2.14), theme.accents[j + 1]!),
      );
    }
  }
  if (theme.id === "christmas") {
    parts.push(paint(at(new THREE.TorusGeometry(0.28, 0.09, 6, 12), 0, 1.49, 2.02), "#2e7d4f"));
    parts.push(paint(at(new THREE.SphereGeometry(0.1, 6, 5), 0, 1.24, 2.1), "#e63946"));
  }
  return merged(parts);
}

function windowGeometry() {
  return merged([
    at(new THREE.PlaneGeometry(0.8, 0.8), -1.35, 1.7, 1.81),
    at(new THREE.PlaneGeometry(0.8, 0.8), 1.35, 1.7, 1.81),
    at(new THREE.PlaneGeometry(0.8, 0.8), 2.01, 1.7, 0, Math.PI / 2),
    at(new THREE.PlaneGeometry(0.8, 0.8), -2.01, 1.7, 0, -Math.PI / 2),
  ]);
}

function snowmanGeometry() {
  return merged([
    paint(at(new THREE.IcosahedronGeometry(0.75, 2), 0, 0.65, 0), "#ffffff"),
    paint(at(new THREE.IcosahedronGeometry(0.55, 2), 0, 1.65, 0), "#ffffff"),
    paint(at(new THREE.IcosahedronGeometry(0.4, 2), 0, 2.4, 0), "#ffffff"),
    paint(at(new THREE.ConeGeometry(0.08, 0.45, 6), 0, 2.4, 0.55, 0, Math.PI / 2), "#ff8c1a"),
    paint(at(new THREE.SphereGeometry(0.05, 6, 5), -0.14, 2.52, 0.34), "#222222"),
    paint(at(new THREE.SphereGeometry(0.05, 6, 5), 0.14, 2.52, 0.34), "#222222"),
    paint(at(new THREE.TorusGeometry(0.42, 0.1, 6, 12), 0, 2.08, 0, 0, Math.PI / 2), "#e63946"),
    paint(at(new THREE.CylinderGeometry(0.3, 0.3, 0.45, 10), 0, 2.95, 0), "#222222"),
    paint(at(new THREE.CylinderGeometry(0.48, 0.48, 0.05, 10), 0, 2.74, 0), "#222222"),
    paint(at(new THREE.CylinderGeometry(0.31, 0.31, 0.1, 10), 0, 2.8, 0), "#e63946"),
    paint(at(new THREE.SphereGeometry(0.06, 6, 5), 0, 1.75, 0.53), "#222222"),
    paint(at(new THREE.SphereGeometry(0.06, 6, 5), 0, 1.5, 0.54), "#222222"),
  ]);
}

function presentGeometry(color: string, ribbon: string, w: number, h: number, d: number) {
  return merged([
    box(color, w, h, d, 0, h / 2, 0, 0.06),
    box(color, w + 0.07, 0.15, d + 0.07, 0, h - 0.09, 0, 0.035),
    paint(at(new THREE.BoxGeometry(w + 0.02, h + 0.02, 0.12), 0, h / 2, 0), ribbon),
    paint(at(new THREE.BoxGeometry(0.12, h + 0.02, d + 0.02), 0, h / 2, 0), ribbon),
    paint(at(new THREE.TorusGeometry(0.13, 0.045, 5, 8), -0.1, h + 0.08, 0, 0, 0, 0.5), ribbon),
    paint(at(new THREE.TorusGeometry(0.13, 0.045, 5, 8), 0.1, h + 0.08, 0, 0, 0, -0.5), ribbon),
  ]);
}

function pumpkinGeometry() {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const g = new THREE.SphereGeometry(0.42, 7, 6);
    g.scale(0.7, 0.85, 1);
    parts.push(paint(at(g, Math.cos(a) * 0.2, 0.36, Math.sin(a) * 0.2, -a), "#ff7b00"));
  }
  parts.push(paint(at(new THREE.CylinderGeometry(0.05, 0.07, 0.25, 6), 0, 0.78, 0, 0, 0.2), "#4a7c2a"));
  return merged(parts);
}

function flowerParts(): { fixed: THREE.BufferGeometry; petals: THREE.BufferGeometry } {
  const fixedParts: THREE.BufferGeometry[] = [
    paint(at(new THREE.CylinderGeometry(0.03, 0.03, 0.6, 4), 0, 0.3, 0), "#4a9c3a"),
    paint(at(new THREE.OctahedronGeometry(0.08, 0), 0, 0.65, 0), "#ffd166"),
  ];
  const petalParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2;
    const g = new THREE.OctahedronGeometry(0.12, 0);
    g.scale(1, 0.4, 1);
    petalParts.push(paint(at(g, Math.cos(a) * 0.13, 0.62, Math.sin(a) * 0.13), "#ffffff"));
  }
  return { fixed: merged(fixedParts), petals: merged(petalParts) };
}

function candyCaneGeometry() {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 8; i++) pts.push(new THREE.Vector3(0, (i / 8) * 2.2, 0));
  for (let i = 1; i <= 10; i++) {
    const a = (i / 10) * Math.PI;
    pts.push(new THREE.Vector3(0.4 - Math.cos(a) * 0.4, 2.2 + Math.sin(a) * 0.4, 0));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, 28, 0.14, 8, false);
}

// ---------------------------------------------------------------------------

export interface Collider {
  x: number;
  z: number;
  r: number;
  /** Optional base Y & occluder height for analytical camera-occlusion ray checks. */
  y?: number;
  h?: number;
}

export interface WorldHandle {
  colliders: Collider[];
  /** Solid things the camera shouldn't pass through. */
  occluders: THREE.Object3D[];
  update(t: number, dt: number, focus: THREE.Vector3): void;
  sun: THREE.DirectionalLight;
  setViewportHeight(pixelHeight: number): void;
  setParticleRatio(ratio: number): void;
  setShadowBounds(radius: number): void;
}

export function buildWorld(scene: THREE.Scene, theme: Theme): WorldHandle {
  const rand = rng(1225);
  const colliders: Collider[] = [];
  const occluders: THREE.Object3D[] = [];
  const animators: Array<(t: number, dt: number, focus: THREE.Vector3) => void> = [];
  const isXmas = theme.id === "christmas";
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)]!;

  // Shared tactile clay/storybook materials across static village geometry
  const flatToonMat = clayToonMat({ flatShading: true, roughness: 0.82, aoMode: "local" });
  const worldClayMat = clayToonMat({ flatShading: true, roughness: 0.82, aoMode: "world" });
  const smoothToonMat = clayToonMat({ flatShading: false, roughness: 0.72, aoMode: "local" });
  const swayFoliageMat = clayToonMat({ flatShading: !theme.pines, roughness: 0.85, sway: true, swayAmp: 0.08, aoMode: "local" });
  const swayFlowerMat = clayToonMat({ flatShading: true, roughness: 0.78, sway: true, swayAmp: 0.06, aoMode: "local" });
  const mountainMat = clayToonMat({ flatShading: true, roughness: 0.9, aoMode: "none" });

  // --- Painterly Sky Dome (gradient + sun/moon halo + drifting clouds + stars) ---
  const sunDir = new THREE.Vector3(18, 30, 14).normalize();
  const isSpooky = theme.id === "halloween";
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(220, 28, 18),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: new THREE.Color(theme.sky.top) },
        horizon: { value: new THREE.Color(theme.sky.horizon) },
        bottom: { value: new THREE.Color(theme.sky.bottom) },
        uSunDir: { value: sunDir },
        uSunColor: { value: new THREE.Color(isSpooky ? "#ffd7a8" : theme.sun.color) },
        uTime: graphicsUniforms.uTime,
        uStyleAmount: graphicsUniforms.uStyleAmount,
        uStarAmt: { value: isSpooky ? 0.9 : isXmas ? 0.4 : 0.0 },
      },
      vertexShader: `
        varying vec3 vP;
        void main() {
          vP = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 top;
        uniform vec3 horizon;
        uniform vec3 bottom;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uTime;
        uniform float uStyleAmount;
        uniform float uStarAmt;
        varying vec3 vP;

        float hash2(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.345);
          return fract(p.x * p.y);
        }
        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash2(i), hash2(i + vec2(1.0, 0.0)), f.x),
            mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }
        float fbm(vec2 p) {
          float s = 0.0;
          float a = 0.52;
          mat2 m = mat2(0.8, 0.6, -0.6, 0.8);
          for (int i = 0; i < 4; i++) {
            s += a * vnoise(p);
            p = m * p * 2.03 + vec2(13.1, 7.7);
            a *= 0.5;
          }
          return s;
        }

        void main() {
          vec3 dir = normalize(vP);
          float h = dir.y;
          vec3 c = h > 0.0
            ? mix(horizon, top, pow(smoothstep(0.0, 0.72, h), 0.78))
            : mix(horizon, bottom, smoothstep(0.0, -0.2, h));

          if (uStyleAmount > 0.01) {
            // Soft warm sun / harvest moon disc + atmospheric halo
            float sunDot = max(dot(dir, uSunDir), 0.0);
            float halo = pow(sunDot, 8.0) * 0.18 + pow(sunDot, 48.0) * 0.32;
            float disc = smoothstep(0.9968, 0.9993, sunDot) * 1.45;
            c += uSunColor * (halo + disc) * uStyleAmount;

            // Subtle twinkling stars near zenith on cozy evening/night themes
            if (uStarAmt > 0.01 && h > 0.12) {
              vec2 starUv = dir.xz / (h + 0.35) * 42.0;
              vec2 cell = floor(starUv);
              vec2 f = fract(starUv) - 0.5;
              float rnd = hash2(cell);
              if (rnd > 0.965) {
                float d = length(f);
                float twinkle = 0.55 + 0.45 * sin(uTime * (2.0 + rnd * 4.0) + rnd * 60.0);
                float star = smoothstep(0.16, 0.02, d) * smoothstep(0.14, 0.48, h) * twinkle * uStarAmt;
                c += vec3(1.0, 0.96, 0.88) * star * 0.85 * uStyleAmount;
              }
            }

            // Drifting painterly storybook clouds (kept below bloom threshold so sky stays pastel)
            if (h > 0.03) {
              vec2 cloudUv = dir.xz / (h + 0.22) * 1.15 + vec2(uTime * 0.0085, uTime * 0.003);
              float n1 = fbm(cloudUv);
              float n2 = fbm(cloudUv * 1.85 - vec2(uTime * 0.005, 2.3));
              float density = smoothstep(0.52, 0.78, n1 * 0.72 + n2 * 0.32);
              float horizonFade = smoothstep(0.03, 0.24, h) * (1.0 - smoothstep(0.75, 0.98, h) * 0.35);
              float cloudMask = density * horizonFade * 0.62 * uStyleAmount;
              vec3 cloudLight = mix(vec3(0.92, 0.9, 0.92), uSunColor * 0.95, 0.25 + 0.3 * pow(sunDot, 3.0));
              vec3 cloudShadow = mix(horizon, top, 0.34);
              vec3 cloudCol = mix(cloudShadow, cloudLight, smoothstep(0.45, 0.78, n1 + pow(sunDot, 4.0) * 0.16));
              c = mix(c, cloudCol, cloudMask);
            }
          }

          gl_FragColor = vec4(c, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    }),
  );
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  sky.name = "sky"; // follows the player (native assets look it up by name)
  scene.add(sky);
  const fogNear = 40, fogFar = 168;
  scene.fog = new THREE.Fog(theme.fog, fogNear, fogFar);

  // --- Cozy Three-Point Lighting (Hemi + Sun + Soft Bounce Rim) ------------
  const hemi = new THREE.HemisphereLight(theme.hemi.sky, theme.hemi.ground, theme.hemi.intensity * 1.05);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(theme.sun.color, theme.sun.intensity);
  sun.position.set(18, 30, 14);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  const sc = sun.shadow.camera;
  sc.left = -26; sc.right = 26; sc.top = 26; sc.bottom = -26; sc.near = 2; sc.far = 82;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.035;
  scene.add(sun, sun.target);

  // Subtle opposite-side pastel bounce light so shaded faces stay cozy without flattening snow shadows
  const bounceLight = new THREE.DirectionalLight(
    isSpooky ? "#a882e8" : theme.snowCaps ? "#9eb8ee" : "#ffdcb8",
    0.33,
  );
  bounceLight.position.set(-22, 14, -18);
  scene.add(bounceLight);

  const houseAngles = [0.45, 1.95, 3.55, 5.05];
  const millX = -19, millZ = -29;
  const millAngle = Math.atan2(millZ, millX);
  const trails = [...houseAngles, millAngle].map((a) => ({
    dx: Math.cos(a), dz: Math.sin(a), end: a === millAngle ? Math.hypot(millX, millZ) : 28,
  }));

  // --- Ground (center-weighted grid + sparkling snow / painterly meadow shader) -
  const size = 240;
  const half = size * 0.5;
  const ground = new THREE.PlaneGeometry(size, size, 108, 108);
  ground.rotateX(-Math.PI / 2);
  const pos = ground.attributes.position!;
  const colors = new Float32Array(pos.count * 3);
  const cBase = new THREE.Color(theme.ground), cShade = new THREE.Color(theme.groundShade), cPath = new THREE.Color(theme.path);
  const tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const ux = pos.getX(i) / half;
    const uz = pos.getZ(i) / half;
    const x = Math.sign(ux) * (0.4 * Math.abs(ux) + 0.6 * ux * ux) * half;
    const z = Math.sign(uz) * (0.4 * Math.abs(uz) + 0.6 * uz * uz) * half;
    pos.setXYZ(i, x, groundHeight(x, z), z);
    const n = Math.sin(x * 0.31 + Math.cos(z * 0.23) * 2) * 0.5 + 0.5;
    tmp.copy(cBase).lerp(cShade, n * 0.55);
    const radius = Math.hypot(x, z);
    const ring = Math.abs(radius - RING_RADIUS);
    tmp.lerp(cPath, 1 - smoothstep(1.4, 2.0, ring));
    // Warm footpaths branch from the ring road to each doorstep.
    if (radius > 5.4 && radius < 36) {
      for (const trail of trails) {
        const along = trail.dx * x + trail.dz * z;
        if (along < 0 || along > trail.end) continue;
        const across = Math.abs(trail.dz * x - trail.dx * z);
        tmp.lerp(cPath, (1 - smoothstep(0.85, 2.12, across)) * (radius > RING_RADIUS ? 1 : 0.74));
      }
    }
    if (radius < 12) {
      tmp.lerp(cPath, 0.7 * (1 - smoothstep(5.4, 7.4, radius)));
    }
    const k = i * 3;
    colors[k] = tmp.r;
    colors[k + 1] = tmp.g;
    colors[k + 2] = tmp.b;
  }
  ground.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  ground.computeVertexNormals();
  ground.computeBoundingSphere();

  const groundMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: theme.snowCaps ? 0.9 : 0.92,
    metalness: 0.0,
    envMapIntensity: 0.08,
  });
  const isSnowGround = theme.snowCaps ? 1.0 : 0.0;
  groundMat.onBeforeCompile = (shader) => {
    shader.uniforms.uStyleAmount = graphicsUniforms.uStyleAmount;
    shader.uniforms.uGrainStrength = graphicsUniforms.uGrainStrength;
    shader.uniforms.uGouacheStrength = graphicsUniforms.uGouacheStrength;
    shader.uniforms.uHatchStrength = graphicsUniforms.uHatchStrength;
    shader.uniforms.uShadowTint = graphicsUniforms.uShadowTint;
    shader.uniforms.uInkColor = graphicsUniforms.uInkColor;
    shader.uniforms.uIsSnow = { value: isSnowGround };
    shader.uniforms.uSunDir = { value: sunDir };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vGrdPos;")
      .replace(
        "#include <worldpos_vertex>",
        "#include <worldpos_vertex>\nvGrdPos = (modelMatrix * vec4(transformed, 1.0)).xyz;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uStyleAmount;
        uniform float uGrainStrength;
        uniform float uGouacheStrength;
        uniform float uHatchStrength;
        uniform vec3 uShadowTint;
        uniform vec3 uInkColor;
        uniform float uIsSnow;
        uniform vec3 uSunDir;
        varying vec3 vGrdPos;
        float gHash(vec2 p) {
          p = fract(p * vec2(234.34, 435.345));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }
        vec2 gHash2(vec2 p) {
          return vec2(gHash(p), gHash(p + vec2(37.2, 17.9)));
        }
        float gNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(gHash(i), gHash(i + vec2(1.0, 0.0)), f.x),
            mix(gHash(i + vec2(0.0, 1.0)), gHash(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }
        // Returns vec2(edgeDist, cellId) for hand-painted storybook cobblestones
        vec2 gCobble(vec2 p) {
          vec2 ip = floor(p);
          vec2 fp = fract(p);
          float d1 = 8.0, d2 = 8.0;
          float id = 0.0;
          for (int y = -1; y <= 1; y++) {
            for (int x = -1; x <= 1; x++) {
              vec2 nb = vec2(float(x), float(y));
              vec2 rnd = gHash2(ip + nb);
              vec2 pt = nb + 0.18 + 0.64 * rnd - fp;
              float d = dot(pt, pt);
              if (d < d1) {
                d2 = d1;
                d1 = d;
                id = rnd.x;
              } else if (d < d2) {
                d2 = d;
              }
            }
          }
          return vec2(sqrt(d2) - sqrt(d1), id);
        }`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        if (uStyleAmount > 0.01) {
          float ringDist = abs(length(vGrdPos.xz) - ${RING_RADIUS.toFixed(1)});
          float pathMask = 1.0 - smoothstep(1.32, 2.02, ringDist);
          // Painterly watercolor ground wash
          float nBroad = gNoise(vGrdPos.xz * 0.22);
          float nMed = gNoise(vGrdPos.xz * 0.65);
          float nFine = gNoise(vGrdPos.xz * 2.6);
          float terrainVar = (nBroad - 0.5) * (0.09 + 0.08 * uGouacheStrength) + (nMed - 0.5) * 0.09 + (nFine - 0.5) * 0.05;

          // Hand-painted rounded storybook cobblestones along the ring road
          vec2 cob = gCobble(vGrdPos.xz * 1.45);
          float mortar = 1.0 - smoothstep(0.04, 0.14, cob.x);
          float stoneTint = (cob.y - 0.5) * 0.22;
          float pathVar = stoneTint - mortar * (0.14 + 0.12 * uGouacheStrength);

          diffuseColor.rgb *= 1.0 + mix(terrainVar, pathVar, pathMask) * uStyleAmount;
          // Delicate inked/shaded border along the edges of the cobblestone path
          float edgeLine = smoothstep(1.28, 1.65, ringDist) * (1.0 - smoothstep(1.65, 2.08, ringDist));
          diffuseColor.rgb *= 1.0 - edgeLine * (0.09 + 0.07 * uGouacheStrength) * uStyleAmount;
        }`,
      )
      .replace(
        "#include <opaque_fragment>",
        `if (uStyleAmount > 0.01) {
          float grdBaseLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          float grdLitLuma = dot(outgoingLight, vec3(0.299, 0.587, 0.114));
          float grdRatio = clamp(grdLitLuma / max(0.08, grdBaseLuma), 0.0, 1.6);

          // Cool illustrated lavender tint + delicate pencil hatching inside cast shadows on snow/meadow
          if (uGouacheStrength > 0.01) {
            float shadowArea = 1.0 - smoothstep(0.45, 0.72, grdRatio);
            outgoingLight = mix(outgoingLight, outgoingLight * mix(vec3(1.0), uShadowTint * 1.42, 0.42), shadowArea * uGouacheStrength);
            if (uHatchStrength > 0.01 && shadowArea > 0.05) {
              float distFadeG = 1.0 - smoothstep(18.0, 52.0, length(cameraPosition - vGrdPos));
              vec2 sc = gl_FragCoord.xy;
              float wob = (gNoise(vGrdPos.xz * 2.2) - 0.5) * 2.4;
              float hLine = smoothstep(0.56, 0.92, sin((sc.x + sc.y) * 0.74 + wob));
              float hAmt = hLine * shadowArea * distFadeG * uHatchStrength * 0.24;
              outgoingLight = mix(outgoingLight, outgoingLight * mix(vec3(1.0), uInkColor * 1.2, 0.65), hAmt);
            }
          }

          if (uIsSnow > 0.5) {
            // View-dependent snow crystal sparkles glistening in sunlight
            vec3 svViewDir = normalize(cameraPosition - vGrdPos);
            float ringDist2 = abs(length(vGrdPos.xz) - ${RING_RADIUS.toFixed(1)});
            float snowMask = smoothstep(1.3, 2.1, ringDist2);
            float distFade = 1.0 - smoothstep(16.0, 42.0, length(cameraPosition - vGrdPos));
            vec2 cell = floor(vGrdPos.xz * 7.5);
            float r1 = gHash(cell);
            float r2 = gHash(cell + 19.37);
            vec3 flakeN = normalize(vec3((r1 - 0.5) * 1.2, 1.0, (r2 - 0.5) * 1.2));
            vec3 halfV = normalize(uSunDir + svViewDir);
            float glint = pow(max(dot(flakeN, halfV), 0.0), 48.0);
            float sparkle = step(0.86, r1) * glint * snowMask * distFade * uStyleAmount;
            outgoingLight += vec3(0.95, 1.0, 1.15) * sparkle * 0.65;
          }
        }
        #include <opaque_fragment>`,
      );
  };
  groundMat.customProgramCacheKey = () => `sv-ground-v2-${theme.snowCaps ? "snow" : "grass"}`;

  const groundMesh = new THREE.Mesh(ground, groundMat);
  groundMesh.receiveShadow = true;
  freezeStatic(groundMesh);
  scene.add(groundMesh);

  // --- Pond (animated storybook water ripples OR crystalline frosted ice) ---
  const pondMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    uniforms: {
      uTime: graphicsUniforms.uTime,
      uStyleAmount: graphicsUniforms.uStyleAmount,
      uFrozen: { value: theme.pondFrozen ? 1.0 : 0.0 },
      uShallow: { value: new THREE.Color(theme.pondFrozen ? "#dff5ff" : "#7ad4f0") },
      uDeep: { value: new THREE.Color(theme.pondFrozen ? "#8ac9e8" : "#2f8fc4") },
      uSkyColor: { value: new THREE.Color(theme.sky.horizon) },
      uSunDir: { value: sunDir },
      uFogColor: { value: new THREE.Color(theme.fog) },
      uFogNear: { value: fogNear },
      uFogFar: { value: fogFar },
    },
    vertexShader: `
      varying vec2 vLocal;
      varying vec3 vWorld;
      varying float vFogDepth;
      void main() {
        vLocal = position.xy;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vec4 mv = viewMatrix * wp;
        vFogDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uStyleAmount;
      uniform float uFrozen;
      uniform vec3 uShallow;
      uniform vec3 uDeep;
      uniform vec3 uSkyColor;
      uniform vec3 uSunDir;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      varying vec2 vLocal;
      varying vec3 vWorld;
      varying float vFogDepth;

      void main() {
        float distNorm = clamp(length(vLocal) / ${POND.r.toFixed(2)}, 0.0, 1.0);
        vec3 viewDir = normalize(cameraPosition - vWorld);
        float fresnel = pow(1.0 - max(viewDir.y, 0.0), 3.0);

        vec3 col;
        float alpha = 0.94;
        if (uFrozen > 0.5) {
          // Translucent turquoise frosted ice with subtle skate swirls & sparkle
          col = mix(uDeep, uShallow, pow(distNorm, 1.4));
          float swirl = sin(vLocal.x * 2.1 + sin(vLocal.y * 1.9)) * sin(vLocal.y * 2.5 - vLocal.x * 1.4);
          float frost = smoothstep(0.62, 0.98, distNorm) * 0.45 + smoothstep(0.65, 0.95, swirl) * 0.14 * uStyleAmount;
          col = mix(col, vec3(0.95, 0.98, 1.0), frost);
          col = mix(col, uSkyColor * 1.15, fresnel * 0.42);
          vec3 halfV = normalize(uSunDir + viewDir);
          float spec = pow(max(halfV.y, 0.0), 64.0) * 0.55;
          col += vec3(1.0, 0.99, 0.96) * spec * (0.5 + 0.5 * uStyleAmount);
        } else {
          // Animated cozy water ripples, caustics & shoreline foam ring
          float r = length(vLocal);
          float wave1 = sin(r * 3.6 - uTime * 2.0 + sin(vLocal.x * 1.3) * 0.8);
          float wave2 = cos(vLocal.x * 2.8 + uTime * 1.3) * sin(vLocal.y * 2.6 - uTime * 1.1);
          vec3 n = normalize(vec3((wave1 + wave2) * 0.06 * uStyleAmount, 1.0, (wave2 - wave1) * 0.06 * uStyleAmount));
          col = mix(uDeep, uShallow, pow(distNorm, 1.35));
          // Gentle sunlit caustic bands
          float caustic = smoothstep(0.55, 0.95, (wave1 * 0.5 + 0.5) * (wave2 * 0.5 + 0.5));
          col += vec3(0.28, 0.42, 0.48) * caustic * 0.35 * uStyleAmount;
          // Sky reflection + sun sparkle
          col = mix(col, uSkyColor * 1.12, fresnel * 0.55);
          vec3 halfV = normalize(uSunDir + viewDir);
          float spec = pow(max(dot(n, halfV), 0.0), 72.0);
          col += vec3(1.0, 0.97, 0.9) * spec * 0.85 * (0.4 + 0.6 * uStyleAmount);
          // Soft animated shoreline foam
          float foam = smoothstep(0.84 + sin(uTime * 1.8 + vLocal.x * 2.0) * 0.025, 0.98, distNorm);
          col = mix(col, vec3(0.96, 0.99, 1.0), foam * 0.65 * uStyleAmount);
          alpha = mix(0.88, 0.96, distNorm);
        }

        float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
        col = mix(col, uFogColor, fogFactor);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const pond = new THREE.Mesh(new THREE.CircleGeometry(POND.r, 36), pondMat);
  pond.rotation.x = -Math.PI / 2;
  pond.position.set(POND.x, groundHeight(POND.x, POND.z) + 0.04, POND.z);
  freezeStatic(pond);
  scene.add(pond);
  const pondRim = new THREE.Mesh(
    new THREE.TorusGeometry(POND.r + 0.1, 0.35, 6, 36),
    new THREE.MeshStandardMaterial({ color: theme.pondFrozen ? "#ffffff" : "#a8a29e", roughness: 0.85 }),
  );
  pondRim.rotation.x = -Math.PI / 2;
  pondRim.position.copy(pond.position);
  pondRim.scale.z = 0.4;
  pondRim.receiveShadow = true;
  freezeStatic(pondRim);
  scene.add(pondRim);

  // --- Centrepiece tree ----------------------------------------------------
  const center = new THREE.Group();
  scene.add(center);
  colliders.push({ x: 0, z: 0, r: 3.6, y: groundHeight(0, 0), h: 11 });
  const fairyLights: { pos: number[]; col: number[]; phase: number[] } = { pos: [], col: [], phase: [] };
  if (theme.pines) {
    const parts: THREE.BufferGeometry[] = [paint(at(new THREE.CylinderGeometry(0.5, 0.7, 2, 8), 0, 1, 0), "#6d4326")];
    const tiers = 5;
    for (let i = 0; i < tiers; i++) {
      const r = 4.2 - i * 0.75, h = 3.2 - i * 0.3, y = 2.4 + i * 1.75;
      parts.push(paint(at(pineTier(r, h, 32), 0, y - 0.4, 0), theme.foliage[i % 2]!));
      if (theme.snowCaps) parts.push(paint(at(pineTier(r * 0.86, h * 0.8, 32), 0, y + 0.38, 0), "#f6faff"));
      // Gently sagging strings with solid bulbs remain visible in daylight.
      const lights: THREE.Vector3[] = [];
      for (let k = 0; k < 48; k++) {
        const a = k * Math.PI / 24;
        const yOffset = 0.14 * Math.sin(a * 6 + i);
        const bulbR = r + 0.07;
        const point = new THREE.Vector3(Math.sin(a) * bulbR, y - 0.28 + yOffset, Math.cos(a) * bulbR);
        lights.push(point);
        if (k % 2 === 0) {
          const color = (k / 2 + i) % 2 ? "#ffc133" : theme.accents[(k / 2 + i) % theme.accents.length]!;
          parts.push(paint(at(new THREE.SphereGeometry(0.105, 6, 4), point.x, point.y - 0.05, point.z), color));
        }
      }
      const cable = new THREE.CatmullRomCurve3(lights, true);
      parts.push(paint(new THREE.TubeGeometry(cable, 48, 0.033, 4, true), "#ffb32b"));
    }
    const tree = new THREE.Mesh(merged(parts), smoothToonMat);
    tree.castShadow = tree.receiveShadow = true;
    freezeStatic(tree);
    center.add(tree);
    occluders.push(tree);
    // Spiral fairy lights + ornaments.
    for (let i = 0; i < 160; i++) {
      const t = i / 160;
      const y = 2.3 + t * 8.6;
      const r = 4.1 * (1 - t) + 0.35;
      const a = t * Math.PI * 2 * 6;
      fairyLights.pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
      _col.set(isXmas ? pick(theme.accents) : "#fff3b0");
      fairyLights.col.push(_col.r, _col.g, _col.b);
      fairyLights.phase.push(rand() * Math.PI * 2);
    }
    if (isXmas) {
      const ornaments: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 46; i++) {
        const t = rand();
        const y = 2.4 + t * 7.6;
        const r = (4.0 * (1 - t) + 0.4) * 0.92;
        const a = rand() * Math.PI * 2;
        ornaments.push(paint(at(new THREE.IcosahedronGeometry(0.2 + rand() * 0.1, 1), Math.cos(a) * r, y, Math.sin(a) * r), pick(theme.accents)));
      }
      const orn = new THREE.Mesh(merged(ornaments), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25, metalness: 0.4 }));
      freezeStatic(orn);
      center.add(orn);
      // Star
      const starGeo = star(1, 0.3);
      const topper = new THREE.Mesh(starGeo, new THREE.MeshStandardMaterial({ color: "#ffe066", emissive: "#ffbe26", emissiveIntensity: 2.5, roughness: 0.25, metalness: 0.35 }));
      topper.position.y = 11.5;
      topper.name = "treeStar"; // spun by an animator below
      center.add(topper);
      const starGlow = glowSprite("#ffe082", 6.2, 0.72);
      starGlow.position.y = 11.5;
      starGlow.name = "treeStarGlow";
      center.add(starGlow);
      animators.push((t) => {
        topper.rotation.y = t * 0.8;
        starGlow.material.opacity = 0.58 + Math.sin(t * 2.2) * 0.14;
      });
      // Presents under the tree (merged into 1 draw call)
      const presentParts: THREE.BufferGeometry[] = [];
      const nonWhiteAccents = theme.accents.filter((c) => c !== "#ffffff");
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2 + rand() * 0.3;
        const r = 4.2 + rand() * 0.9;
        const w = 0.6 + rand() * 0.6, h = 0.45 + rand() * 0.6, d = 0.6 + rand() * 0.5;
        const g = presentGeometry(pick(nonWhiteAccents), pick(["#ffffff", "#f4c430", "#e63946"]), w, h, d);
        presentParts.push(at(g, Math.cos(a) * r, 0, Math.sin(a) * r, rand() * Math.PI));
      }
      const presentsMesh = new THREE.Mesh(merged(presentParts), worldClayMat);
      presentsMesh.castShadow = true;
      presentsMesh.receiveShadow = true;
      freezeStatic(presentsMesh);
      center.add(presentsMesh);
      colliders[0]!.r = 4.9;
    }
  } else {
    const parts: THREE.BufferGeometry[] = [paint(at(new THREE.CylinderGeometry(0.6, 1.0, 5, 8), 0, 2.5, 0), "#7a4b2a")];
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      parts.push(paint(at(new THREE.IcosahedronGeometry(1.8 + rand() * 0.7, 1), Math.cos(a) * 2.2, 6 + rand() * 1.5, Math.sin(a) * 2.2), pick(theme.foliage)));
    }
    parts.push(paint(at(new THREE.IcosahedronGeometry(2.6, 1), 0, 8.2, 0), pick(theme.foliage)));
    const tree = new THREE.Mesh(merged(parts), smoothToonMat);
    tree.castShadow = tree.receiveShadow = true;
    freezeStatic(tree);
    center.add(tree);
    occluders.push(tree);
    for (let i = 0; i < 90; i++) {
      const a = rand() * Math.PI * 2, r = 2 + rand() * 2.6;
      fairyLights.pos.push(Math.cos(a) * r, 5 + rand() * 4.5, Math.sin(a) * r);
      _col.set(theme.id === "halloween" ? pick(["#ff7b00", "#8e5cd9"]) : "#fff3b0");
      fairyLights.col.push(_col.r, _col.g, _col.b);
      fairyLights.phase.push(rand() * Math.PI * 2);
    }
  }
  // GPU-twinkled fairy lights (zero CPU loop / buffer upload per frame)
  const lightsGeo = new THREE.BufferGeometry();
  lightsGeo.setAttribute("position", new THREE.Float32BufferAttribute(fairyLights.pos, 3));
  lightsGeo.setAttribute("color", new THREE.Float32BufferAttribute(fairyLights.col, 3));
  lightsGeo.setAttribute("aPhase", new THREE.Float32BufferAttribute(fairyLights.phase, 1));
  const uTimeUniform = { value: 0 };
  const uScaleUniform = { value: window.innerHeight * 0.5 };
  const lightsMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: uTimeUniform,
      uScale: uScaleUniform,
      uSize: { value: 0.55 },
      uMap: { value: glowTexture() },
    },
    vertexShader: `
      attribute vec3 color;
      attribute float aPhase;
      uniform float uTime;
      uniform float uScale;
      uniform float uSize;
      varying vec3 vColor;
      void main() {
        float k = 0.55 + 0.45 * sin(uTime * 2.4 + aPhase);
        vColor = color * k * 1.6;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(uSize * (uScale / max(0.5, -mvPosition.z)), 1.0, 64.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      varying vec3 vColor;
      void main() {
        vec4 tex = texture2D(uMap, gl_PointCoord);
        if (tex.a < 0.01) discard;
        gl_FragColor = vec4(vColor * tex.rgb, tex.a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const lights = new THREE.Points(lightsGeo, lightsMat);
  freezeStatic(lights);
  center.add(lights);
  freezeStatic(center);

  // --- Houses (merged across all 4 cottages into 1 body + 1 windows + 1 bulbs + 1 smoke) ---
  const walls = ["#ffe3a6", "#ffaea3", "#ffd28a", "#9de0e0"];
  const roofs = isSpooky ? ["#8044b6", "#ce4819", "#4d368d", "#a13a62"] : ["#e3373d", "#1f967a", "#2178b9", "#df3748"];
  const windowMat = new THREE.MeshStandardMaterial({
    color: "#fff2bd",
    emissive: "#ffb940",
    emissiveIntensity: 2.1,
    roughness: 0.25,
  });

  const houseBodyParts: THREE.BufferGeometry[] = [];
  const houseWindowParts: THREE.BufferGeometry[] = [];
  const allBulbPos: number[] = [];
  const allBulbCol: number[] = [];
  const chimneyTops: Array<[number, number, number]> = [];

  houseAngles.forEach((a, i) => {
    const r = 28;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const y = groundHeight(x, z) - 0.05;
    const ry = -a - Math.PI / 2; // front door faces the village centre
    const cosR = Math.cos(ry), sinR = Math.sin(ry);
    const scale = i === 2 ? 1.4 : 1.2;
    houseBodyParts.push(at(houseParts(theme, walls[i]!, roofs[i]!, i === 2), x, y, z, ry, 0, 0, scale));
    houseWindowParts.push(at(windowGeometry(), x, y, z, ry, 0, 0, scale));
    // Track world-space chimney opening for cozy rising smoke puffs
    const cx = 1.1 * scale, cy = 5.45 * scale, cz = -0.6 * scale;
    chimneyTops.push([x + cx * cosR + cz * sinR, y + cy, z - cx * sinR + cz * cosR]);
    if (isXmas) {
      for (let k = 0; k <= 14; k++) {
        const u = k / 14;
        for (const [x0, z0, x1, z1] of [[-2.05, 1.85, 2.05, 1.85], [-2.05, -1.85, 2.05, -1.85]] as const) {
          const lx = (x0 + (x1 - x0) * u) * scale;
          const ly = (2.83 - Math.sin(u * Math.PI * 7) ** 2 * 0.12) * scale;
          const lz = (z0 + (z1 - z0) * u) * scale;
          // Rotate local (lx, lz) by Y angle ry and translate to world (x, y, z)
          allBulbPos.push(x + lx * cosR + lz * sinR, y + ly, z - lx * sinR + lz * cosR);
          _col.set(theme.accents[k % theme.accents.length]!);
          allBulbCol.push(_col.r, _col.g, _col.b);
        }
      }
    }
    colliders.push({ x, z, r: 2.63 * scale, y, h: 5.5 * scale });
  });

  // The mill is oriented toward the square. Keep moving pieces separate from the
  // static architecture so the renderer only updates two small transforms.
  const millY = groundHeight(millX, millZ);
  const millYaw = Math.atan2(-millX, -millZ);
  const model = mill(theme);
  houseBodyParts.push(at(model.body, millX, millY, millZ, millYaw));
  colliders.push({ x: millX, z: millZ, r: 2.9, y: millY, h: 12 });
  const sails = new THREE.Mesh(model.sails, smoothToonMat);
  sails.name = "Paintbox windmill sails";
  sails.position.set(millX + 2.96 * Math.sin(millYaw), millY + 7.14, millZ + 2.96 * Math.cos(millYaw));
  sails.rotation.y = millYaw;
  sails.castShadow = sails.receiveShadow = true;
  scene.add(sails);

  const glider = new THREE.Mesh(plane(), smoothToonMat);
  glider.name = "Paper glider";
  glider.castShadow = true;
  scene.add(glider);
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fly = (t: number) => {
    sails.rotation.z = 0.38 - t * 0.43 - 0.16 * Math.sin(t * 0.7);
    // Bank into the turn and follow the derivative of the gliding path.
    const a = t * 0.32 - 2.4;
    const height = 6.4 + 1.55 * Math.sin(3 * a);
    glider.position.set(Math.cos(a) * 10, height, Math.sin(a) * 10);
    glider.rotation.set(-Math.atan(0.465 * Math.cos(3 * a)), -a, -0.34 + 0.15 * Math.cos(a * 2), "YXZ");
  };
  fly(0);
  if (!reducedMotion) animators.push(fly);

  // Twin pencil pots make a recognizable entrance to the square. The tins and
  // their stars face the starting point, outside both the road and gift circle.
  for (const side of [-1, 1]) {
    const x = side * 8.6, z = 5.1;
    houseBodyParts.push(at(coloredPencils(theme.accents[0]!), x, groundHeight(x, z), z, -side * 0.62));
    colliders.push({ x, z, r: 0.68, y: groundHeight(x, z), h: 2.7 });
  }

  const housesMesh = new THREE.Mesh(merged(houseBodyParts), worldClayMat);
  housesMesh.castShadow = housesMesh.receiveShadow = true;
  freezeStatic(housesMesh);
  scene.add(housesMesh);
  occluders.push(housesMesh);

  const windowsMesh = new THREE.Mesh(merged(houseWindowParts), windowMat);
  freezeStatic(windowsMesh);
  scene.add(windowsMesh);

  // Cozy GPU-animated chimney smoke puffs (single draw call for all cottages)
  {
    const puffsPerChimney = 7;
    const smokeCount = chimneyTops.length * puffsPerChimney;
    const smokePos = new Float32Array(smokeCount * 3);
    const smokePhase = new Float32Array(smokeCount);
    let si = 0;
    for (let ci = 0; ci < chimneyTops.length; ci++) {
      const [tx, ty, tz] = chimneyTops[ci]!;
      for (let p = 0; p < puffsPerChimney; p++) {
        smokePos[si * 3] = tx;
        smokePos[si * 3 + 1] = ty;
        smokePos[si * 3 + 2] = tz;
        smokePhase[si] = p / puffsPerChimney + ci * 0.23;
        si++;
      }
    }
    const smokeGeo = new THREE.BufferGeometry();
    smokeGeo.setAttribute("position", new THREE.BufferAttribute(smokePos, 3));
    smokeGeo.setAttribute("aPhase", new THREE.BufferAttribute(smokePhase, 1));
    const smokeMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: uTimeUniform,
        uScale: uScaleUniform,
        uMap: { value: glowTexture() },
        uStyleAmount: graphicsUniforms.uStyleAmount,
        uFogColor: { value: new THREE.Color(theme.fog) },
        uFogNear: { value: fogNear },
        uFogFar: { value: fogFar },
      },
      vertexShader: `
        attribute float aPhase;
        uniform float uTime;
        uniform float uScale;
        varying float vAlpha;
        varying float vFogDepth;
        void main() {
          float life = fract(uTime * 0.18 + aPhase);
          vec3 p = position;
          p.y += life * 4.2;
          p.x += sin(life * 4.5 + aPhase * 12.0) * 0.45 + life * 0.7;
          p.z += cos(life * 3.8 + aPhase * 9.0) * 0.35 + life * 0.3;
          vAlpha = smoothstep(0.0, 0.16, life) * (1.0 - smoothstep(0.45, 1.0, life)) * 0.42;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vFogDepth = -mv.z;
          float sz = mix(0.65, 2.35, life);
          gl_PointSize = clamp(sz * (uScale / max(0.8, -mv.z)), 1.0, 72.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        uniform float uStyleAmount;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        varying float vAlpha;
        varying float vFogDepth;
        void main() {
          if (uStyleAmount < 0.05) discard;
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float a = tex.a * vAlpha * uStyleAmount;
          if (a < 0.01) discard;
          float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
          vec3 col = mix(vec3(0.97, 0.96, 1.0), uFogColor, fogFactor);
          gl_FragColor = vec4(col, a * (1.0 - fogFactor * 0.7));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    const smokePoints = new THREE.Points(smokeGeo, smokeMat);
    smokePoints.frustumCulled = false;
    freezeStatic(smokePoints);
    scene.add(smokePoints);
  }

  if (allBulbPos.length > 0) {
    const bg = new THREE.BufferGeometry();
    bg.setAttribute("position", new THREE.Float32BufferAttribute(allBulbPos, 3));
    bg.setAttribute("color", new THREE.Float32BufferAttribute(allBulbCol, 3));
    const houseBulbs = new THREE.Points(
      bg,
      new THREE.PointsMaterial({ size: 0.45, map: glowTexture(), vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    freezeStatic(houseBulbs);
    scene.add(houseBulbs);
  }

  // --- Scattered trees (inner shadow-casters + outer low-cost ring) --------
  const innerTreeParts = theme.pines ? pineParts(theme) : roundTreeParts(false);
  const outerTreeParts = theme.pines ? pineParts(theme, true) : roundTreeParts(true);
  const innerPlacements: Array<{ x: number; z: number; s: number; ry: number; color: string }> = [];
  const outerPlacements: Array<{ x: number; z: number; s: number; ry: number; color: string }> = [];
  const pondBlockedR2 = (POND.r + 2) * (POND.r + 2);
  const blocked = (x: number, z: number, pad: number) => {
    const pdx = x - POND.x, pdz = z - POND.z;
    if (pdx * pdx + pdz * pdz < pondBlockedR2) return true;
    const rr = Math.hypot(x, z);
    if (Math.abs(rr - RING_RADIUS) < 3) return true;
    for (const trail of trails) {
      const along = trail.dx * x + trail.dz * z;
      if (along > 0 && along < trail.end && Math.abs(trail.dz * x - trail.dx * z) < 2.4) return true;
    }
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i]!;
      const dx = c.x - x, dz = c.z - z;
      const min = c.r + pad;
      if (dx * dx + dz * dz < min * min) return true;
    }
    return false;
  };
  let placed = 0;
  for (let tries = 0; tries < 2000 && placed < 140; tries++) {
    const a = rand() * Math.PI * 2;
    const r = rand() < 0.25 ? 21 + rand() * 12 : 36 + rand() * 34;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (blocked(x, z, 1.5)) continue;
    const s = 0.8 + rand() * 0.9;
    const color = theme.foliage[Math.floor(rand() * theme.foliage.length)]!;
    const item = { x, z, s, ry: rand() * Math.PI, color };
    if (r <= 48) {
      innerPlacements.push(item);
      if (r < WORLD_RADIUS + 2) colliders.push({ x, z, r: 0.9 * s, y: groundHeight(x, z), h: 6.5 * s });
    } else {
      outerPlacements.push(item);
    }
    placed++;
  }

  const buildTreeBatch = (
    list: typeof innerPlacements,
    parts: { fixed: THREE.BufferGeometry; foliage: THREE.BufferGeometry },
    shadows: boolean,
    addOccluder: boolean,
  ) => {
    if (list.length === 0) return;
    const treeMat = theme.pines ? smoothToonMat : flatToonMat;
    const fixedInst = new THREE.InstancedMesh(parts.fixed, treeMat, list.length);
    const foliageInst = new THREE.InstancedMesh(parts.foliage, shadows ? swayFoliageMat : treeMat, list.length);
    for (let k = 0; k < list.length; k++) {
      const p = list[k]!;
      _v3.set(p.x, groundHeight(p.x, p.z) - 0.1, p.z);
      _q.setFromAxisAngle(_yAxis, p.ry);
      _s3.set(p.s, p.s, p.s);
      _m4.compose(_v3, _q, _s3);
      fixedInst.setMatrixAt(k, _m4);
      foliageInst.setMatrixAt(k, _m4);
      _col.set(p.color);
      foliageInst.setColorAt(k, _col);
    }
    fixedInst.instanceMatrix.needsUpdate = true;
    foliageInst.instanceMatrix.needsUpdate = true;
    if (foliageInst.instanceColor) foliageInst.instanceColor.needsUpdate = true;
    fixedInst.computeBoundingSphere();
    foliageInst.computeBoundingSphere();
    fixedInst.castShadow = fixedInst.receiveShadow = shadows;
    foliageInst.castShadow = foliageInst.receiveShadow = shadows;
    freezeStatic(fixedInst);
    freezeStatic(foliageInst);
    scene.add(fixedInst, foliageInst);
    if (addOccluder) occluders.push(fixedInst, foliageInst);
  };
  buildTreeBatch(innerPlacements, innerTreeParts, true, true);
  buildTreeBatch(outerPlacements, outerTreeParts, false, false);

  // --- Distant mountains ---------------------------------------------------
  const mountains: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * Math.PI * 2 + rand() * 0.2;
    const r = 120 + rand() * 30, h = 25 + rand() * 30, w = 22 + rand() * 18;
    mountains.push(paint(at(new THREE.ConeGeometry(w, h, 6), Math.cos(a) * r, h / 2 - 2, Math.sin(a) * r, rand()), isXmas || theme.snowCaps ? "#c9d6ee" : "#9bb5a0"));
    mountains.push(paint(at(new THREE.ConeGeometry(w * 0.38, h * 0.38, 6), Math.cos(a) * r, h - 2 - h * 0.19 + 0.5, Math.sin(a) * r, rand()), "#ffffff"));
  }
  const mountainMesh = new THREE.Mesh(merged(mountains), mountainMat);
  freezeStatic(mountainMesh);
  scene.add(mountainMesh);

  // --- Lampposts around the ring road (merged into 4 draw calls total) -----
  const lampCount = 10;
  const poleBaseParts: THREE.BufferGeometry[] = [
    paint(at(new THREE.CylinderGeometry(0.09, 0.13, 3.2, 8), 0, 1.6, 0), "#24323f"),
    paint(at(new THREE.CylinderGeometry(0.25, 0.3, 0.2, 8), 0, 0.1, 0), "#24323f"),
    paint(at(new THREE.ConeGeometry(0.43, 0.35, 8), 0, 3.75, 0), "#24323f"),
    paint(at(new THREE.SphereGeometry(0.105, 7, 5), 0, 3.96, 0), "#ffb428"),
    paint(at(new THREE.CylinderGeometry(0.32, 0.17, 0.16, 8), 0, 3.13, 0), "#ffb428"),
    paint(at(new THREE.CylinderGeometry(0.16, 0.16, 0.12, 8), 0, 0.44, 0), "#ffb428"),
  ];
  if (isXmas) {
    poleBaseParts.push(
      paint(at(new THREE.TorusGeometry(0.16, 0.06, 5, 10), 0, 2.5, 0.12), "#e63946"),
      paint(at(new THREE.TorusGeometry(0.22, 0.08, 5, 10), 0, 2.2, 0.13), "#2e7d4f"),
    );
  }
  const poleUnitGeo = merged(poleBaseParts);
  const lampUnitGeo = new THREE.SphereGeometry(0.26, 8, 6);
  const lampMat = new THREE.MeshStandardMaterial({
    color: "#fff4c8",
    emissive: "#ffc554",
    emissiveIntensity: 2.5,
    roughness: 0.2,
  });
  const lampPoolGeo = new THREE.PlaneGeometry(5.6, 5.6);
  lampPoolGeo.rotateX(-Math.PI / 2);
  const lampPoolMat = new THREE.MeshBasicMaterial({
    map: glowTexture(),
    color: "#ffd078",
    transparent: true,
    opacity: 0.26,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  // Connect alternating streetlights with flags. Five spans share one mesh.
  const flags: THREE.BufferGeometry[] = [];
  const lampRadius = RING_RADIUS + 2.6;
  const halfAngle = Math.PI / lampCount;
  const span = 2 * lampRadius * Math.sin(halfAngle);
  for (let i = 0; i < lampCount; i += 2) {
    const a = (2 * i + 1) * halfAngle + 0.31;
    const radius = lampRadius * Math.cos(halfAngle);
    flags.push(at(bunting(span, theme.accents[0]!), Math.cos(a) * radius, 3.98, Math.sin(a) * radius, -a - Math.PI / 2));
  }
  const flagMesh = new THREE.Mesh(merged(flags), smoothToonMat);
  freezeStatic(flagMesh);
  scene.add(flagMesh);
  const polesInst = new THREE.InstancedMesh(poleUnitGeo, flatToonMat, lampCount);
  const lampsInst = new THREE.InstancedMesh(lampUnitGeo, lampMat, lampCount);
  const lampPoolsInst = new THREE.InstancedMesh(lampPoolGeo, lampPoolMat, lampCount);
  const lampGlowPositions: Array<[number, number, number]> = [];
  for (let i = 0; i < lampCount; i++) {
    const a = (i / lampCount) * Math.PI * 2 + 0.31;
    const r = lampRadius;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    const y = groundHeight(x, z);
    const ry = -a + Math.PI / 2;
    _v3.set(x, y, z);
    _q.setFromAxisAngle(_yAxis, ry);
    _s3.set(1, 1, 1);
    _m4.compose(_v3, _q, _s3);
    polesInst.setMatrixAt(i, _m4);
    _v3.set(x, y + 3.4, z);
    _m4.compose(_v3, _q, _s3);
    lampsInst.setMatrixAt(i, _m4);
    _v3.set(x, y + 0.05, z);
    _m4.compose(_v3, _q, _s3);
    lampPoolsInst.setMatrixAt(i, _m4);
    lampGlowPositions.push([x, y + 3.4, z]);
    colliders.push({ x, z, r: 0.35 });
  }
  polesInst.instanceMatrix.needsUpdate = true;
  lampsInst.instanceMatrix.needsUpdate = true;
  lampPoolsInst.instanceMatrix.needsUpdate = true;
  polesInst.computeBoundingSphere();
  lampsInst.computeBoundingSphere();
  lampPoolsInst.computeBoundingSphere();
  polesInst.castShadow = true;
  freezeStatic(polesInst);
  freezeStatic(lampsInst);
  freezeStatic(lampPoolsInst);
  scene.add(polesInst, lampsInst, lampPoolsInst, batchedGlowBillboards(lampGlowPositions, "#ffd27a", 2.8, 0.55));

  // --- Cozy storybook wooden fences & village signposts (2 draw calls) -----
  {
    const wood = "#8b5c3c";
    const woodDark = "#6e472d";
    const fenceParts: THREE.BufferGeometry[] = [
      paint(at(new THREE.BoxGeometry(0.16, 1.05, 0.16), -1.1, 0.52, 0), woodDark),
      paint(at(new THREE.BoxGeometry(0.16, 1.08, 0.16), 1.1, 0.54, 0, 0, 0, -0.03), woodDark),
      paint(at(new THREE.BoxGeometry(2.35, 0.14, 0.09), 0, 0.78, 0), wood),
      paint(at(new THREE.BoxGeometry(2.35, 0.14, 0.09), 0, 0.36, 0), wood),
    ];
    if (theme.snowCaps) {
      fenceParts.push(
        paint(at(new THREE.BoxGeometry(2.3, 0.09, 0.13), 0, 0.88, 0), "#ffffff"),
        paint(at(new THREE.BoxGeometry(0.2, 0.08, 0.2), -1.1, 1.07, 0), "#ffffff"),
        paint(at(new THREE.BoxGeometry(0.2, 0.08, 0.2), 1.1, 1.1, 0), "#ffffff"),
      );
    }
    const fenceUnitGeo = merged(fenceParts);
    const fencePlacements: Array<{ x: number; y: number; z: number; ry: number }> = [];
    // 4 short curving fence arcs nestled between the 4 cottages outside the ring road
    const arcCenters = [1.18, 2.55, 4.3, 5.72];
    for (const ac of arcCenters) {
      for (let seg = -1; seg <= 1; seg++) {
        const a = ac + seg * 0.125;
        const r = RING_RADIUS + 3.4;
        const x = Math.cos(a) * r, z = Math.sin(a) * r;
        if (Math.hypot(x - POND.x, z - POND.z) < POND.r + 2.2) continue;
        fencePlacements.push({ x, y: groundHeight(x, z) - 0.04, z, ry: -a + Math.PI / 2 });
        colliders.push({ x, z, r: 0.9 });
      }
    }
    if (fencePlacements.length > 0) {
      const fenceInst = new THREE.InstancedMesh(fenceUnitGeo, flatToonMat, fencePlacements.length);
      for (let i = 0; i < fencePlacements.length; i++) {
        const f = fencePlacements[i]!;
        _v3.set(f.x, f.y, f.z);
        _q.setFromAxisAngle(_yAxis, f.ry);
        _s3.set(1, 1, 1);
        _m4.compose(_v3, _q, _s3);
        fenceInst.setMatrixAt(i, _m4);
      }
      fenceInst.instanceMatrix.needsUpdate = true;
      fenceInst.computeBoundingSphere();
      fenceInst.castShadow = fenceInst.receiveShadow = true;
      freezeStatic(fenceInst);
      scene.add(fenceInst);
    }

    // Charming crooked wooden signposts near the square & pond
    const makeSignpost = () => {
      const sp: THREE.BufferGeometry[] = [
        paint(at(new THREE.CylinderGeometry(0.08, 0.11, 2.2, 6), 0, 1.1, 0, 0, 0, 0.04), woodDark),
        paint(at(new THREE.BoxGeometry(1.15, 0.34, 0.09), 0.22, 1.78, 0.06, 0.12, 0, 0.05), "#d9a96e"),
        paint(at(new THREE.BoxGeometry(0.98, 0.3, 0.09), -0.18, 1.36, -0.06, -0.35, 0, -0.06), "#c9945a"),
        paint(at(star(0.14, 0.05), -0.1, 1.77, 0.16), "#ffe252"),
        box("#ae372e", 0.47, 0.055, 0.04, 0.36, 1.8, 0.101),
        paint(at(new THREE.ConeGeometry(0.11, 0.16, 3), 0.63, 1.8, 0.11, 0, 0, -Math.PI / 2), "#ae372e"),
      ];
      if (theme.snowCaps) {
        sp.push(paint(at(new THREE.BoxGeometry(1.1, 0.08, 0.12), 0.22, 1.97, 0.06, 0.12, 0, 0.05), "#ffffff"));
      }
      return merged(sp);
    };
    const signCoords: ReadonlyArray<[number, number, number]> = [
      [8.4, RING_RADIUS - 6.3, -1.77],
      [POND.x + POND.r + 2.1, POND.z - 2.4, -0.9],
    ];
    const signParts: THREE.BufferGeometry[] = [];
    for (const [sx, sz, sry] of signCoords) {
      signParts.push(at(makeSignpost(), sx, groundHeight(sx, sz) - 0.05, sz, sry));
      colliders.push({ x: sx, z: sz, r: 0.4 });
    }
    const signsMesh = new THREE.Mesh(merged(signParts), worldClayMat);
    signsMesh.castShadow = signsMesh.receiveShadow = true;
    freezeStatic(signsMesh);
    scene.add(signsMesh);
  }

  // --- Seasonal decorations (all instanced) --------------------------------
  if (isXmas) {
    const tex = stripeTexture("#ffffff", "#e63946");
    tex.repeat.set(10, 1);
    const caneGeo = candyCaneGeometry();
    const caneMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.35 });
    const caneInst = new THREE.InstancedMesh(caneGeo, caneMat, 8);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const r = RING_RADIUS - 3.2;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      _v3.set(x, 0, z);
      _q.setFromAxisAngle(_yAxis, -a);
      _s3.set(1, 1, 1);
      _m4.compose(_v3, _q, _s3);
      caneInst.setMatrixAt(i, _m4);
      colliders.push({ x, z, r: 0.3, y: 0, h: 2.2 });
    }
    caneInst.instanceMatrix.needsUpdate = true;
    caneInst.computeBoundingSphere();
    caneInst.castShadow = true;
    freezeStatic(caneInst);
    scene.add(caneInst);
    occluders.push(caneInst);
  }
  if (theme.snowCaps) {
    const sm = snowmanGeometry();
    const snowmenCoords = [[9, 24, 2.6], [-21, -18, 0.8], [27, -8, -1.4]] as const;
    const smInst = new THREE.InstancedMesh(sm, smoothToonMat, snowmenCoords.length);
    snowmenCoords.forEach(([x, z, ry], i) => {
      _v3.set(x, groundHeight(x, z), z);
      _q.setFromAxisAngle(_yAxis, ry);
      _s3.set(1, 1, 1);
      _m4.compose(_v3, _q, _s3);
      smInst.setMatrixAt(i, _m4);
      colliders.push({ x, z, r: 0.8 });
    });
    smInst.instanceMatrix.needsUpdate = true;
    smInst.computeBoundingSphere();
    smInst.castShadow = true;
    freezeStatic(smInst);
    scene.add(smInst);
  }
  if (theme.id === "autumn" || theme.id === "halloween") {
    const pg = pumpkinGeometry();
    const placedPumpkins: Array<{ x: number; y: number; z: number; s: number }> = [];
    for (let i = 0; i < 18; i++) {
      const a = rand() * Math.PI * 2, r = 10 + rand() * 24;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (blocked(x, z, 0.5)) continue;
      placedPumpkins.push({ x, y: groundHeight(x, z), z, s: 0.8 + rand() * 0.8 });
    }
    if (placedPumpkins.length > 0) {
      const pInst = new THREE.InstancedMesh(pg, smoothToonMat, placedPumpkins.length);
      _q.identity();
      placedPumpkins.forEach((p, i) => {
        _v3.set(p.x, p.y, p.z);
        _s3.set(p.s, p.s, p.s);
        _m4.compose(_v3, _q, _s3);
        pInst.setMatrixAt(i, _m4);
      });
      pInst.instanceMatrix.needsUpdate = true;
      pInst.computeBoundingSphere();
      pInst.castShadow = true;
      freezeStatic(pInst);
      scene.add(pInst);
    }
  }
  if (theme.id === "spring" || theme.id === "summer") {
    const fParts = flowerParts();
    const placedFlowers: Array<{ x: number; y: number; z: number; s: number; color: string }> = [];
    for (let i = 0; i < 260; i++) {
      const a = rand() * Math.PI * 2, r = 6 + rand() * 40;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      if (blocked(x, z, 0.2)) continue;
      placedFlowers.push({ x, y: groundHeight(x, z), z, s: 0.8 + rand() * 0.6, color: theme.accents[Math.floor(rand() * theme.accents.length)]! });
    }
    if (placedFlowers.length > 0) {
      const stemInst = new THREE.InstancedMesh(fParts.fixed, swayFlowerMat, placedFlowers.length);
      const petalInst = new THREE.InstancedMesh(fParts.petals, swayFlowerMat, placedFlowers.length);
      _q.identity();
      for (let i = 0; i < placedFlowers.length; i++) {
        const f = placedFlowers[i]!;
        _v3.set(f.x, f.y, f.z);
        _s3.set(f.s, f.s, f.s);
        _m4.compose(_v3, _q, _s3);
        stemInst.setMatrixAt(i, _m4);
        petalInst.setMatrixAt(i, _m4);
        _col.set(f.color);
        petalInst.setColorAt(i, _col);
      }
      stemInst.instanceMatrix.needsUpdate = true;
      petalInst.instanceMatrix.needsUpdate = true;
      if (petalInst.instanceColor) petalInst.instanceColor.needsUpdate = true;
      stemInst.computeBoundingSphere();
      petalInst.computeBoundingSphere();
      freezeStatic(stemInst);
      freezeStatic(petalInst);
      scene.add(stemInst, petalInst);
    }
  }

  // --- GPU-animated falling particles (zero CPU per-frame loop/upload) -----
  const showParticles = theme.particles !== "none" && theme.particleColors.length > 0;
  const count = !showParticles ? 16 : theme.particles === "fireflies" ? 160 : 1600;
  const particleBox = { w: 70, h: 26 };
  const pPos = new Float32Array(count * 3);
  const pSpeed = new Float32Array(count);
  const pPhase = new Float32Array(count);
  const pCol = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const k = i * 3;
    pPos[k] = (rand() - 0.5) * particleBox.w;
    pPos[k + 1] = rand() * particleBox.h;
    pPos[k + 2] = (rand() - 0.5) * particleBox.w;
    pSpeed[i] = 0.6 + rand() * 1.0;
    pPhase[i] = i;
    _col.set(pick(theme.particleColors.length ? theme.particleColors : ["#ffffff"]));
    pCol[k] = _col.r;
    pCol[k + 1] = _col.g;
    pCol[k + 2] = _col.b;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute("position", new THREE.BufferAttribute(pPos, 3));
  pGeo.setAttribute("color", new THREE.BufferAttribute(pCol, 3));
  pGeo.setAttribute("aSpeed", new THREE.BufferAttribute(pSpeed, 1));
  pGeo.setAttribute("aPhase", new THREE.BufferAttribute(pPhase, 1));
  const glowy = theme.particles === "fireflies";
  const fall = theme.particles === "snow" ? 1 : glowy ? 0 : 0.6;
  const uFocusUniform = { value: new THREE.Vector3() };
  const particlesMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: glowy ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: {
      uTime: uTimeUniform,
      uFocus: uFocusUniform,
      uBoxSize: { value: new THREE.Vector2(particleBox.w, particleBox.h) },
      uFall: { value: fall },
      uGlowy: { value: glowy ? 1.0 : 0.0 },
      uSize: { value: glowy ? 0.5 : theme.particles === "snow" ? 0.28 : 0.35 },
      uScale: uScaleUniform,
      uMap: { value: glowTexture() },
      uFogColor: { value: new THREE.Color(theme.fog) },
      uFogNear: { value: fogNear },
      uFogFar: { value: fogFar },
    },
    vertexShader: `
      attribute vec3 color;
      attribute float aSpeed;
      attribute float aPhase;
      uniform float uTime;
      uniform vec3 uFocus;
      uniform vec2 uBoxSize;
      uniform float uFall;
      uniform float uGlowy;
      uniform float uSize;
      uniform float uScale;
      varying vec3 vColor;
      varying float vFogDepth;
      void main() {
        float w = uBoxSize.x;
        float h = uBoxSize.y;
        float hw = w * 0.5;
        vec3 p = position;
        p.x += sin(uTime * 0.7 + aPhase) * 0.57 * aSpeed;
        p.z += cos(uTime * 0.5 + aPhase * 1.3) * 0.60 * aSpeed;
        p.x = mod(p.x - uFocus.x + hw, w) - hw + uFocus.x;
        p.z = mod(p.z - uFocus.z + hw, w) - hw + uFocus.z;
        if (uGlowy > 0.5) {
          p.y = 0.6 + mod(aPhase * 0.37, 3.0) + sin(uTime * aSpeed + aPhase) * 0.5 + uFocus.y * 0.25;
        } else {
          float yMin = uFocus.y - 2.0;
          p.y = mod(p.y - uTime * aSpeed * uFall - yMin, h) + yMin;
        }
        vColor = color;
        vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
        vFogDepth = -mvPosition.z;
        gl_PointSize = clamp(uSize * (uScale / max(0.5, -mvPosition.z)), 1.0, 48.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uFogColor;
      uniform float uFogNear;
      uniform float uFogFar;
      uniform float uGlowy;
      varying vec3 vColor;
      varying float vFogDepth;
      void main() {
        vec4 tex = texture2D(uMap, gl_PointCoord);
        if (tex.a < 0.02) discard;
        float fogFactor = smoothstep(uFogNear, uFogFar, vFogDepth);
        vec3 col = uGlowy > 0.5 ? vColor * tex.rgb * (1.0 - fogFactor) : mix(vColor * tex.rgb, uFogColor, fogFactor);
        float alpha = tex.a * 0.95 * (uGlowy > 0.5 ? 1.0 : (1.0 - fogFactor * 0.85));
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const particles = new THREE.Points(pGeo, particlesMat);
  particles.frustumCulled = false;
  freezeStatic(particles);
  particles.visible = showParticles;
  scene.add(particles);

  return {
    colliders,
    occluders,
    sun,
    setViewportHeight(pixelHeight: number) {
      uScaleUniform.value = pixelHeight * 0.5;
    },
    setParticleRatio(ratio: number) {
      pGeo.setDrawRange(0, Math.max(16, Math.round(count * Math.min(1, Math.max(0.1, ratio)))));
    },
    setShadowBounds(radius: number) {
      sc.left = -radius;
      sc.right = radius;
      sc.top = radius;
      sc.bottom = -radius;
      sc.updateProjectionMatrix();
    },
    update: (() => {
      let lastSx = NaN, lastSy = NaN, lastSz = NaN;
      let lastFx = NaN, lastFy = NaN, lastFz = NaN;
      return (t: number, dt: number, focus: THREE.Vector3) => {
        uTimeUniform.value = t;
        uFocusUniform.value.copy(focus);
        if (sun.castShadow) {
          const texel = (sc.right - sc.left) / Math.max(1, sun.shadow.mapSize.x);
          const sx = Math.round(focus.x / texel) * texel;
          const sz = Math.round(focus.z / texel) * texel;
          if (sx !== lastSx || focus.y !== lastSy || sz !== lastSz) {
            lastSx = sx; lastSy = focus.y; lastSz = sz;
            sun.position.set(sx + 18, focus.y + 30, sz + 14);
            sun.target.position.set(sx, focus.y, sz);
            sun.target.updateMatrixWorld();
          }
        }
        if (focus.x !== lastFx || focus.y !== lastFy || focus.z !== lastFz) {
          lastFx = focus.x; lastFy = focus.y; lastFz = focus.z;
          sky.position.copy(focus);
        }
        for (let i = 0; i < animators.length; i++) animators[i]!(t, dt, focus);
      };
    })(),
  };
}
