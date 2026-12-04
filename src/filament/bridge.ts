import * as THREE from "three";
import type { Theme } from "../theme.ts";
import {
  graphicsUniforms,
  PRESETS,
  type GraphicsPipeline,
  type GraphicsStyle,
  type GraphicsTier,
  type StyleController,
} from "../graphics.ts";
import { loadFilament, materialUrl, type FilamentNS, type MaterialName } from "./loader.ts";

/**
 * The village renderer: draws the live three.js scene graph with Google
 * Filament (WebAssembly). There is no three.js WebGLRenderer for the village;
 * see docs/renderer-migration.md for the history.
 *
 * three.js stays the scene graph: world building, characters, creatures,
 * animation, raycasting and labels are untouched. Every frame this bridge
 * mirrors visible meshes/points/sprites into Filament renderables, maps each
 * three.js material onto one of the Sketch Village Filament materials
 * (filament/materials/*.mat), and renders with Filament's sun shadows followed
 * by a post chain driven by the style presets in graphics.ts (bloom, ACES,
 * ink, grading, paper grain, vignette, FXAA).
 *
 * The same .mat sources compile for Metal/Vulkan for the native iOS/Android
 * apps.
 */

// ---------------------------------------------------------------------------
// Types

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type F = any;

interface GeoBuffers {
  vb: F;
  ib: F;
  vertexCount: number;
  indexCount: number;
  indexType32: boolean;
}

interface MatRec {
  name: MaterialName;
  mi: F;
  /** Pushes per-frame values (colour, opacity, size...) only when they changed. */
  update: (obj: THREE.Object3D) => void;
  textureVersion: number;
}

interface ObjRec {
  obj: THREE.Object3D;
  entity: F;
  inst: F;
  geo: GeoBuffers;
  geoSig: string;
  matRec: MatRec;
  material: THREE.Material;
  inScene: boolean;
  lastMatrix: Float32Array;
  cast: boolean;
  receive: boolean;
  seen: number;
}

/** A material parameter as last set on a Filament material instance (recorded for asset export). */
export type ExportParam =
  | { type: "float"; value: number }
  | { type: "float2" | "float3" | "float4"; value: number[] }
  | { type: "texture"; image: HTMLCanvasElement | null; srgb: boolean };

/** Raster state the bridge set explicitly; missing fields keep the .mat file's defaults. */
export interface ExportRaster {
  culling?: "none" | "front" | "back";
  depthWrite?: boolean;
  depthCulling?: boolean;
  polygonOffset?: [number, number];
}

export interface ExportPrimitive {
  material: MaterialName;
  params: Record<string, ExportParam>;
  raster: ExportRaster;
  geo: GeoData;
  /** Lit (sv_clay) primitives need tangent frames built from `geo.normals`. */
  lit: boolean;
  castShadows: boolean;
  receiveShadows: boolean;
  culling: boolean;
  priority: number;
  box: { center: number[]; halfExtent: number[] };
  extraAttributes?: Record<string, Float32Array>;
  /**
   * InstancedMesh: `geo` is the single base mesh and these are the per-instance
   * matrices (column-major mat4s) and linear RGB colours to bake at load time.
   */
  instances?: { matrices: Float32Array; colors: Float32Array | null };
}

export interface ExportNode {
  name: string;
  /** Column-major local matrix (relative to the parent node). */
  matrix: number[];
  children: number[];
  primitive?: ExportPrimitive;
}

interface Tracked {
  params: Record<string, ExportParam>;
  raster: ExportRaster;
}

interface PostPass {
  view: F;
  scene: F;
  entity: F;
  mi: F;
}

type BlendName = "opaque" | "transparent" | "add";

const LAYOUT = {
  position: 0,
  tangents: 1,
  color: 2,
  uv0: 3,
  custom0: 4,
  custom1: 5,
  custom2: 6,
} as const;

// ---------------------------------------------------------------------------
// Geometry conversion (three.js BufferGeometry -> flat typed arrays)

export interface GeoData {
  positions: Float32Array;
  normals: Float32Array | null;
  colors: Float32Array;
  uvs: Float32Array;
  c0: Float32Array;
  c1: Float32Array;
  c2: Float32Array;
  indices: Uint16Array | Uint32Array;
  min: [number, number, number];
  max: [number, number, number];
}

function readAttr(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, itemSize: number, fill = 0): Float32Array {
  const n = attr.count;
  const out = new Float32Array(n * itemSize).fill(fill);
  const src = attr.itemSize;
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < Math.min(itemSize, src); k++) {
      out[i * itemSize + k] = attr.getComponent(i, k);
    }
  }
  return out;
}

function faceNormals(positions: Float32Array): Float32Array {
  const n = positions.length / 3;
  const out = new Float32Array(n * 3);
  for (let t = 0; t + 2 < n; t += 3) {
    const a = t * 3, b = a + 3, c = a + 6;
    const e1x = positions[b]! - positions[a]!, e1y = positions[b + 1]! - positions[a + 1]!, e1z = positions[b + 2]! - positions[a + 2]!;
    const e2x = positions[c]! - positions[a]!, e2y = positions[c + 1]! - positions[a + 1]!, e2z = positions[c + 2]! - positions[a + 2]!;
    let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (let v = 0; v < 3; v++) {
      out[a + v * 3] = nx;
      out[a + v * 3 + 1] = ny;
      out[a + v * 3 + 2] = nz;
    }
  }
  return out;
}

const _m = new THREE.Matrix4();
const _nm = new THREE.Matrix3();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

/**
 * Converts a mesh (optionally an InstancedMesh, whose instances are baked into
 * one buffer so the whole batch stays a single Filament draw).
 */
function meshGeoData(mesh: THREE.Mesh, flat: boolean, useVertexColors: boolean): GeoData {
  let g = mesh.geometry as THREE.BufferGeometry;
  if (flat && g.index) g = g.toNonIndexed();
  const posAttr = g.getAttribute("position");
  const vCount = posAttr.count;
  const basePos = readAttr(posAttr, 3);
  let baseNorm: Float32Array;
  if (flat) baseNorm = faceNormals(basePos);
  else if (g.getAttribute("normal")) baseNorm = readAttr(g.getAttribute("normal"), 3);
  else {
    const tmp = g.clone();
    tmp.computeVertexNormals();
    baseNorm = readAttr(tmp.getAttribute("normal"), 3);
    tmp.dispose();
  }
  const colAttr = useVertexColors ? g.getAttribute("color") : undefined;
  const baseCol = colAttr ? readAttr(colAttr, 4, 1) : null;
  const uvAttr = g.getAttribute("uv");
  const baseUv = uvAttr ? readAttr(uvAttr, 2) : null;
  const baseIdx = g.index ? Array.from(g.index.array as ArrayLike<number>) : null;
  const idxPer = baseIdx ? baseIdx.length : vCount;

  const im = (mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh) : null;
  const instances = im ? im.count : 1;
  const total = vCount * instances;
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const colors = new Float32Array(total * 4).fill(1);
  const uvs = new Float32Array(total * 2);
  const c0 = new Float32Array(total * 4);
  const c1 = new Float32Array(total * 4);
  const c2 = new Float32Array(total * 4);
  const indices = total > 65535 ? new Uint32Array(idxPer * instances) : new Uint16Array(idxPer * instances);
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  for (let k = 0; k < instances; k++) {
    let tx = 0, tz = 0, yaw = 0, scale = 1;
    let ir = 1, ig = 1, ib = 1;
    if (im) {
      im.getMatrixAt(k, _m);
      _nm.getNormalMatrix(_m);
      const e = _m.elements;
      tx = e[12]!;
      tz = e[14]!;
      yaw = Math.atan2(e[8]!, e[0]!);
      scale = Math.hypot(e[0]!, e[1]!, e[2]!);
      if (im.instanceColor) {
        im.getColorAt(k, _c);
        ir = _c.r; ig = _c.g; ib = _c.b;
      }
    }
    // Sway origin includes the object's own placement (world.ts uses modelMatrix + instanceMatrix).
    const ow = mesh.matrixWorld.elements;
    const originX = tx + ow[12]!, originZ = tz + ow[14]!;
    const vBase = k * vCount;
    for (let i = 0; i < vCount; i++) {
      const s3 = i * 3, d3 = (vBase + i) * 3, d4 = (vBase + i) * 4, d2 = (vBase + i) * 2;
      let px = basePos[s3]!, py = basePos[s3 + 1]!, pz = basePos[s3 + 2]!;
      let nx = baseNorm[s3]!, ny = baseNorm[s3 + 1]!, nz = baseNorm[s3 + 2]!;
      c0[d4] = px; c0[d4 + 1] = py; c0[d4 + 2] = pz; c0[d4 + 3] = 1;
      if (im) {
        _v.set(px, py, pz).applyMatrix4(_m);
        px = _v.x; py = _v.y; pz = _v.z;
        _v.set(nx, ny, nz).applyMatrix3(_nm).normalize();
        nx = _v.x; ny = _v.y; nz = _v.z;
      }
      positions[d3] = px; positions[d3 + 1] = py; positions[d3 + 2] = pz;
      normals[d3] = nx; normals[d3 + 1] = ny; normals[d3 + 2] = nz;
      c2[d4] = nx; c2[d4 + 1] = ny; c2[d4 + 2] = nz;
      c1[d4] = originX; c1[d4 + 1] = originZ; c1[d4 + 2] = yaw; c1[d4 + 3] = scale;
      if (baseCol) {
        colors[d4] = baseCol[i * 4]! * ir;
        colors[d4 + 1] = baseCol[i * 4 + 1]! * ig;
        colors[d4 + 2] = baseCol[i * 4 + 2]! * ib;
        colors[d4 + 3] = baseCol[i * 4 + 3]!;
      } else {
        colors[d4] = ir; colors[d4 + 1] = ig; colors[d4 + 2] = ib; colors[d4 + 3] = 1;
      }
      if (baseUv) {
        uvs[d2] = baseUv[i * 2]!;
        uvs[d2 + 1] = baseUv[i * 2 + 1]!;
      }
      if (px < min[0]) min[0] = px;
      if (py < min[1]) min[1] = py;
      if (pz < min[2]) min[2] = pz;
      if (px > max[0]) max[0] = px;
      if (py > max[1]) max[1] = py;
      if (pz > max[2]) max[2] = pz;
    }
    const iBase = k * idxPer;
    if (baseIdx) {
      for (let i = 0; i < idxPer; i++) indices[iBase + i] = baseIdx[i]! + vBase;
    } else {
      for (let i = 0; i < idxPer; i++) indices[iBase + i] = vBase + i;
    }
  }
  if (g !== mesh.geometry) g.dispose();
  return { positions, normals, colors, uvs, c0, c1, c2, indices, min, max };
}

