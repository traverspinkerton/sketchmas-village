import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Behavior, Creation } from "./shared.ts";
import type { BodyAnatomy } from "./inflate.ts";
import { graphicsUniforms } from "./graphics.ts";

/**
 * Cartoon shading, inked outlines, and procedural toy personality features
 * (expressive blinking/tracking eyes, rosy cheeks, nub feet, fluttering wings,
 * spinning wheels, and soft contact shadows).
 *
 * Geometries and materials are heavily shared across all creatures so worlds
 * with up to 150 creatures stay fast on mobile GPUs.
 */

// ---------------------------------------------------------------------------
// Classification helpers

const NON_LIVING_RE =
  /\b(car|truck|train|bus|sleigh|sled|bike|bicycle|tractor|boat|ship|vehicle|scooter|taxi|wagon|van|jeep|ambulance|firetruck|plane|airplane|jet|rocket|helicopter|ufo|house|home|castle|building|tower|cabin|cottage|igloo|barn|tree|pine|flower|sunflower|plant|cactus|mushroom|star|snowflake|moon|sun|cloud|rainbow|mountain|present|gift|candy ?cane|ornament|stocking|wreath|bell|candle|cake|cookie|cupcake|donut|pizza|ice ?cream|pie|bread|apple|fruit|banana|(?:foot|basket|base|snow|beach)?ball|balloon|kite|heart|snow ?globe|hat|mitten|boot|shoe|crown|sword|shield|chair|table|bed|book|lamp|clock|drum|guitar|piano|flag|sign|fence|bridge|rock|stone|gem|crystal|diamond)\b/i;

const WHEELED_RE =
  /\b(car|truck|train|bus|bike|bicycle|tractor|scooter|taxi|wagon|van|jeep|ambulance|firetruck|race ?car|skateboard|roller ?skate)\b/i;

const NON_WHEELED_VEHICLE_RE =
  /\b(boat|ship|sleigh|sled|canoe|kayak|submarine|raft|yacht|sailboat|rocket|plane|airplane|jet|helicopter|ufo)\b/i;

const NO_FEET_RE =
  /\b(snake|worm|snail|slug|fish|whale|dolphin|shark|octopus|jellyfish|ghost|mermaid|caterpillar|seal|walrus)\b/i;

const NO_WINGS_RE = /\b(ghost|witch|wizard|superhero|santa|reindeer|balloon|cloud|star|snowflake)\b/i;

/** Whether a drawing depicts a living/character creature that gets cartoon eyes & cheeks. */
export function isLivingKind(kind: string, behavior: Behavior): boolean {
  if (behavior === "vehicle") return false;
  if (NON_LIVING_RE.test(kind)) return false;
  return true;
}

/** Whether a creature should get cute animated cartoon wheels. */
export function hasWheels(kind: string, behavior: Behavior): boolean {
  if (NON_WHEELED_VEHICLE_RE.test(kind)) return false;
  return behavior === "vehicle" || WHEELED_RE.test(kind);
}

/** Whether a creature should get little rounded nub feet. */
export function hasFeet(kind: string, behavior: Behavior): boolean {
  if (behavior !== "walker" && behavior !== "hopper") return false;
  if (!isLivingKind(kind, behavior)) return false;
  return !NO_FEET_RE.test(kind);
}

/** Whether a flying creature should get cute fluttering cartoon wings. */
export function hasWings(kind: string, behavior: Behavior): boolean {
  if (behavior !== "flyer") return false;
  if (!isLivingKind(kind, behavior)) return false;
  return !NO_WINGS_RE.test(kind);
}

// ---------------------------------------------------------------------------
// Shared GPU resources (created lazily once per browser session)

const TOY_PALETTE: ReadonlyArray<{ hex: string; rgb: [number, number, number] }> = [
  { hex: "#e85d56", rgb: [232, 93, 86] },   // coral red
  { hex: "#f2913d", rgb: [242, 145, 61] },  // tangerine
  { hex: "#f4c44e", rgb: [244, 196, 78] },  // sunny yellow
  { hex: "#52b788", rgb: [82, 183, 136] },  // mint green
  { hex: "#4da8da", rgb: [77, 168, 218] },  // sky blue
  { hex: "#7b6fe0", rgb: [123, 111, 224] }, // periwinkle
  { hex: "#ec7fa9", rgb: [236, 127, 169] }, // berry pink
  { hex: "#9c6b4e", rgb: [156, 107, 78] },  // cozy cocoa
  { hex: "#535b78", rgb: [83, 91, 120] },   // slate plum
  { hex: "#f5e6d3", rgb: [245, 230, 211] }, // warm cream
];