/** Expands Points (or a Sprite) into camera-facing quads for sv_billboard. */
function quadGeoData(
  centers: Float32Array,
  count: number,
  colors: Float32Array | null,
  phase: Float32Array | null,
  speed: Float32Array | null,
): GeoData {
  const vc = count * 4;
  const positions = new Float32Array(vc * 3);
  const cols = new Float32Array(vc * 4).fill(1);
  const uvs = new Float32Array(vc * 2);
  const c0 = new Float32Array(vc * 4);
  const indices = vc > 65535 ? new Uint32Array(count * 6) : new Uint16Array(count * 6);
  const corners = [0, 0, 1, 0, 1, 1, 0, 1];
  for (let i = 0; i < count; i++) {
    for (let c = 0; c < 4; c++) {
      const v = i * 4 + c;
      positions[v * 3] = centers[i * 3]!;
      positions[v * 3 + 1] = centers[i * 3 + 1]!;
      positions[v * 3 + 2] = centers[i * 3 + 2]!;
      uvs[v * 2] = corners[c * 2]!;
      uvs[v * 2 + 1] = corners[c * 2 + 1]!;
      if (colors) {
        cols[v * 4] = colors[i * 3]!;
        cols[v * 4 + 1] = colors[i * 3 + 1]!;
        cols[v * 4 + 2] = colors[i * 3 + 2]!;
      }
      c0[v * 4] = phase ? phase[i]! : 0;
      c0[v * 4 + 1] = speed ? speed[i]! : 0;
    }
    const b = i * 4, o = i * 6;
    indices[o] = b; indices[o + 1] = b + 1; indices[o + 2] = b + 2;
    indices[o + 3] = b; indices[o + 4] = b + 2; indices[o + 5] = b + 3;
  }
  return {
    positions,
    normals: null,
    colors: cols,
    uvs,
    c0,
    c1: new Float32Array(vc * 4),
    c2: new Float32Array(vc * 4),
    indices,
    min: [-1, -1, -1],
    max: [1, 1, 1],
  };
}

/** world.ts batchedGlowBillboards: quads whose corners are given by aOffset. */
function glowBillboardGeoData(geo: THREE.BufferGeometry): GeoData {
  const pos = readAttr(geo.getAttribute("position"), 3);
  const off = readAttr(geo.getAttribute("aOffset"), 2);
  const uv = readAttr(geo.getAttribute("uv"), 2);
  const n = pos.length / 3;
  const c0 = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    c0[i * 4 + 2] = off[i * 2]!;
    c0[i * 4 + 3] = off[i * 2 + 1]!;
  }
  const idx = geo.index!;
  const indices = new Uint16Array(Array.from(idx.array as ArrayLike<number>));
  return {
    positions: pos,
    normals: null,
    colors: new Float32Array(n * 4).fill(1),
    uvs: uv,
    c0,
    c1: new Float32Array(n * 4),
    c2: new Float32Array(n * 4),
    indices,
    min: [-1, -1, -1],
    max: [1, 1, 1],
  };
}

// ---------------------------------------------------------------------------
// Graphics pipeline facade

export interface FilamentGraphicsOptions {
  canvas: HTMLCanvasElement;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  theme: Theme;
  sun: THREE.DirectionalLight;
  /** Current style & tier; owns the shared uniforms. */
  style: StyleController;
}

export interface FilamentGraphics extends GraphicsPipeline {
  readonly ready: boolean;
  readonly stats: { renderables: number; drawn: number; frameMs: number };
  readonly error: string | null;
  /**
   * Copy of the next frame Filament draws (scaled to at most `maxW` wide), for
   * share cards. Resolves null if no frame is drawn within a second.
   */
  capture(maxW?: number): Promise<HTMLCanvasElement | null>;
  /** The live bridge once Filament has loaded (used by the native asset exporter). */
  readonly bridge: Bridge | null;
}

export function createFilamentGraphics(opts: FilamentGraphicsOptions): FilamentGraphics {
  const { canvas, scene, camera, theme, sun, style: three } = opts;
  const showStats = new URLSearchParams(location.search).has("stats");
  let size = { w: 1, h: 1, dpr: 1 };
  let bridge: Bridge | null = null;
  let error: string | null = null;
  const stats = { renderables: 0, drawn: 0, frameMs: 0 };

  const badge = createBadge(showStats);
  badge.set("Filament · loading…");

  loadFilament()
    .then((Filament) => {
      bridge = new Bridge(Filament, canvas, scene, camera, theme, sun);
      bridge.resize(size.w, size.h, size.dpr);
    })
    .catch((e: unknown) => {
      error = e instanceof Error ? e.message : String(e);
      badge.fail(`Sketch Village couldn't start 3D graphics on this browser (${error}). Try an up-to-date Chrome, Safari or Firefox.`);
      // eslint-disable-next-line no-console
      console.error("[filament]", e);
    });

  let badgeAt = 0;
  let ms = 0;
  let frames = 0;
  const captures: { maxW: number; resolve: (c: HTMLCanvasElement | null) => void }[] = [];

  function copyCanvas(maxW: number) {
    const k = Math.min(1, maxW / canvas.width);
    const c = document.createElement("canvas");
    c.width = Math.round(canvas.width * k);
    c.height = Math.round(canvas.height * k);
    c.getContext("2d")!.drawImage(canvas, 0, 0, c.width, c.height);
    return c;
  }

  return {
    get style() {
      return three.style;
    },
    get postActive() {
      return three.postActive;
    },
    get ready() {
      return bridge !== null;
    },
    get stats() {
      return stats;
    },
    get error() {
      return error;
    },
    get bridge() {
      return bridge;
    },
    setStyle: (s: GraphicsStyle, persist?: boolean) => three.setStyle(s, persist),
    cycleStyle: () => three.cycleStyle(),
    setTier: (t: GraphicsTier) => three.setTier(t),
    resize(w: number, h: number, dpr: number) {
      size = { w, h, dpr };
      bridge?.resize(w, h, dpr);
    },
    update(t: number) {
      three.update(t);
    },
    render() {
      if (!bridge) return;
      const t0 = performance.now();
      let drewFrame = false;
      try {
        drewFrame = bridge.render(three.style, three.tier);
      } catch (e) {
        error = `${describeError(e)} at ${bridge.stage}`;
        badge.fail(`3D graphics stopped working (${error}). Reload the page to try again.`);
        // eslint-disable-next-line no-console
        console.error("[filament]", e);
        bridge = null;
        return;
      }
      // The drawing buffer is only readable until the browser presents it, so copy now.
      if (drewFrame) for (const c of captures.splice(0)) c.resolve(copyCanvas(c.maxW));
      const now = performance.now();
      stats.frameMs = now - t0;
      stats.renderables = bridge.recordCount;
      stats.drawn = bridge.drawnCount;
      ms += stats.frameMs;
      frames++;
      if (now - badgeAt > 500) {
        badge.set(`Filament · ${three.style} · ${three.tier} · ${stats.drawn} objects · ${(ms / frames).toFixed(1)} ms CPU/frame`);
        badgeAt = now;
        ms = 0;
        frames = 0;
      }
    },
    onChange: (fn) => three.onChange(fn),
    capture(maxW = 1400) {
      return new Promise((resolve) => {
        const entry = { maxW, resolve };
        captures.push(entry);
        setTimeout(() => {
          const i = captures.indexOf(entry);
          if (i >= 0) {
            captures.splice(i, 1);
            resolve(null);
          }
        }, 1000);
      });
    },
    dispose() {
      bridge?.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// Bridge

export class Bridge {
  private engine: F;
  private swapChain: F;
  private renderer: F;
  private fScene: F;
  private view: F;
  private cameraEntity: F;
  private fCamera: F;
  private sunEntity: F;
  private materials = new Map<MaterialName, F>();
  private matRecs = new Map<THREE.Material, MatRec>();
  private textures = new Map<THREE.Texture, { tex: F; version: number }>();
  private records = new Map<THREE.Object3D, ObjRec>();
  private white: F;
  private linearSampler: F;
  private nearestSampler: F;
  private frame = 0;
  private warned = new Set<string>();
  drawnCount = 0;
  /** Last step reached, reported when Filament throws (its exceptions carry no message on the web). */
  stage = "init";

  // Post-processing
  private post: Record<"bright" | "blurH1" | "blurV1" | "blurH2" | "blurV2" | "final" | "fxaa", PostPass> | null = null;
  private targets: { tex: F[]; rts: F[] } = { tex: [], rts: [] };
  private rt: Record<string, { rt: F; color: F; depth?: F; w: number; h: number }> = {};
  private postCameraEntity: F;
  private postCamera: F;
  private fsVb: F;
  private fsIb: F;
  private width = 1;
  private height = 1;
  private dpr = 1;

  // Static per-theme values pushed into every lit/unlit material instance.
  private tracked = new WeakMap<object, Tracked>();
  private textureSources = new WeakMap<object, { canvas: HTMLCanvasElement; srgb: boolean }>();
  private themeVals: {
    fogColor: number[];
    hemiSky: number[];
    hemiGround: number[];
    sunRadiance: number[];
    sunDir: number[];
    bounceRadiance: number[];
    bounceDir: number[];
    envTop: number[];
    envHorizon: number[];
    envGround: number[];
    rimColor: number[];
    shadowTint: number[];
    inkColor: number[];
  };
  private fog: { near: number; far: number };
  private depthMode: number;
  private debugMode: number;

  constructor(
    private F: FilamentNS,
    canvas: HTMLCanvasElement,
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    private theme: Theme,
    private sun: THREE.DirectionalLight,
  ) {
    const params = new URLSearchParams(location.search);
    this.depthMode = Number(params.get("filamentDepth") ?? "1");
    this.debugMode = params.get("filamentDebug") === "depth" ? 1 : 0;

    this.engine = F.Engine.create(canvas, { antialias: false, alpha: false });
    this.swapChain = this.engine.createSwapChain();
    this.renderer = this.engine.createRenderer();
    this.fScene = this.engine.createScene();
    this.view = this.engine.createView();
    this.cameraEntity = F.EntityManager.get().create();
    this.fCamera = this.engine.createCamera(this.cameraEntity);
    this.fCamera.setExposureDirect(1.0);
    this.view.setCamera(this.fCamera);
    this.view.setScene(this.fScene);
    this.view.setPostProcessingEnabled(false);
    this.view.setShadowingEnabled(true);
    this.view.setShadowType(F.View$ShadowType.PCF);
    this.renderer.setClearOptions({ clearColor: [0, 0, 0, 1], clear: true });

    for (const name of [
      "sv_clay",
      "sv_unlit_opaque",
      "sv_unlit_transparent",
      "sv_unlit_add",
      "sv_billboard_transparent",
      "sv_billboard_add",
      "sv_sky",
      "sv_pond",
      "sv_post_bloom",
      "sv_post_final",
      "sv_post_fxaa",
    ] as MaterialName[]) {
      this.materials.set(name, this.engine.createMaterial(materialUrl(name)));
    }

    this.linearSampler = new F.TextureSampler(F.MinFilter.LINEAR_MIPMAP_LINEAR, F.MagFilter.LINEAR, F.WrapMode.REPEAT);
    this.nearestSampler = new F.TextureSampler(F.MinFilter.NEAREST, F.MagFilter.NEAREST, F.WrapMode.CLAMP_TO_EDGE);
    this.white = F.Texture.Builder()
      .width(1)
      .height(1)
      .levels(1)
      .sampler(F.Texture$Sampler.SAMPLER_2D)
      .format(F.Texture$InternalFormat.RGBA8)
      .build(this.engine);
    this.white.setImage(this.engine, 0, F.PixelBuffer(new Uint8Array([255, 255, 255, 255]), F.PixelDataFormat.RGBA, F.PixelDataType.UBYTE));

    // ---- Theme constants (mirrors world.ts lights + graphics.ts environment)
    const lin = (c: THREE.ColorRepresentation, k = 1) => {
      const col = new THREE.Color(c);
      return [col.r * k, col.g * k, col.b * k];
    };
    let hemi: THREE.HemisphereLight | null = null;
    let bounce: THREE.DirectionalLight | null = null;
    scene.traverse((o) => {
      if ((o as THREE.HemisphereLight).isHemisphereLight) hemi = o as THREE.HemisphereLight;
      else if ((o as THREE.DirectionalLight).isDirectionalLight && o !== sun) bounce = o as THREE.DirectionalLight;
    });
    const h = hemi as THREE.HemisphereLight | null;
    const b = bounce as THREE.DirectionalLight | null;
    const sunDir = sun.position.clone().sub(sun.target.position).normalize();
    const bounceDir = b ? b.position.clone().sub(b.target.position).normalize() : new THREE.Vector3(0, 1, 0);
    const fog = scene.fog as THREE.Fog | null;
    this.fog = { near: fog?.near ?? 1e6, far: fog?.far ?? 2e6 };
    this.themeVals = {
      fogColor: fog ? [fog.color.r, fog.color.g, fog.color.b] : [0, 0, 0],
      hemiSky: h ? lin(h.color, h.intensity) : [0, 0, 0],
      hemiGround: h ? lin(h.groundColor, h.intensity) : [0, 0, 0],
      sunRadiance: lin(sun.color, sun.intensity),
      sunDir: [sunDir.x, sunDir.y, sunDir.z],
      bounceRadiance: b ? lin(b.color, b.intensity) : [0, 0, 0],
      bounceDir: [bounceDir.x, bounceDir.y, bounceDir.z],
      envTop: lin(theme.sky.top, 0.62),
      envHorizon: lin(theme.sky.horizon, 0.52),
      envGround: lin(theme.groundShade, 0.32),
      rimColor: [graphicsUniforms.uRimColor.value.r, graphicsUniforms.uRimColor.value.g, graphicsUniforms.uRimColor.value.b],
      shadowTint: [graphicsUniforms.uShadowTint.value.r, graphicsUniforms.uShadowTint.value.g, graphicsUniforms.uShadowTint.value.b],
      inkColor: [graphicsUniforms.uInkColor.value.r, graphicsUniforms.uInkColor.value.g, graphicsUniforms.uInkColor.value.b],
    };

    // ---- Sun (shadow visibility only; colour/intensity are applied in the materials)
    this.sunEntity = F.EntityManager.get().create();
    F.LightManager.Builder(F.LightManager$Type.DIRECTIONAL)
      .color([1, 1, 1])
      .intensity(1)
      .direction([-sunDir.x, -sunDir.y, -sunDir.z])
      .castShadows(true)
      .shadowOptions({
        mapSize: 2048,
        shadowCascades: 2,
        shadowFar: 70,
        stable: true,
        constantBias: 0.002,
        normalBias: 1.0,
        polygonOffsetConstant: 0.5,
        polygonOffsetSlope: 2.0,
      })
      .build(this.engine, this.sunEntity);
    this.fScene.addEntity(this.sunEntity);
    const ibl = F.IndirectLight.Builder().irradianceSh(1, [0, 0, 0]).intensity(0).build(this.engine);
    this.fScene.setIndirectLight(ibl);

    // ---- Post chain
    this.postCameraEntity = F.EntityManager.get().create();
    this.postCamera = this.engine.createCamera(this.postCameraEntity);
    this.postCamera.setProjection(F.Camera$Projection.ORTHO, -1, 1, -1, 1, 0, 1);
    const fsPos = new Float32Array([-1, -1, 0.5, 3, -1, 0.5, -1, 3, 0.5]);
    const fsUv = new Float32Array([0, 0, 2, 0, 0, 2]);
    this.fsVb = F.VertexBuffer.Builder()
      .vertexCount(3)
      .bufferCount(2)
      .attribute(F.VertexAttribute.POSITION, 0, F.VertexBuffer$AttributeType.FLOAT3, 0, 12)
      .attribute(F.VertexAttribute.UV0, 1, F.VertexBuffer$AttributeType.FLOAT2, 0, 8)
      .build(this.engine);
    this.fsVb.setBufferAt(this.engine, 0, fsPos);
    this.fsVb.setBufferAt(this.engine, 1, fsUv);
    this.fsIb = F.IndexBuffer.Builder().indexCount(3).bufferType(F.IndexBuffer$IndexType.USHORT).build(this.engine);
    this.fsIb.setBuffer(this.engine, new Uint16Array([0, 1, 2]));
  }

  get recordCount() {
    return this.records.size;
  }

  // -------------------------------------------------------------------------
  // Render targets

  private makeTarget(name: string, w: number, h: number, hdr: boolean, withDepth: boolean) {
    const F = this.F;
    const color = F.Texture.Builder()
      .width(w)
      .height(h)
      .levels(1)
      .sampler(F.Texture$Sampler.SAMPLER_2D)
      .format(hdr ? F.Texture$InternalFormat.RGBA16F : F.Texture$InternalFormat.RGBA8)
      .usage(1 | 16) // COLOR_ATTACHMENT | SAMPLEABLE
      .build(this.engine);
    let builder = F.RenderTarget.Builder().texture(F.RenderTarget$AttachmentPoint.COLOR, color);
    let depth: F = undefined;
    if (withDepth) {
      depth = F.Texture.Builder()
        .width(w)
        .height(h)
        .levels(1)
        .sampler(F.Texture$Sampler.SAMPLER_2D)
        .format(F.Texture$InternalFormat.DEPTH32F)
        .usage(2 | 16) // DEPTH_ATTACHMENT | SAMPLEABLE
        .build(this.engine);
      builder = builder.texture(F.RenderTarget$AttachmentPoint.DEPTH, depth);
    }
    const rt = builder.build(this.engine);
    this.rt[name] = { rt, color, depth, w, h };
  }

  private destroyTargets() {
    for (const k of Object.keys(this.rt)) {
      const t = this.rt[k]!;
      this.engine.destroyRenderTarget(t.rt);
      this.engine.destroyTexture(t.color);
      if (t.depth) this.engine.destroyTexture(t.depth);
    }
    this.rt = {};
  }

  private makePass(material: MaterialName): PostPass {
    const F = this.F;
    const view = this.engine.createView();
    const scene = this.engine.createScene();
    const entity = F.EntityManager.get().create();
    const mi = this.materials.get(material)!.createInstance();
    F.RenderableManager.Builder(1)
      .boundingBox({ center: [0, 0, 0], halfExtent: [10, 10, 10] })
      .material(0, mi)
      .geometry(0, F.RenderableManager$PrimitiveType.TRIANGLES, this.fsVb, this.fsIb)
      .culling(false)
      .castShadows(false)
      .receiveShadows(false)
      .build(this.engine, entity);
    scene.addEntity(entity);
    view.setScene(scene);
    view.setCamera(this.postCamera);
    view.setPostProcessingEnabled(false);
    view.setShadowingEnabled(false);
    return { view, scene, entity, mi };
  }

  resize(w: number, h: number, dpr: number) {
    const F = this.F;
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    const canvas = this.engine.context?.canvas as HTMLCanvasElement | undefined;
    if (canvas) {
      canvas.width = pw;
      canvas.height = ph;
    }
    this.width = pw;
    this.height = ph;
    this.dpr = dpr;

    this.destroyTargets();
    const half = (n: number, d: number) => Math.max(1, Math.round(n / d));
    this.makeTarget("scene", pw, ph, true, true);
    this.makeTarget("bright", half(pw, 2), half(ph, 2), true, false);
    this.makeTarget("q1", half(pw, 4), half(ph, 4), true, false);
    this.makeTarget("q2", half(pw, 4), half(ph, 4), true, false);
    this.makeTarget("e1", half(pw, 8), half(ph, 8), true, false);
    this.makeTarget("e2", half(pw, 8), half(ph, 8), true, false);
    this.makeTarget("ldr", pw, ph, false, false);

    if (!this.post) {
      this.post = {
        bright: this.makePass("sv_post_bloom"),
        blurH1: this.makePass("sv_post_bloom"),
        blurV1: this.makePass("sv_post_bloom"),
        blurH2: this.makePass("sv_post_bloom"),
        blurV2: this.makePass("sv_post_bloom"),
        final: this.makePass("sv_post_final"),
        fxaa: this.makePass("sv_post_fxaa"),
      };
    }
    const lin = new F.TextureSampler(F.MinFilter.LINEAR, F.MagFilter.LINEAR, F.WrapMode.CLAMP_TO_EDGE);
    const p = this.post;
    const r = this.rt;
    const bind = (pass: PostPass, target: string | null, src: Array<[string, F, F]>) => {
      const t = target ? r[target]! : null;
      pass.view.setRenderTarget(t ? t.rt : null);
      pass.view.setViewport([0, 0, t ? t.w : pw, t ? t.h : ph]);
      for (const [name, tex, sampler] of src) pass.mi.setTextureParameter(name, tex, sampler);
    };

    this.view.setRenderTarget(r.scene!.rt);
    this.view.setViewport([0, 0, pw, ph]);

    bind(p.bright, "bright", [["source", r.scene!.color, lin]]);
    bind(p.blurH1, "q1", [["source", r.bright!.color, lin]]);
    bind(p.blurV1, "q2", [["source", r.q1!.color, lin]]);
    bind(p.blurH2, "e1", [["source", r.q2!.color, lin]]);
    bind(p.blurV2, "e2", [["source", r.e1!.color, lin]]);
    const setBlur = (pass: PostPass, dir: [number, number]) => {
      setInt(pass.mi, "mode", 1);
      pass.mi.setFloat2Parameter("direction", dir);
    };
    setInt(p.bright.mi, "mode", 0);
    setBlur(p.blurH1, [1 / r.bright!.w, 0]);
    setBlur(p.blurV1, [0, 1 / r.q1!.h]);
    setBlur(p.blurH2, [1 / r.q2!.w, 0]);
    setBlur(p.blurV2, [0, 1 / r.e1!.h]);

    bind(p.final, "ldr", [
      ["sceneColor", r.scene!.color, lin],
      ["sceneDepth", r.scene!.depth, this.nearestSampler],
      ["bloomA", r.q2!.color, lin],
      ["bloomB", r.e2!.color, lin],
    ]);
    p.final.mi.setFloat2Parameter("resolution", [pw, ph]);
    p.final.mi.setFloatParameter("dpr", dpr);
    bind(p.fxaa, null, [["source", r.ldr!.color, lin]]);
    p.fxaa.mi.setFloat2Parameter("texelSize", [1 / pw, 1 / ph]);
  }

  // -------------------------------------------------------------------------
  // Textures

  private texture(tex: THREE.Texture | null | undefined): F {
    if (!tex) return this.white;
    const cached = this.textures.get(tex);
    if (cached && cached.version === tex.version) return cached.tex;
    const F = this.F;
    const img = tex.image as (CanvasImageSource & { width: number; height: number }) | { data: ArrayLike<number>; width: number; height: number } | undefined;
    if (!img || !img.width || !img.height) return cached?.tex ?? this.white;
    const w = img.width, h = img.height;
    // Source canvas (DataTextures are copied into one so mip levels can be drawn from it).
    const src = document.createElement("canvas");
    src.width = w;
    src.height = h;
    const sctx = src.getContext("2d", { willReadFrequently: true })!;
    if ("data" in img && img.data) {
      const data = new Uint8ClampedArray(img.data as ArrayLike<number>);
      if (data.length !== w * h * 4) return cached?.tex ?? this.white;
      sctx.putImageData(new ImageData(data, w, h), 0, 0);
    } else {
      sctx.drawImage(img as CanvasImageSource, 0, 0);
    }
    const srgb = tex.colorSpace === THREE.SRGBColorSpace;
    const levels = Math.floor(Math.log2(Math.max(w, h))) + 1;
    const ftex = F.Texture.Builder()
      .width(w)
      .height(h)
      .levels(levels)
      .sampler(F.Texture$Sampler.SAMPLER_2D)
      .format(srgb ? F.Texture$InternalFormat.SRGB8_A8 : F.Texture$InternalFormat.RGBA8)
      .usage(8 | 16) // UPLOADABLE | SAMPLEABLE
      .build(this.engine);
    // Mipmaps are built on the CPU: generateMipmaps() needs usage flags the web bindings don't expose.
    const lvl = document.createElement("canvas");
    const lctx = lvl.getContext("2d", { willReadFrequently: true })!;
    for (let l = 0; l < levels; l++) {
      const lw = Math.max(1, w >> l), lh = Math.max(1, h >> l);
      let data: Uint8ClampedArray;
      if (l === 0) {
        data = sctx.getImageData(0, 0, w, h).data;
      } else {
        lvl.width = lw;
        lvl.height = lh;
        lctx.clearRect(0, 0, lw, lh);
        lctx.imageSmoothingQuality = "high";
        lctx.drawImage(src, 0, 0, lw, lh);
        data = lctx.getImageData(0, 0, lw, lh).data;
      }
      ftex.setImage(this.engine, l, F.PixelBuffer(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), F.PixelDataFormat.RGBA, F.PixelDataType.UBYTE));
    }
    if (cached) this.engine.destroyTexture(cached.tex);
    this.textures.set(tex, { tex: ftex, version: tex.version });
    this.textureSources.set(ftex, { canvas: src, srgb });
    return ftex;
  }

  // -------------------------------------------------------------------------
  // Materials

  private warn(key: string, msg: string) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    // eslint-disable-next-line no-console
    console.warn("[filament]", msg);
  }

  private blendOf(m: THREE.Material): BlendName {
    if (m.blending === THREE.AdditiveBlending) return "add";
    if (m.transparent) return "transparent";
    return "opaque";
  }

  private applyRaster(mi: F, m: THREE.Material) {
    const F = this.F;
    mi.setCullingMode(
      m.side === THREE.DoubleSide ? F.CullingMode.NONE : m.side === THREE.BackSide ? F.CullingMode.FRONT : F.CullingMode.BACK,
    );
    mi.setDepthWrite(m.depthWrite);
    mi.setDepthCulling(m.depthTest);
    if (m.polygonOffset) mi.setPolygonOffset(m.polygonOffsetFactor, m.polygonOffsetUnits);
  }

  private setThemeParams(mi: F, names: Array<keyof Bridge["themeVals"]>) {
    for (const n of names) mi.setFloat3Parameter(n, this.themeVals[n]);
  }

  /** Picks (and caches) the Filament material instance for a three.js material on an object. */
  private materialFor(obj: THREE.Object3D, m: THREE.Material): MatRec | null {
    const hit = this.matRecs.get(m);
    if (hit) return hit;
    const rec = this.createMatRec(obj, m);
    if (rec) this.matRecs.set(m, rec);
    return rec;
  }

  private createMatRec(obj: THREE.Object3D, m: THREE.Material): MatRec | null {
    const F = this.F;
    const key = (m as THREE.Material & { customProgramCacheKey?: () => string }).customProgramCacheKey?.() ?? "";
    const isPoints = (obj as THREE.Points).isPoints === true;
    const isSprite = (obj as THREE.Sprite).isSprite === true;
    const sm = m as THREE.ShaderMaterial;
    const u = (sm.isShaderMaterial ? sm.uniforms : {}) as Record<string, THREE.IUniform>;
    const geo = (obj as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    const tv = this.themeVals;

    // ---- Custom ShaderMaterials from world.ts ------------------------------
    if (sm.isShaderMaterial && !(sm as THREE.RawShaderMaterial).isRawShaderMaterial) {
      if (u.uStarAmt) {
        const mi = this.instance("sv_sky");
        const col = (k: string) => {
          const c = u[k]!.value as THREE.Color;
          return [c.r, c.g, c.b];
        };
        mi.setFloat3Parameter("top", col("top"));
        mi.setFloat3Parameter("horizon", col("horizon"));
        mi.setFloat3Parameter("bottom", col("bottom"));
        const d = u.uSunDir!.value as THREE.Vector3;
        mi.setFloat3Parameter("sunDir", [d.x, d.y, d.z]);
        mi.setFloat3Parameter("sunColor", col("uSunColor"));
        mi.setFloatParameter("starAmt", u.uStarAmt.value as number);
        return { name: "sv_sky", mi, update: () => {}, textureVersion: 0 };
      }
      if (u.uFrozen) {
        const mi = this.instance("sv_pond");
        const col = (k: string) => {
          const c = u[k]!.value as THREE.Color;
          return [c.r, c.g, c.b];
        };
        mi.setFloatParameter("frozen", u.uFrozen.value as number);
        mi.setFloatParameter("radius", 5.5);
        mi.setFloat3Parameter("shallow", col("uShallow"));
        mi.setFloat3Parameter("deep", col("uDeep"));
        mi.setFloat3Parameter("skyColor", col("uSkyColor"));
        mi.setFloat3Parameter("fogColor", col("uFogColor"));
        const d = u.uSunDir!.value as THREE.Vector3;
        mi.setFloat3Parameter("sunDir", [d.x, d.y, d.z]);
        return { name: "sv_pond", mi, update: () => {}, textureVersion: 0 };
      }
      let kind = -1;
      let blend: BlendName = "transparent";
      if (isPoints && u.uFall) {
        kind = 3;
        blend = (u.uGlowy?.value as number) > 0.5 ? "add" : "transparent";
      } else if (isPoints && u.uFogColor) {
        kind = 2;
        blend = "transparent";
      } else if (isPoints && u.uSize) {
        kind = 1;
        blend = "add";
      } else if (geo?.getAttribute("aOffset")) {
        kind = 4;
        blend = "add";
      }
      if (kind < 0) {
        this.warn(`shader-${m.uuid}`, `skipping unsupported ShaderMaterial (${Object.keys(u).join(",")})`);
        return null;
      }
      const name = (blend === "add" ? "sv_billboard_add" : "sv_billboard_transparent") as MaterialName;
      const mi = this.instance(name);
      setInt(mi, "kind", kind);
      mi.setTextureParameter("map", this.texture(u.uMap?.value as THREE.Texture), this.linearSampler);
      const col = u.uColor?.value as THREE.Color | undefined;
      mi.setFloat4Parameter("tint", [col?.r ?? 1, col?.g ?? 1, col?.b ?? 1, (u.uOpacity?.value as number) ?? 1]);
      mi.setFloatParameter("size", (u.uSize?.value as number) ?? 1);
      const box = u.uBoxSize?.value as THREE.Vector2 | undefined;
      mi.setFloat2Parameter("boxSize", [box?.x ?? 1, box?.y ?? 1]);
      mi.setFloatParameter("fall", (u.uFall?.value as number) ?? 0);
      mi.setFloatParameter("glowy", (u.uGlowy?.value as number) ?? 0);
      mi.setFloatParameter("useFog", 0);
      mi.setFloat3Parameter("fogColor", tv.fogColor);
      mi.setFloat3Parameter("focus", [0, 0, 0]);
      const last = [NaN, NaN, NaN];
      return {
        name,
        mi,
        textureVersion: 0,
        update: () => {
          const f = u.uFocus?.value as THREE.Vector3 | undefined;
          if (f && (f.x !== last[0] || f.y !== last[1] || f.z !== last[2])) {
            last[0] = f.x; last[1] = f.y; last[2] = f.z;
            mi.setFloat3Parameter("focus", [f.x, f.y, f.z]);
          }
        },
      };
    }

    // ---- Points / Sprites ----------------------------------------------------
    if (isPoints || isSprite) {
      const pm = m as THREE.PointsMaterial & THREE.SpriteMaterial;
      const blend = this.blendOf(m) === "add" ? "add" : "transparent";
      const name = (blend === "add" ? "sv_billboard_add" : "sv_billboard_transparent") as MaterialName;
      const mi = this.instance(name);
      setInt(mi, "kind", isSprite ? 0 : 5);
      mi.setTextureParameter("map", this.texture(pm.map), this.linearSampler);
      mi.setFloatParameter("useFog", pm.fog && this.scene.fog ? 1 : 0);
      mi.setFloat3Parameter("fogColor", tv.fogColor);
      mi.setFloat3Parameter("focus", [0, 0, 0]);
      mi.setFloat2Parameter("boxSize", [1, 1]);
      mi.setFloatParameter("fall", 0);
      mi.setFloatParameter("glowy", 0);
      const last = { r: NaN, g: NaN, b: NaN, a: NaN, s: NaN };
      return {
        name,
        mi,
        textureVersion: 0,
        update: (o) => {
          const c = pm.color;
          const a = pm.opacity;
          if (c.r !== last.r || c.g !== last.g || c.b !== last.b || a !== last.a) {
            last.r = c.r; last.g = c.g; last.b = c.b; last.a = a;
            mi.setFloat4Parameter("tint", [c.r, c.g, c.b, a]);
          }
          const s = isSprite ? o.scale.x : (pm as THREE.PointsMaterial).size;
          if (s !== last.s) {
            last.s = s;
            mi.setFloatParameter("size", s);
          }
        },
      };
    }

    // ---- Unlit meshes (MeshBasicMaterial) --------------------------------------
    if ((m as THREE.MeshBasicMaterial).isMeshBasicMaterial) {
      const bm = m as THREE.MeshBasicMaterial;
      const blend = this.blendOf(m);
      const name = `sv_unlit_${blend}` as MaterialName;
      const mi = this.instance(name);
      this.applyRaster(mi, m);
      setInt(mi, "outlineMode", key === "sketch-cartoon-outline-v1" ? 1 : key === "sketch-cartoon-body-outline-v2" ? 2 : 0);
      mi.setTextureParameter("map", this.texture(bm.map), this.linearSampler);
      mi.setFloatParameter("useMap", bm.map ? 1 : 0);
      mi.setFloatParameter("useFog", bm.fog && this.scene.fog ? 1 : 0);
      mi.setFloat3Parameter("fogColor", tv.fogColor);
      const last = { r: NaN, g: NaN, b: NaN, a: NaN };
      return {
        name,
        mi,
        textureVersion: bm.map?.version ?? 0,
        update: () => {
          const c = bm.color;
          if (c.r !== last.r || c.g !== last.g || c.b !== last.b || bm.opacity !== last.a) {
            last.r = c.r; last.g = c.g; last.b = c.b; last.a = bm.opacity;
            mi.setFloat4Parameter("tint", [c.r, c.g, c.b, blend === "opaque" ? 1 : bm.opacity]);
          }
        },
      };
    }

    // ---- Lit meshes -> sv_clay ------------------------------------------------
    const lit = m as THREE.MeshStandardMaterial & THREE.MeshToonMaterial & THREE.MeshLambertMaterial;
    if (!(lit.isMeshStandardMaterial || lit.isMeshToonMaterial || lit.isMeshLambertMaterial || (m as THREE.MeshPhongMaterial).isMeshPhongMaterial)) {
      this.warn(`mat-${m.type}`, `skipping unsupported material type ${m.type}`);
      return null;
    }
    const clay = m.userData?.clay as { sway: boolean; swayAmp: number; aoMode: "local" | "world" | "none" } | undefined;
    let kind = 5;
    if (clay) kind = 0;
    else if (key.startsWith("sv-ground")) kind = 1;
    else if (key.startsWith("sv-character")) kind = 2;
    else if (key.startsWith("sketch-cartoon-body-plush")) kind = 3;
    else if (lit.isMeshToonMaterial) kind = 4;
    else if (lit.isMeshLambertMaterial || (m as THREE.MeshPhongMaterial).isMeshPhongMaterial) kind = 6;
    if (m.transparent) this.warn(`lit-transparent-${m.uuid}`, `transparent lit material rendered opaque (${m.type})`);

    const mi = this.instance("sv_clay");
    this.applyRaster(mi, m);
    setInt(mi, "kind", kind);
    setInt(mi, "aoMode", clay ? (clay.aoMode === "local" ? 0 : clay.aoMode === "world" ? 1 : 2) : 2);
    mi.setFloatParameter("swayAmp", clay?.sway ? clay.swayAmp : 0);
    mi.setFloatParameter("roughnessValue", lit.isMeshStandardMaterial ? lit.roughness : 1);
    mi.setFloatParameter("metalnessValue", lit.isMeshStandardMaterial ? lit.metalness : 0);
    mi.setFloatParameter("envMapIntensity", lit.isMeshStandardMaterial ? lit.envMapIntensity : 0);
    mi.setFloatParameter("useFog", lit.fog && this.scene.fog ? 1 : 0);
    mi.setFloatParameter("isSnow", this.theme.snowCaps ? 1 : 0);
    const map = lit.map ?? null;
    mi.setTextureParameter("map", this.texture(map), this.linearSampler);
    mi.setFloatParameter("useMap", map ? 1 : 0);
    mi.setFloat2Parameter("mapRepeat", [map?.repeat.x ?? 1, map?.repeat.y ?? 1]);
    this.setThemeParams(mi, [
      "rimColor",
      "shadowTint",
      "inkColor",
      "fogColor",
      "hemiSky",
      "hemiGround",
      "sunRadiance",
      "sunDir",
      "bounceRadiance",
      "bounceDir",
      "envTop",
      "envHorizon",
      "envGround",
    ]);
    const last = new Float32Array(7).fill(NaN);
    return {
      name: "sv_clay",
      mi,
      textureVersion: map?.version ?? 0,
      update: () => {
        const c = lit.color;
        const e = lit.emissive;
        const ei = lit.emissiveIntensity ?? 1;
        if (c.r !== last[0] || c.g !== last[1] || c.b !== last[2]) {
          last[0] = c.r; last[1] = c.g; last[2] = c.b;
          mi.setFloat4Parameter("baseColor", [c.r, c.g, c.b, 1]);
        }
        const er = e ? e.r * ei : 0, eg = e ? e.g * ei : 0, eb = e ? e.b * ei : 0;
        if (er !== last[3] || eg !== last[4] || eb !== last[5]) {
          last[3] = er; last[4] = eg; last[5] = eb;
          mi.setFloat3Parameter("emissive", [er, eg, eb]);
        }
      },
    };
  }

  /** Creates a material instance that remembers its parameters, so scenes can be exported for the native apps. */
  private instance(name: MaterialName): F {
    const mi = this.materials.get(name)!.createInstance();
    const t: Tracked = { params: {}, raster: {} };
    this.tracked.set(mi, t);
    const wrap = (method: string, record: (...a: F[]) => void) => {
      const orig = mi[method] as (...a: F[]) => unknown;
      mi[method] = (...a: F[]) => {
        record(...a);
        return orig.apply(mi, a);
      };
    };
    wrap("setFloatParameter", (n: string, v: number) => (t.params[n] = { type: "float", value: v }));
    wrap("setFloat2Parameter", (n: string, v: number[]) => (t.params[n] = { type: "float2", value: Array.from(v) }));
    wrap("setFloat3Parameter", (n: string, v: number[]) => (t.params[n] = { type: "float3", value: Array.from(v) }));
    wrap("setFloat4Parameter", (n: string, v: number[]) => (t.params[n] = { type: "float4", value: Array.from(v) }));
    wrap("setTextureParameter", (n: string, tex: F) => {
      const src = this.textureSources.get(tex);
      t.params[n] = { type: "texture", image: src?.canvas ?? null, srgb: src?.srgb ?? false };
    });
    const CM = this.F.CullingMode;
    wrap("setCullingMode", (m: F) => (t.raster.culling = m === CM.NONE ? "none" : m === CM.FRONT ? "front" : "back"));
    wrap("setDepthWrite", (v: boolean) => (t.raster.depthWrite = v));
    wrap("setDepthCulling", (v: boolean) => (t.raster.depthCulling = v));
    wrap("setPolygonOffset", (a: number, b: number) => (t.raster.polygonOffset = [a, b]));
    return mi;
  }

  /** Theme-wide lighting values the materials were given (for the native apps' manifest). */
  get exportThemeValues() {
    return { ...this.themeVals, fogNear: this.fog.near, fogFar: this.fog.far };
  }

  /**
   * Resolves a three.js subtree into Filament-ready nodes: each renderable gets
   * the sv_* material and parameters this bridge would use, plus the exact
   * vertex data it would upload. `skip` prunes subtrees (e.g. the player).
   */
  collectExport(root: THREE.Object3D, skip: (o: THREE.Object3D) => boolean = () => false): ExportNode[] {
    root.updateMatrixWorld(true);
    const nodes: ExportNode[] = [];
    const visit = (o: THREE.Object3D, isRoot: boolean): number | null => {
      if (!o.visible || skip(o)) return null;
      const idx = nodes.length;
      const node: ExportNode = {
        name: o.name || o.type,
        matrix: isRoot ? new THREE.Matrix4().toArray() : o.matrix.toArray(),
        children: [],
      };
      nodes.push(node);
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite) {
        const m = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.Material | undefined;
        const matRec = m && m.visible ? this.materialFor(o, m) : null;
        if (m && matRec) {
          matRec.update(o);
          const im = o as THREE.InstancedMesh;
          let geo: GeoData;
          let instances: ExportPrimitive["instances"];
          if (im.isInstancedMesh && matRec.name === "sv_clay") {
            // Base mesh only (as meshGeoData sees one identity instance); instances ride along.
            const base = { geometry: im.geometry, matrixWorld: im.matrixWorld } as unknown as THREE.Mesh;
            geo = meshGeoData(base, (m as THREE.MeshStandardMaterial).flatShading === true, m.vertexColors === true);
            instances = {
              matrices: new Float32Array(im.instanceMatrix.array.slice(0, im.count * 16)),
              colors: im.instanceColor ? new Float32Array(im.instanceColor.array.slice(0, im.count * 3)) : null,
            };
          } else {
            geo = this.buildGeoData(o, m, matRec);
          }
          const t = this.tracked.get(matRec.mi);
          if (geo.indices.length > 0 && t) {
            node.primitive = {
              material: matRec.name,
              params: { ...t.params },
              raster: { ...t.raster },
              geo,
              lit: matRec.name === "sv_clay",
              castShadows: o.castShadow,
              receiveShadows: o.receiveShadow,
              culling: !(matRec.name.startsWith("sv_billboard") || matRec.name === "sv_sky") && o.frustumCulled,
              priority: matRec.name === "sv_sky" ? 0 : 4,
              box: this.boxOf(o, instances ? this.buildGeoData(o, m, matRec) : geo, matRec),
              instances,
            };
          }
        }
      }
      for (const c of o.children) {
        const ci = visit(c, false);
        if (ci !== null) node.children.push(ci);
      }
      return idx;
    };
    visit(root, true);
    return nodes;
  }

  // -------------------------------------------------------------------------
  // Geometry

  private geoSignature(obj: THREE.Object3D, m: THREE.Material): string {
    const g = (obj as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (!g) return "sprite";
    let s = `${g.uuid}|${g.index?.version ?? -1}|${g.drawRange.count}|${(m as THREE.MeshStandardMaterial).flatShading ? 1 : 0}`;
    for (const name in g.attributes) s += `|${name}:${(g.attributes[name] as THREE.BufferAttribute).version}`;
    const im = obj as THREE.InstancedMesh;
    if (im.isInstancedMesh) s += `|i${im.count}:${im.instanceMatrix.version}:${im.instanceColor?.version ?? -1}`;
    return s;
  }

  private buildGeoData(obj: THREE.Object3D, m: THREE.Material, rec: MatRec): GeoData {
    if ((obj as THREE.Sprite).isSprite) {
      return quadGeoData(new Float32Array([0, 0, 0]), 1, null, null, null);
    }
    const g = (obj as THREE.Mesh).geometry as THREE.BufferGeometry;
    if ((obj as THREE.Points).isPoints) {
      const pos = g.getAttribute("position");
      const total = pos.count;
      const count = Math.max(0, Math.min(total, g.drawRange.count === Infinity ? total : g.drawRange.count));
      const centers = readAttr(pos, 3);
      const col = g.getAttribute("color") && ((m as THREE.PointsMaterial).vertexColors || (m as THREE.ShaderMaterial).isShaderMaterial) ? readAttr(g.getAttribute("color"), 3) : null;
      const phase = g.getAttribute("aPhase") ? readAttr(g.getAttribute("aPhase"), 1) : null;
      const speed = g.getAttribute("aSpeed") ? readAttr(g.getAttribute("aSpeed"), 1) : null;
      return quadGeoData(centers, count, col, phase, speed);
    }
    if (rec.name.startsWith("sv_billboard")) return glowBillboardGeoData(g);
    const flat = (m as THREE.MeshStandardMaterial).flatShading === true;
    const vertexColors = m.vertexColors === true;
    return meshGeoData(obj as THREE.Mesh, flat, vertexColors);
  }

  private uploadGeo(d: GeoData, lit: boolean, existing?: GeoBuffers): GeoBuffers {
    const F = this.F;
    const vertexCount = d.positions.length / 3;
    const indexType32 = d.indices instanceof Uint32Array;
    let quats: Int16Array;
    if (lit && d.normals) {
      // The JS wrappers of these builder methods do not return `this`, so no chaining.
      const sob = new F.SurfaceOrientation$Builder();
      sob.vertexCount(vertexCount);
      sob.normals(d.normals, 0);
      const so = sob.build();
      quats = so.getQuats(vertexCount);
      so.delete();
    } else {
      quats = new Int16Array(vertexCount * 4);
      for (let i = 0; i < vertexCount; i++) quats[i * 4 + 3] = 32767;
    }
    let geo = existing;
    if (!geo || geo.vertexCount !== vertexCount || geo.indexCount !== d.indices.length || geo.indexType32 !== indexType32) {
      if (geo) {
        this.engine.destroyVertexBuffer(geo.vb);
        this.engine.destroyIndexBuffer(geo.ib);
      }
      const AT = F.VertexBuffer$AttributeType;
      const VA = F.VertexAttribute;
      const vb = F.VertexBuffer.Builder()
        .vertexCount(vertexCount)
        .bufferCount(7)
        .attribute(VA.POSITION, LAYOUT.position, AT.FLOAT3, 0, 12)
        .attribute(VA.TANGENTS, LAYOUT.tangents, AT.SHORT4, 0, 8)
        .normalized(VA.TANGENTS)
        .attribute(VA.COLOR, LAYOUT.color, AT.FLOAT4, 0, 16)
        .attribute(VA.UV0, LAYOUT.uv0, AT.FLOAT2, 0, 8)
        .attribute(VA.CUSTOM0, LAYOUT.custom0, AT.FLOAT4, 0, 16)
        .attribute(VA.CUSTOM1, LAYOUT.custom1, AT.FLOAT4, 0, 16)
        .attribute(VA.CUSTOM2, LAYOUT.custom2, AT.FLOAT4, 0, 16)
        .build(this.engine);
      const ib = F.IndexBuffer.Builder()
        .indexCount(d.indices.length)
        .bufferType(indexType32 ? F.IndexBuffer$IndexType.UINT : F.IndexBuffer$IndexType.USHORT)
        .build(this.engine);
      geo = { vb, ib, vertexCount, indexCount: d.indices.length, indexType32 };
    }
    geo.vb.setBufferAt(this.engine, LAYOUT.position, d.positions);
    geo.vb.setBufferAt(this.engine, LAYOUT.tangents, quats);
    geo.vb.setBufferAt(this.engine, LAYOUT.color, d.colors);
    geo.vb.setBufferAt(this.engine, LAYOUT.uv0, d.uvs);
    geo.vb.setBufferAt(this.engine, LAYOUT.custom0, d.c0);
    geo.vb.setBufferAt(this.engine, LAYOUT.custom1, d.c1);
    geo.vb.setBufferAt(this.engine, LAYOUT.custom2, d.c2);
    geo.ib.setBuffer(this.engine, d.indices);
    return geo;
  }

  // -------------------------------------------------------------------------
  // Scene sync

  private boxOf(obj: THREE.Object3D, d: GeoData, rec: MatRec) {
    const billboard = rec.name.startsWith("sv_billboard") || rec.name === "sv_sky";
    if (billboard || d.min[0] === Infinity) return { center: [0, 0, 0], halfExtent: [1e4, 1e4, 1e4] };
    const pad = rec.name === "sv_clay" ? 0.25 : 0.15; // sway / outline growth
    return {
      center: [(d.min[0] + d.max[0]) / 2, (d.min[1] + d.max[1]) / 2, (d.min[2] + d.max[2]) / 2],
      halfExtent: [(d.max[0] - d.min[0]) / 2 + pad, (d.max[1] - d.min[1]) / 2 + pad, (d.max[2] - d.min[2]) / 2 + pad],
    };
    void obj;
  }

  private ensureRecord(obj: THREE.Object3D, m: THREE.Material): ObjRec | null {
    const F = this.F;
    let rec = this.records.get(obj);
    if (rec && rec.material !== m) {
      this.destroyRecord(rec);
      rec = undefined;
    }
    const matRec = this.materialFor(obj, m);
    if (!matRec) return null;
    const sig = this.geoSignature(obj, m);
    if (rec) {
      if (rec.geoSig !== sig) {
        const d = this.buildGeoData(obj, m, matRec);
        const old = rec.geo;
        const geo = this.uploadGeo(d, matRec.name === "sv_clay", old);
        const rm = this.engine.getRenderableManager();
        rm.setGeometryAt(rec.inst, 0, F.RenderableManager$PrimitiveType.TRIANGLES, geo.vb, geo.ib, 0, geo.indexCount);
        rm.setAxisAlignedBoundingBox(rec.inst, this.boxOf(obj, d, matRec));
        rec.geo = geo;
        rec.geoSig = sig;
      }
      return rec;
    }
    const d = this.buildGeoData(obj, m, matRec);
    if (d.indices.length === 0) return null;
    const geo = this.uploadGeo(d, matRec.name === "sv_clay");
    const entity = F.EntityManager.get().create();
    const isBillboard = matRec.name.startsWith("sv_billboard") || matRec.name === "sv_sky";
    F.RenderableManager.Builder(1)
      .boundingBox(this.boxOf(obj, d, matRec))
      .material(0, matRec.mi)
      .geometry(0, F.RenderableManager$PrimitiveType.TRIANGLES, geo.vb, geo.ib)
      .culling(!isBillboard && obj.frustumCulled)
      .castShadows(obj.castShadow)
      .receiveShadows(obj.receiveShadow)
      .priority(matRec.name === "sv_sky" ? 0 : 4)
      .build(this.engine, entity);
    const tm = this.engine.getTransformManager();
    const inst = tm.getInstance(entity);
    tm.setTransform(inst, Array.from(obj.matrixWorld.elements));
    inst.delete();
    rec = {
      obj,
      entity,
      inst: this.engine.getRenderableManager().getInstance(entity),
      geo,
      geoSig: sig,
      matRec,
      material: m,
      inScene: false,
      lastMatrix: new Float32Array(obj.matrixWorld.elements),
      cast: obj.castShadow,
      receive: obj.receiveShadow,
      seen: this.frame,
    };
    this.records.set(obj, rec);
    return rec;
  }

  private destroyRecord(rec: ObjRec) {
    if (rec.inScene) this.fScene.remove(rec.entity);
    this.engine.getRenderableManager().destroy(rec.entity);
    rec.inst.delete?.();
    this.engine.destroyEntity(rec.entity);
    this.engine.destroyVertexBuffer(rec.geo.vb);
    this.engine.destroyIndexBuffer(rec.geo.ib);
    this.records.delete(rec.obj);
  }

  private visitVisible(obj: THREE.Object3D, fn: (o: THREE.Object3D) => void) {
    if (!obj.visible) return;
    fn(obj);
    const children = obj.children;
    for (let i = 0; i < children.length; i++) this.visitVisible(children[i]!, fn);
  }

  private sync() {
    const frame = ++this.frame;
    const rm = this.engine.getRenderableManager();
    const tm = this.engine.getTransformManager();
    let drawn = 0;
    this.visitVisible(this.scene, (o) => {
      const mesh = o as THREE.Mesh;
      const isRenderable = mesh.isMesh || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite;
      if (!isRenderable) return;
      const m = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.Material | undefined;
      if (!m || !m.visible) return;
      this.stage = `sync ${o.type} "${o.name}" ${m.type} ${(m as THREE.Material & { customProgramCacheKey?: () => string }).customProgramCacheKey?.() ?? ""}`;
      const rec = this.ensureRecord(o, m);
      if (!rec) return;
      rec.seen = frame;
      rec.matRec.update(o);
      const mapTex = (m as THREE.MeshBasicMaterial).map;
      if (mapTex && mapTex.version !== rec.matRec.textureVersion) {
        rec.matRec.textureVersion = mapTex.version;
        rec.matRec.mi.setTextureParameter("map", this.texture(mapTex), this.linearSampler);
      }
      const e = o.matrixWorld.elements;
      const lm = rec.lastMatrix;
      let changed = false;
      for (let i = 0; i < 16; i++) {
        if (lm[i] !== e[i]) {
          changed = true;
          break;
        }
      }
      if (changed) {
        lm.set(e);
        const ti = tm.getInstance(rec.entity);
        tm.setTransform(ti, Array.from(e));
        ti.delete();
      }
      if (rec.cast !== o.castShadow) {
        rec.cast = o.castShadow;
        rm.setCastShadows(rec.inst, o.castShadow);
      }
      if (rec.receive !== o.receiveShadow) {
        rec.receive = o.receiveShadow;
        rm.setReceiveShadows(rec.inst, o.receiveShadow);
      }
      if (!rec.inScene) {
        this.fScene.addEntity(rec.entity);
        rec.inScene = true;
      }
      drawn++;
    });
    for (const rec of this.records.values()) {
      if (rec.seen === frame) continue;
      if (rec.inScene) {
        this.fScene.remove(rec.entity);
        rec.inScene = false;
      }
      // Free objects that left the scene graph entirely (deleted creatures, finished sparkles).
      let root: THREE.Object3D = rec.obj;
      while (root.parent) root = root.parent;
      if (root !== this.scene) this.destroyRecord(rec);
    }
    this.drawnCount = drawn;
  }

  // -------------------------------------------------------------------------
  // Frame

  /** Returns whether a frame was actually submitted (Filament may skip one when the GPU is behind). */
  render(style: GraphicsStyle, tier: GraphicsTier): boolean {
    if (!this.post) return false;
    const p = PRESETS[style];
    const postActive = p.usePost && tier !== "low";

    this.scene.updateMatrixWorld();
    if (!this.camera.parent) this.camera.updateMatrixWorld();
    this.sync();

    this.stage = "camera";
    // Camera: exact three.js projection so framing and depth match.
    const cam = this.camera;
    this.fCamera.setCustomProjection(Array.from(cam.projectionMatrix.elements), cam.near, cam.far);
    this.fCamera.setModelMatrix(Array.from(cam.matrixWorld.elements));

    // Shadows follow the quality tier.
    const lm = this.engine.getLightManager();
    const li = lm.getInstance(this.sunEntity);
    lm.setShadowCaster(li, this.sun.castShadow);
    li.delete();

    this.stage = "globals";
    // Shared uniforms -> material globals
    const g = graphicsUniforms;
    this.view.setMaterialGlobal(0, [g.uTime.value, g.uStyleAmount.value, g.uWindStrength.value, g.uGrainStrength.value]);
    this.view.setMaterialGlobal(1, [g.uRimStrength.value, g.uAoStrength.value, g.uWrapStrength.value, g.uGouacheStrength.value]);
    this.view.setMaterialGlobal(2, [g.uHatchStrength.value, this.fog.near, this.fog.far, tier === "low" ? p.envIntensity * 0.6 : p.envIntensity]);
    this.view.setMaterialGlobal(3, [0, 0, 0, 1]);

    // Post settings (same derivation as graphics.ts syncSettings)
    const post = this.post;
    const fm = post.final.mi;
    const bloomOn = postActive && p.bloomStrength > 0.001;
    fm.setFloatParameter("bloomStrength", bloomOn ? (tier === "medium" ? p.bloomStrength * 0.78 : p.bloomStrength) : 0);
    fm.setFloatParameter("exposure", p.exposure);
    fm.setFloatParameter("cameraNear", cam.near);
    fm.setFloatParameter("cameraFar", cam.far);
    setInt(fm, "depthMode", this.depthMode);
    setInt(fm, "debug", this.debugMode);
    fm.setFloatParameter("inkStrength", postActive ? p.inkStrength : 0);
    fm.setFloatParameter("inkThickness", p.inkThickness);
    fm.setFloatParameter("inkDetailStrength", postActive ? (tier === "high" ? p.inkDetailStrength : p.inkDetailStrength * 0.6) : 0);
    fm.setFloat3Parameter("inkColor", this.themeVals.inkColor);
    fm.setFloatParameter("tiltStrength", postActive ? (tier === "high" ? p.tiltShiftStrength : p.tiltShiftStrength * 0.45) : 0);
    fm.setFloatParameter("focusY", p.tiltShiftFocusY);
    fm.setFloatParameter("focusBand", p.tiltShiftBand);
    fm.setFloatParameter("vignette", postActive ? p.vignetteStrength : 0);
    fm.setFloatParameter("paperGrain", postActive ? p.paperGrain : 0);
    fm.setFloatParameter("saturation", postActive ? p.saturation : 1);
    fm.setFloatParameter("warmth", postActive ? p.warmth : 0);
    fm.setFloatParameter("shadowLift", postActive ? p.shadowLift : 0);
    fm.setFloat3Parameter("shadowTint", this.themeVals.shadowTint);
    post.fxaa.mi.setFloatParameter("enabled", postActive ? 1 : 0);
    post.bright.mi.setFloatParameter("threshold", p.bloomThreshold);

    this.stage = "frame";
    const drew = this.renderer.beginFrame(this.swapChain);
    if (drew) {
      this.renderer.renderView(this.view);
      if (bloomOn) {
        this.renderer.renderView(post.bright.view);
        this.renderer.renderView(post.blurH1.view);
        this.renderer.renderView(post.blurV1.view);
        this.renderer.renderView(post.blurH2.view);
        this.renderer.renderView(post.blurV2.view);
      }
      this.renderer.renderView(post.final.view);
      this.renderer.renderView(post.fxaa.view);
      this.renderer.endFrame();
    }
    this.engine.execute();
    return !!drew;
  }

  dispose() {
    for (const rec of [...this.records.values()]) this.destroyRecord(rec);
    this.destroyTargets();
    this.F.Engine.destroy(this.engine);
  }
}

/** Filament (emscripten) throws raw C++ exception pointers; turn them into readable text. */
function describeError(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "number") {
    const Fil = (window as unknown as { Filament?: { getExceptionMessage?: (p: number) => string[] } }).Filament;
    try {
      const msg = Fil?.getExceptionMessage?.(e);
      if (msg) return msg.join(": ");
    } catch {
      /* ignore */
    }
    return `native exception ${e}`;
  }
  return String(e);
}

/**
 * Bottom-left label. Hidden unless `?stats` is in the URL; always shown (as a
 * friendly message) when Filament fails to start or stops rendering.
 */
function createBadge(visible: boolean) {
  const el = document.createElement("div");
  el.style.cssText =
    "position:fixed;left:8px;bottom:8px;z-index:9999;font:600 11px/1.3 system-ui,sans-serif;" +
    "background:rgba(20,18,40,.72);color:#fff;padding:5px 8px;border-radius:8px;pointer-events:none;max-width:70vw";
  el.style.display = visible ? "" : "none";
  document.body.appendChild(el);
  return {
    set(msg: string) {
      el.textContent = msg;
    },
    fail(msg: string) {
      el.textContent = msg;
      el.style.display = "";
      el.style.cssText += ";font-size:14px;padding:10px 14px;max-width:min(520px,90vw)";
    },
  };
}

/** Enum-like material params are floats: Filament's web bindings cannot set int parameters. */
function setInt(mi: F, name: string, value: number) {
  mi.setFloatParameter(name, value);
}