interface SharedCartoonResources {
  toonGradient: THREE.DataTexture;
  outlineMat: THREE.MeshBasicMaterial;
  bodyOutlineMat: THREE.MeshBasicMaterial;
  sphereGeo: THREE.SphereGeometry;
  lowSphereGeo: THREE.SphereGeometry;
  eyeBaseGeo: THREE.BufferGeometry;
  eyePupilGeo: THREE.BufferGeometry;
  vertexBasicMat: THREE.MeshBasicMaterial;
  cheekMat: THREE.MeshToonMaterial;
  wheelGeo: THREE.BufferGeometry;
  wheelMat: THREE.MeshToonMaterial;
  shadowGeo: THREE.PlaneGeometry;
  shadowMat: THREE.MeshBasicMaterial;
  flyerShadowMat: THREE.MeshBasicMaterial;
  toyMats: THREE.MeshToonMaterial[];
  wingMats: THREE.MeshToonMaterial[];
}

export function paintGeoPart(
  geo: THREE.BufferGeometry,
  hex: string,
  px = 0,
  py = 0,
  pz = 0,
  sx = 1,
  sy = 1,
  sz = 1,
): THREE.BufferGeometry {
  const g = geo;
  const m = new THREE.Matrix4().compose(
    new THREE.Vector3(px, py, pz),
    new THREE.Quaternion(),
    new THREE.Vector3(sx, sy, sz),
  );
  g.applyMatrix4(m);
  const col = new THREE.Color(hex);
  const n = g.attributes.position!.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const k = i * 3;
    arr[k] = col.r;
    arr[k + 1] = col.g;
    arr[k + 2] = col.b;
  }
  g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  g.deleteAttribute("uv");
  return g;
}

export function mergePainted(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false)!;
  for (const p of parts) p.dispose();
  merged.computeBoundingSphere();
  return merged;
}

let shared: SharedCartoonResources | null = null;

function makeSoftToonGradient(): THREE.DataTexture {
  // Smooth-stepped 3-band ramp: keeps shadow side cheerful (0.68), soft mid (0.87), bright lit (1.0).
  const width = 32;
  const data = new Uint8Array(width * 4);
  const smooth = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  for (let i = 0; i < width; i++) {
    const u = i / (width - 1);
    const s1 = smooth(0.30, 0.42, u);
    const s2 = smooth(0.68, 0.80, u);
    const v = Math.round((0.68 + 0.19 * s1 + 0.13 * s2) * 255);
    data[i * 4] = v;
    data[i * 4 + 1] = v;
    data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, width, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function makeContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(32, 32, 3, 32, 32, 31);
  g.addColorStop(0, "rgba(28, 25, 48, 0.50)");
  g.addColorStop(0.52, "rgba(28, 25, 48, 0.24)");
  g.addColorStop(0.82, "rgba(28, 25, 48, 0.07)");
  g.addColorStop(1, "rgba(28, 25, 48, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function makeOutlineMaterial(): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({
    color: "#2b233a",
    side: THREE.BackSide,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      transformed += normalize( normal ) * 0.017;`,
    );
  };
  mat.customProgramCacheKey = () => "sketch-cartoon-outline-v1";
  return mat;
}

/**
 * Bold ink outline for drawing bodies. Unlike the thin rim used on eyes, it
 * grows with camera distance so characters keep a crisp, picture-book
 * silhouette against the scenery instead of fading into it.
 */
function makeBodyOutlineMaterial(): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({
    color: "#17111f",
    side: THREE.BackSide,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      "#include <project_vertex>",
      `vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );
      vec3 inkN = normalize( normalMatrix * normal );
      // ~3cm up close, thickening with distance (capped) so it reads on screen.
      float inkW = clamp( 0.026 + 0.0042 * -mvPosition.z, 0.026, 0.11 );
      mvPosition.xyz += inkN * inkW;
      gl_Position = projectionMatrix * mvPosition;`,
    );
  };
  mat.customProgramCacheKey = () => "sketch-cartoon-body-outline-v2";
  return mat;
}

export function getShared(): SharedCartoonResources {
  if (shared) return shared;
  const toonGradient = makeSoftToonGradient();
  const outlineMat = makeOutlineMaterial();
  const bodyOutlineMat = makeBodyOutlineMaterial();
  const sphereGeo = new THREE.SphereGeometry(1, 10, 8);
  const lowSphereGeo = new THREE.SphereGeometry(1, 7, 5);

  // Merged eye base (ink rim + white sclera) and pupil (pupil + 2 catchlights)
  // cuts eye draw calls from 5 per eye -> 2 per eye with identical look.
  const eyeBaseGeo = mergePainted([
    paintGeoPart(new THREE.SphereGeometry(1, 10, 8), "#2b233a", 0, 0, -0.05, 1.14, 1.24, 0.34),
    paintGeoPart(new THREE.SphereGeometry(1, 10, 8), "#f8f9ff", 0, 0, 0, 1.0, 1.12, 0.54),
  ]);
  const eyePupilGeo = mergePainted([
    paintGeoPart(new THREE.SphereGeometry(1, 10, 8), "#191628", 0, 0, 0.36, 0.52, 0.58, 0.32),
    paintGeoPart(new THREE.SphereGeometry(1, 7, 5), "#ffffff", 0.17, 0.22, 0.56, 0.21, 0.21, 0.14),
    paintGeoPart(new THREE.SphereGeometry(1, 6, 4), "#ffffff", -0.15, -0.14, 0.54, 0.095, 0.095, 0.08),
  ]);
  const vertexBasicMat = new THREE.MeshBasicMaterial({ vertexColors: true });

  const cheekMat = new THREE.MeshToonMaterial({
    color: "#ff8fab",
    emissive: "#ff8fab",
    emissiveIntensity: 0.18,
    gradientMap: toonGradient,
  });

  // Merged wheel (tire + hub + spoke) cuts vehicle wheel draw calls 3x.
  const tireRaw = new THREE.CylinderGeometry(1, 1, 0.56, 12);
  tireRaw.rotateX(Math.PI / 2);
  const hubRaw = new THREE.CylinderGeometry(0.56, 0.56, 0.62, 10);
  hubRaw.rotateX(Math.PI / 2);
  const wheelGeo = mergePainted([
    paintGeoPart(tireRaw, "#2c2838"),
    paintGeoPart(hubRaw, "#faf4ea"),
    paintGeoPart(new THREE.BoxGeometry(0.92, 0.18, 0.66), "#ff7a6b"),
  ]);
  const wheelMat = new THREE.MeshToonMaterial({
    vertexColors: true,
    gradientMap: toonGradient,
  });

  const shadowGeo = new THREE.PlaneGeometry(1, 1);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowTex = makeContactShadowTexture();
  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const flyerShadowMat = new THREE.MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });

  const toyMats = TOY_PALETTE.map(
    (p) =>
      new THREE.MeshToonMaterial({
        color: p.hex,
        emissive: p.hex,
        emissiveIntensity: 0.08,
        gradientMap: toonGradient,
      }),
  );
  const wingMats = TOY_PALETTE.map((p) => {
    const c = new THREE.Color(p.hex).lerp(new THREE.Color("#ffffff"), 0.42);
    return new THREE.MeshToonMaterial({
      color: c,
      emissive: c,
      emissiveIntensity: 0.14,
      gradientMap: toonGradient,
    });
  });

  shared = {
    toonGradient,
    outlineMat,
    bodyOutlineMat,
    sphereGeo,
    lowSphereGeo,
    eyeBaseGeo,
    eyePupilGeo,
    vertexBasicMat,
    cheekMat,
    wheelGeo,
    wheelMat,
    shadowGeo,
    shadowMat,
    flyerShadowMat,
    toyMats,
    wingMats,
  };
  return shared;
}

function pickPaletteIndex(rgb: [number, number, number], avoidCream = false): number {
  let best = 0;
  let bestDist = Infinity;
  const maxIdx = avoidCream ? TOY_PALETTE.length - 1 : TOY_PALETTE.length;
  for (let i = 0; i < maxIdx; i++) {
    const p = TOY_PALETTE[i]!.rgb;
    const d = (rgb[0] - p[0]) ** 2 + (rgb[1] - p[1]) ** 2 + (rgb[2] - p[2]) ** 2;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/**
 * Creates a soft 3-step toon material with tactile plush/felt fresnel sheen,
 * subtle woven paper/felt micro-texture, and warm wrap-light lift that adapts
 * live to the active graphics style. Caller owns and disposes `material` and
 * `tex` (never `gradientMap`, which is shared).
 */
export function createCartoonBodyMaterial(tex: THREE.Texture): THREE.MeshToonMaterial {
  const res = getShared();
  const mat = new THREE.MeshToonMaterial({
    map: tex,
    gradientMap: res.toonGradient,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uStyleAmount = graphicsUniforms.uStyleAmount;
    shader.uniforms.uRimStrength = graphicsUniforms.uRimStrength;
    shader.uniforms.uGrainStrength = graphicsUniforms.uGrainStrength;
    shader.uniforms.uWrapStrength = graphicsUniforms.uWrapStrength;
    shader.uniforms.uRimColor = graphicsUniforms.uRimColor;

    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vPlushLocal;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPlushLocal = position;");

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uStyleAmount;
        uniform float uRimStrength;
        uniform float uGrainStrength;
        uniform float uWrapStrength;
        uniform vec3 uRimColor;
        varying vec3 vPlushLocal;
        float plHash(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }`,
      )
      .replace(
        "#include <opaque_fragment>",
        `vec3 plN = normalize( normal );
        vec3 plV = normalize( vViewPosition );
        float ndv = max( dot( plN, plV ), 0.0 );
        float cartoonRim = pow( 1.0 - ndv, 2.4 );
        // Subtle woven plush/felt micro-grain so crayon drawings feel like tactile stitched toys
        float weave = (plHash(floor(vPlushLocal.xy * 110.0)) - 0.5) * 0.55 + (sin(vPlushLocal.x * 180.0) * sin(vPlushLocal.y * 180.0)) * 0.45;
        outgoingLight *= 1.0 + weave * uGrainStrength * 0.85 * uStyleAmount;
        // Soft plush velvet fuzz rim (stronger in Diorama & Plush Clay modes, classic baseline otherwise)
        float rimBoost = 0.24 + uRimStrength * 0.65;
        float fuzzRim = pow( 1.0 - ndv, 1.85 );
        vec3 rimTint = mix( diffuseColor.rgb, uRimColor, 0.56 );
        outgoingLight += diffuseColor.rgb * (0.14 + uWrapStrength * 0.16)
          + rimTint * cartoonRim * rimBoost
          + rimTint * fuzzRim * uRimStrength * 0.16 * uStyleAmount;
        // Drawings are the stars: lean toward their true (unlit) colours so
        // they stay bright whatever the sky/theme, then punch up saturation
        // and keep highlights under the bloom threshold so whites never glow.
        outgoingLight = mix( outgoingLight, diffuseColor.rgb * 1.04, 0.3 );
        float popL = dot( outgoingLight, vec3( 0.299, 0.587, 0.114 ) );
        outgoingLight = max( mix( vec3( popL ), outgoingLight, 1.16 ), vec3( 0.0 ) );
        outgoingLight = min( outgoingLight, vec3( 1.22 ) );
        #include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => "sketch-cartoon-body-plush-v4";
  return mat;
}

// ---------------------------------------------------------------------------
// Procedural rig types & builders

export interface EyeUnit {
  group: THREE.Group;
  pupilPivot: THREE.Object3D;
  /** Eye anchor in normalized rig coordinates (for look-at calculations). */
  anchor: THREE.Vector3;
  outward: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
}

export interface FootUnit {
  group: THREE.Group;
  baseX: number;
  baseY: number;
  baseZ: number;
  phaseOffset: number;
  strideAxis: "x" | "z";
  strideSign: 1 | -1;
}

export interface WingUnit {
  pivot: THREE.Group;
  side: -1 | 1;
  flapAxis: "x" | "z";
  baseAngle: number;
}

export interface WheelUnit {
  group: THREE.Group;
  spinAxis: "x" | "z";
  spinDir: number;
}

export interface CartoonLodThresholds {
  outlineDistSq: number;
  faceDistSq: number;
  limbDistSq: number;
  shadowCastDistSq: number;
}

export interface CartoonRig {
  rig: THREE.Group;
  bodyGroup: THREE.Group;
  bodyMesh: THREE.Mesh;
  outlineMesh: THREE.Mesh;
  faceGroup: THREE.Group | null;
  limbGroup: THREE.Group | null;
  wingGroup: THREE.Group | null;
  shadow: THREE.Mesh;
  shadowBaseScaleX: number;
  shadowBaseScaleZ: number;
  bodyLift: number;
  eyes: EyeUnit[];
  feet: FootUnit[];
  wings: WingUnit[];
  wheels: WheelUnit[];
  living: boolean;
  outlineVisible: boolean;
  faceVisible: boolean;
  limbVisible: boolean;
  castShadowOn: boolean;
  nextBlinkAt: number;
  blinkT: number;
  doubleBlink: boolean;
  wasBlinking: boolean;
  feetAtRest: boolean;
  lookX: number;
  lookY: number;
}

export function makeEyeUnit(
  res: SharedCartoonResources,
  pos: THREE.Vector3,
  rotY: number,
  radius: number,
  bodyLift: number,
): EyeUnit {
  const group = new THREE.Group();
  group.position.copy(pos);
  group.rotation.y = rotY;
  group.scale.setScalar(radius);

  const base = new THREE.Mesh(res.eyeBaseGeo, res.vertexBasicMat);
  const pupil = new THREE.Mesh(res.eyePupilGeo, res.vertexBasicMat);
  group.add(base, pupil);

  const c = Math.cos(rotY), s = Math.sin(rotY);
  return {
    group,
    pupilPivot: pupil,
    anchor: new THREE.Vector3(pos.x, pos.y + bodyLift, pos.z),
    outward: new THREE.Vector3(s, 0, c),
    right: new THREE.Vector3(c, 0, -s),
    up: new THREE.Vector3(0, 1, 0),
  };
}

function makeCheek(res: SharedCartoonResources, x: number, y: number, z: number, rotY: number, radius: number): THREE.Mesh {
  const cheek = new THREE.Mesh(res.lowSphereGeo, res.cheekMat);
  cheek.position.set(x, y, z);
  cheek.rotation.y = rotY;
  cheek.scale.set(radius * 0.85, radius * 0.48, radius * 0.28);
  return cheek;
}

function makeFoot(res: SharedCartoonResources, mat: THREE.MeshToonMaterial, facing: Creation["facing"]): THREE.Group {
  const g = new THREE.Group();
  const nub = new THREE.Mesh(res.sphereGeo, mat);
  const rim = new THREE.Mesh(res.sphereGeo, res.outlineMat);
  // Slightly elongated paw/shoe along the forward axis of travel.
  if (facing === "front") {
    nub.scale.set(0.068, 0.048, 0.092);
    rim.scale.set(0.068 * 1.14, 0.048 * 1.14, 0.092 * 1.14);
  } else {
    nub.scale.set(0.092, 0.048, 0.068);
    rim.scale.set(0.092 * 1.14, 0.048 * 1.14, 0.068 * 1.14);
  }
  g.add(nub, rim);
  return g;
}

function makeWheel(res: SharedCartoonResources, radius: number, faceAlongX: boolean): THREE.Group {
  const g = new THREE.Group();
  const mesh = new THREE.Mesh(res.wheelGeo, res.wheelMat);
  if (faceAlongX) mesh.rotation.y = Math.PI / 2;
  mesh.scale.setScalar(radius);
  g.add(mesh);
  return g;
}

/**
 * Builds the full cartoon creature rig (inflated body + inked outline +
 * optional eyes/cheeks, feet, wings, wheels + soft contact shadow).
 */
export function buildCartoonRig(
  data: Creation,
  geometry: THREE.BufferGeometry,
  bodyMat: THREE.MeshToonMaterial,
  anatomy: BodyAnatomy,
): CartoonRig {
  const res = getShared();
  const living = isLivingKind(data.kind, data.behavior);
  const wantFeet = hasFeet(data.kind, data.behavior);
  const wantWings = hasWings(data.kind, data.behavior);
  const wantWheels = hasWheels(data.kind, data.behavior);

  const bodyLift = wantWheels ? 0.10 : wantFeet ? 0.055 : 0;

  const rig = new THREE.Group();
  rig.scale.setScalar(data.size);

  const bodyGroup = new THREE.Group();
  bodyGroup.position.y = bodyLift;
  rig.add(bodyGroup);

  const bodyMesh = new THREE.Mesh(geometry, bodyMat);
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = false;
  bodyMesh.userData.creationId = data.id;
  bodyGroup.add(bodyMesh);

  // Inverted-hull ink outline sharing the body's exact BufferGeometry.
  const outlineMesh = new THREE.Mesh(geometry, res.bodyOutlineMat);
  outlineMesh.castShadow = false;
  outlineMesh.receiveShadow = false;
  bodyGroup.add(outlineMesh);

  // --- Cartoon Eyes & Rosy Cheeks (living creatures without their own drawn eyes, grouped for LOD) ---
  const eyes: EyeUnit[] = [];
  let faceGroup: THREE.Group | null = null;
  if (living && data.googlyEyes !== false) {
    faceGroup = new THREE.Group();
    bodyGroup.add(faceGroup);
    if (data.facing === "front") {
      const { left, right, radius } = anatomy.frontEyes;
      const eL = makeEyeUnit(res, new THREE.Vector3(left.x, left.y, left.z + radius * 0.12), -0.08, radius, bodyLift);
      const eR = makeEyeUnit(res, new THREE.Vector3(right.x, right.y, right.z + radius * 0.12), 0.08, radius, bodyLift);
      faceGroup.add(eL.group, eR.group);
      eyes.push(eL, eR);

      // Cute blush cheeks tucked below and slightly outside each eye.
      const cheekY = Math.max(0.18, left.y - radius * 1.15);
      const cheekOffsetX = radius * 0.55;
      faceGroup.add(
        makeCheek(res, left.x - cheekOffsetX, cheekY, left.z * 0.92 + radius * 0.06, -0.22, radius),
        makeCheek(res, right.x + cheekOffsetX, cheekY, right.z * 0.92 + radius * 0.06, 0.22, radius),
      );
    } else {
      const dir = data.facing === "right" ? 1 : -1;
      const se = data.facing === "right" ? anatomy.sideEye.right : anatomy.sideEye.left;
      const r = se.radius;
      const rotFront = dir * 0.24;
      const rotBack = Math.PI - dir * 0.24;
      const ePos = makeEyeUnit(res, new THREE.Vector3(se.x, se.y, se.z + r * 0.12), rotFront, r, bodyLift);
      const eNeg = makeEyeUnit(res, new THREE.Vector3(se.x, se.y, -se.z - r * 0.12), rotBack, r, bodyLift);
      faceGroup.add(ePos.group, eNeg.group);
      eyes.push(ePos, eNeg);

      const cheekY = Math.max(0.18, se.y - r * 1.12);
      const cheekX = se.x - dir * r * 0.38;
      faceGroup.add(
        makeCheek(res, cheekX, cheekY, se.z * 0.94 + r * 0.05, rotFront * 0.6, r),
        makeCheek(res, cheekX, cheekY, -se.z * 0.94 - r * 0.05, Math.PI - rotFront * 0.6, r),
      );
    }
  }

  // --- Little Nub Feet (living walkers & hoppers) ---
  const feet: FootUnit[] = [];
  let limbGroup: THREE.Group | null = null;
  if (wantFeet) {
    limbGroup = new THREE.Group();
    rig.add(limbGroup);
    const footMat = res.toyMats[pickPaletteIndex(anatomy.dominantRgb, true)]!;
    const footY = 0.046;
    if (data.facing === "front") {
      const span = Math.max(0.085, Math.min(0.22, anatomy.bottom.width * 0.28));
      const cx = anatomy.bottom.centerX;
      const fL = makeFoot(res, footMat, "front");
      const fR = makeFoot(res, footMat, "front");
      fL.position.set(cx - span, footY, 0.02);
      fR.position.set(cx + span, footY, 0.02);
      limbGroup.add(fL, fR);
      feet.push(
        { group: fL, baseX: cx - span, baseY: footY, baseZ: 0.02, phaseOffset: 0, strideAxis: "z", strideSign: 1 },
        { group: fR, baseX: cx + span, baseY: footY, baseZ: 0.02, phaseOffset: Math.PI, strideAxis: "z", strideSign: 1 },
      );
    } else {
      const dir: 1 | -1 = data.facing === "right" ? 1 : -1;
      const cx = anatomy.bottom.centerX;
      const spreadZ = Math.max(0.06, Math.min(0.11, anatomy.bottom.z * 0.55));
      if (anatomy.width > 1.15) {
        // Quadruped-shaped side drawing: 4 little trotting feet!
        const spreadX = Math.max(0.14, Math.min(0.32, anatomy.bottom.width * 0.30));
        const coords: Array<[number, number, number]> = [
          [cx + dir * spreadX, spreadZ, 0],
          [cx + dir * spreadX, -spreadZ, Math.PI],
          [cx - dir * spreadX, spreadZ, Math.PI],
          [cx - dir * spreadX, -spreadZ, 0],
        ];
        for (const [fx, fz, po] of coords) {
          const f = makeFoot(res, footMat, data.facing);
          f.position.set(fx, footY, fz);
          limbGroup.add(f);
          feet.push({ group: f, baseX: fx, baseY: footY, baseZ: fz, phaseOffset: po, strideAxis: "x", strideSign: dir });
        }
      } else {
        // Upright side drawing: 2 little striding feet.
        const f1 = makeFoot(res, footMat, data.facing);
        const f2 = makeFoot(res, footMat, data.facing);
        f1.position.set(cx + dir * 0.02, footY, spreadZ);
        f2.position.set(cx + dir * 0.02, footY, -spreadZ);
        limbGroup.add(f1, f2);
        feet.push(
          { group: f1, baseX: cx + dir * 0.02, baseY: footY, baseZ: spreadZ, phaseOffset: 0, strideAxis: "x", strideSign: dir },
          { group: f2, baseX: cx + dir * 0.02, baseY: footY, baseZ: -spreadZ, phaseOffset: Math.PI, strideAxis: "x", strideSign: dir },
        );
      }
    }
  }

  // --- Tiny Fluttering Wings (living flyers) ---
  const wings: WingUnit[] = [];
  let wingGroup: THREE.Group | null = null;
  if (wantWings) {
    wingGroup = new THREE.Group();
    bodyGroup.add(wingGroup);
    const wingMat = res.wingMats[pickPaletteIndex(anatomy.dominantRgb, false)]!;
    if (data.facing === "front") {
      // Wings attached on left & right shoulders, flapping around Z.
      for (const side of [-1, 1] as const) {
        const pivot = new THREE.Group();
        const anchorX = side < 0 ? anatomy.mid.minX + 0.02 : anatomy.mid.maxX - 0.02;
        pivot.position.set(anchorX, anatomy.mid.y, -anatomy.mid.z * 0.15);
        const blade = new THREE.Mesh(res.sphereGeo, wingMat);
        blade.scale.set(0.16, 0.08, 0.036);
        blade.position.x = side * 0.125;
        const rim = new THREE.Mesh(res.sphereGeo, res.outlineMat);
        rim.scale.set(0.16 * 1.13, 0.08 * 1.16, 0.036 * 1.25);
        rim.position.x = side * 0.125;
        pivot.add(blade, rim);
        wingGroup.add(pivot);
        wings.push({ pivot, side, flapAxis: "z", baseAngle: side * 0.15 });
      }
    } else {
      // Wings attached on +Z and -Z flanks, flapping around X.
      for (const side of [-1, 1] as const) {
        const pivot = new THREE.Group();
        pivot.position.set(anatomy.mid.centerX, anatomy.mid.y, side * (anatomy.mid.z * 0.78));
        const blade = new THREE.Mesh(res.sphereGeo, wingMat);
        blade.scale.set(0.105, 0.042, 0.165);
        blade.position.z = side * 0.125;
        const rim = new THREE.Mesh(res.sphereGeo, res.outlineMat);
        rim.scale.set(0.105 * 1.15, 0.042 * 1.22, 0.165 * 1.13);
        rim.position.z = side * 0.125;
        pivot.add(blade, rim);
        wingGroup.add(pivot);
        wings.push({ pivot, side, flapAxis: "x", baseAngle: -side * 0.18 });
      }
    }
  }

  // --- Spinning Cartoon Wheels (wheeled vehicles) ---
  const wheels: WheelUnit[] = [];
  if (wantWheels) {
    if (!limbGroup) {
      limbGroup = new THREE.Group();
      rig.add(limbGroup);
    }
    const wheelR = 0.14;
    if (data.facing === "front") {
      // Vehicle drives along +Z: wheels on left & right flanks, spinning around X.
      const wx = Math.max(0.28, anatomy.bottom.width * 0.48);
      const wz = Math.max(0.08, anatomy.bottom.z * 0.45);
      for (const sx of [-1, 1]) {
        const w = makeWheel(res, wheelR, true);
        w.position.set(anatomy.bottom.centerX + sx * wx, wheelR, wz * 0.2);
        limbGroup.add(w);
        wheels.push({ group: w, spinAxis: "x", spinDir: 1 });
      }
    } else {
      // Vehicle drives along ±X: front & rear wheels on both +Z and -Z sides, spinning around Z.
      const spanX = Math.max(0.22, Math.min(0.48, anatomy.bottom.width * 0.34));
      const wz = Math.max(0.13, anatomy.bottom.z * 0.92 + 0.025);
      const spinDir = data.facing === "right" ? -1 : 1;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const w = makeWheel(res, wheelR, false);
          w.position.set(anatomy.bottom.centerX + sx * spanX, wheelR, sz * wz);
          limbGroup.add(w);
          wheels.push({ group: w, spinAxis: "z", spinDir });
        }
      }
    }
  }

  // --- Soft Contact Shadow Blob ---
  const isFlyer = data.behavior === "flyer";
  const shadow = new THREE.Mesh(res.shadowGeo, isFlyer ? res.flyerShadowMat : res.shadowMat);
  const shadowBaseScaleX = Math.max(0.7, anatomy.width * 1.15) * data.size;
  const shadowBaseScaleZ = Math.max(0.65, Math.max(anatomy.maxZ * 3.8, anatomy.width * 0.75)) * data.size;
  shadow.scale.set(shadowBaseScaleX, 1, shadowBaseScaleZ);
  shadow.position.y = 0.028;

  return {
    rig,
    bodyGroup,
    bodyMesh,
    outlineMesh,
    faceGroup,
    limbGroup,
    wingGroup,
    shadow,
    shadowBaseScaleX,
    shadowBaseScaleZ,
    bodyLift,
    eyes,
    feet,
    wings,
    wheels,
    living,
    outlineVisible: true,
    faceVisible: true,
    limbVisible: true,
    castShadowOn: true,
    nextBlinkAt: performance.now() + 1800 + Math.random() * 3500,
    blinkT: 0,
    doubleBlink: false,
    wasBlinking: false,
    feetAtRest: true,
    lookX: 0,
    lookY: 0,
  };
}

/** Distance-based LOD for cartoon outline, eyes/cheeks, limbs, and shadow casting. */
export function applyCartoonLod(crig: CartoonRig, distSq: number, lod: CartoonLodThresholds) {
  const showOutline = distSq < lod.outlineDistSq;
  if (showOutline !== crig.outlineVisible) {
    crig.outlineVisible = showOutline;
    crig.outlineMesh.visible = showOutline;
  }
  const showFace = distSq < lod.faceDistSq;
  if (showFace !== crig.faceVisible) {
    crig.faceVisible = showFace;
    if (crig.faceGroup) crig.faceGroup.visible = showFace;
  }
  const showLimb = distSq < lod.limbDistSq;
  if (showLimb !== crig.limbVisible) {
    crig.limbVisible = showLimb;
    if (crig.limbGroup) crig.limbGroup.visible = showLimb;
    if (crig.wingGroup) crig.wingGroup.visible = showLimb;
  }
  const castShadow = lod.shadowCastDistSq > 0 && distSq < lod.shadowCastDistSq;
  if (castShadow !== crig.castShadowOn) {
    crig.castShadowOn = castShadow;
    crig.bodyMesh.castShadow = castShadow;
  }
}

/** Ensures all cartoon detail meshes are visible (e.g. before cloning for a share card). */
export function setCartoonFullDetail(crig: CartoonRig) {
  if (!crig.outlineVisible) {
    crig.outlineVisible = true;
    crig.outlineMesh.visible = true;
  }
  if (!crig.faceVisible) {
    crig.faceVisible = true;
    if (crig.faceGroup) crig.faceGroup.visible = true;
  }
  if (!crig.limbVisible) {
    crig.limbVisible = true;
    if (crig.limbGroup) crig.limbGroup.visible = true;
    if (crig.wingGroup) crig.wingGroup.visible = true;
  }
}

// ---------------------------------------------------------------------------
// Per-frame cartoon animation (zero heap allocations)

const _localPlayer = new THREE.Vector3();
const _toPlayer = new THREE.Vector3();

export function animateCartoonRig(
  crig: CartoonRig,
  dt: number,
  t: number,
  now: number,
  phase: number,
  moving: number,
  hopping: boolean,
  hopFrac: number,
  playerWorldPos: THREE.Vector3,
  distToPlayerSq: number,
  creatureSize: number,
  wheelSpeed: number,
  rootX = 0,
  rootY = 0,
  rootZ = 0,
  rootYaw = 0,
  pivotY = 0,
) {
  // 1. Blinking + pupil tracking toward nearby player (skipped when eyes are LOD-hidden).
  if (crig.faceVisible && crig.eyes.length > 0) {
    if (crig.blinkT > 0) {
      crig.blinkT = Math.max(0, crig.blinkT - dt * 6.5);
      if (crig.blinkT === 0 && crig.doubleBlink) {
        crig.doubleBlink = false;
        crig.blinkT = 1;
      }
    } else if (now >= crig.nextBlinkAt) {
      crig.blinkT = 1;
      crig.doubleBlink = Math.random() < 0.22;
      crig.nextBlinkAt = now + 2400 + Math.random() * 3800;
    }

    const blinking = crig.blinkT > 0;
    const updateBlinkScale = blinking || crig.wasBlinking;
    crig.wasBlinking = blinking;
    const blinkClose = blinking ? Math.sin(crig.blinkT * Math.PI) : 0;
    const eyeScaleY = 1 - blinkClose * 0.92;

    // Transform player eye-level into creature rig local space when nearby (11m -> 121 sq)
    // using analytical inverse of root translation + yaw + rig scale (avoids updateWorldMatrix + Matrix4.invert).
    let trackActive = false;
    if (distToPlayerSq < 121) {
      const invS = 1 / Math.max(0.01, creatureSize);
      const dx = playerWorldPos.x - rootX;
      const dy = playerWorldPos.y + 1.15 - (rootY + pivotY);
      const dz = playerWorldPos.z - rootZ;
      const cosY = Math.cos(rootYaw);
      const sinY = Math.sin(rootYaw);
      _localPlayer.set((dx * cosY - dz * sinY) * invS, dy * invS, (dx * sinY + dz * cosY) * invS);
      trackActive = true;
    }

    const lerpK = Math.min(1, dt * 8);
    // Gentle idle glance when player is away so creatures still look alive.
    const idleX = Math.sin(t * 0.7 + phase) * 0.08;
    const idleY = Math.sin(t * 0.45 + phase * 1.7) * 0.05;

    for (const eye of crig.eyes) {
      if (updateBlinkScale) {
        const r = eye.group.scale.x;
        eye.group.scale.y = r * eyeScaleY;
      }

      let targetX = idleX;
      let targetY = idleY;
      if (trackActive) {
        _toPlayer.copy(_localPlayer).sub(eye.anchor);
        const len = _toPlayer.length();
        if (len > 1e-3) {
          _toPlayer.multiplyScalar(1 / len);
          const frontness = _toPlayer.dot(eye.outward);
          if (frontness > -0.25) {
            targetX = Math.max(-0.26, Math.min(0.26, _toPlayer.dot(eye.right) * 0.34));
            targetY = Math.max(-0.22, Math.min(0.22, _toPlayer.dot(eye.up) * 0.28));
          }
        }
      }
      const p = eye.pupilPivot.position;
      p.x += (targetX - p.x) * lerpK;
      p.y += (targetY - p.y) * lerpK;
      eye.pupilPivot.rotation.set(-p.y * 0.45, p.x * 0.45, 0);
    }
  }

  // Skip feet/wings/wheels animation when limbs are LOD-hidden.
  if (!crig.limbVisible) return;

  // 2. Little nub feet walk/hop animation.
  if (crig.feet.length > 0) {
    if (hopping) {
      crig.feetAtRest = false;
      const air = Math.sin(hopFrac * Math.PI);
      for (const f of crig.feet) {
        f.group.position.set(f.baseX, f.baseY - air * 0.025, f.baseZ);
        if (f.strideAxis === "z") f.group.rotation.set(air * 0.35, 0, 0);
        else f.group.rotation.set(0, 0, -air * 0.35);
      }
    } else if (moving > 0.01) {
      crig.feetAtRest = false;
      const walkCycle = t * 9.5 + phase;
      for (const f of crig.feet) {
        const s = Math.sin(walkCycle + f.phaseOffset);
        const lift = Math.max(0, Math.cos(walkCycle + f.phaseOffset)) * 0.055 * moving;
        const stride = s * 0.085 * moving * f.strideSign;
        if (f.strideAxis === "z") {
          f.group.position.set(f.baseX, f.baseY + lift, f.baseZ + stride);
          f.group.rotation.set(-s * 0.32 * moving * f.strideSign, 0, 0);
        } else {
          f.group.position.set(f.baseX + stride, f.baseY + lift, f.baseZ);
          f.group.rotation.set(0, 0, s * 0.32 * moving * f.strideSign);
        }
      }
    } else if (!crig.feetAtRest) {
      crig.feetAtRest = true;
      for (const f of crig.feet) {
        f.group.position.set(f.baseX, f.baseY, f.baseZ);
        f.group.rotation.set(0, 0, 0);
      }
    }
  }

  // 3. Fluttering wings for living flyers.
  if (crig.wings.length > 0) {
    const flap = Math.sin(t * 15.5 + phase) * 0.68;
    for (const w of crig.wings) {
      if (w.flapAxis === "z") {
        w.pivot.rotation.z = w.baseAngle + w.side * flap;
      } else {
        w.pivot.rotation.x = w.baseAngle + w.side * flap;
      }
    }
  }

  // 4. Spinning wheels for vehicles.
  if (crig.wheels.length > 0 && wheelSpeed > 0) {
    const wheelR = 0.14 * Math.max(0.5, creatureSize);
    const dAngle = (wheelSpeed * dt) / wheelR;
    for (const w of crig.wheels) {
      if (w.spinAxis === "z") w.group.rotation.z += dAngle * w.spinDir;
      else w.group.rotation.x += dAngle * w.spinDir;
    }
  }
}
