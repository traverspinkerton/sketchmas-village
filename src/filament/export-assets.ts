import * as THREE from "three";
import type { Theme } from "../theme.ts";
import { THEME_IDS } from "../theme.ts";
import { CHARACTERS, makeCharacter, SCARF_SWATCHES } from "../characters.ts";
import { GRAPHICS_STYLES, PRESETS } from "../graphics.ts";
import { POND, WORLD_RADIUS } from "../world.ts";
import type { Bridge, ExportNode, ExportParam } from "./bridge.ts";

/**
 * Dev-only exporter for the native iOS/Android apps: open
 * `http://localhost:1337/?exportAssets` while `pnpm dev` runs. It walks every
 * theme preset (one page load each) and writes to `shared/assets/`:
 *
 *  - `world/<theme>.glb`     the static village (no player, no drawings)
 *  - `characters/<id>-<hat>.glb`  each playable character with each seasonal hat
 *  - `manifest.json`          themes, lighting values, style presets, file list
 *
 * The .glb files are standard glTF 2.0 with Sketch Village specifics in
 * `extras` (see shared/README.md): each material names the sv_* Filament
 * material plus every parameter value, and primitives carry the custom vertex
 * streams (_CUSTOM0/1/2, _SCARF) the materials expect. That way the native
 * apps render exactly what the web bridge renders without re-implementing
 * world.ts.
 */

const ENDPOINT = "/__sv-export/";

interface ExportHost {
  bridge: () => Bridge | null;
  scene: THREE.Scene;
  theme: Theme;
  /** Root of the player's character (left out of the world export). */
  playerRoot: THREE.Object3D;
  /** Circles the player can't walk into (world.ts). */
  colliders: readonly { x: number; z: number; r: number }[];
}

export async function runAssetExport(host: ExportHost) {
  const status = document.createElement("div");
  status.style.cssText =
    "position:fixed;inset:auto 8px 8px 8px;z-index:99999;font:600 14px system-ui;background:#1d1b33;color:#fff;padding:10px 14px;border-radius:10px";
  document.body.appendChild(status);
  const say = (s: string) => {
    status.textContent = `Native asset export · ${s}`;
    // eslint-disable-next-line no-console
    console.log("[export]", s);
  };

  try {
    say("waiting for Filament…");
    let bridge = host.bridge();
    while (!bridge) {
      await new Promise((r) => setTimeout(r, 100));
      bridge = host.bridge();
    }
    // Let the world settle (particles, lamps) for a few frames.
    await new Promise((r) => setTimeout(r, 600));

    const theme = host.theme;
    const files: Record<string, string> = {};

    say(`world ${theme.id}`);
    const worldNodes = bridge.collectExport(host.scene, (o) => o === host.playerRoot);
    await put(`world/${theme.id}.glb`, await encodeGLB(worldNodes, { theme: theme.id }));
    files.world = `world/${theme.id}.glb`;

    // Characters with this theme's hat. Scarf colour is baked into vertex colours, so export
    // two scarves and store a per-vertex shade (_SCARF) the native app multiplies by its colour.
    const scarfA = SCARF_SWATCHES[0]!.hex;
    const scarfB = SCARF_SWATCHES[4]!.hex;
    const charFiles: Record<string, string> = {};
    let worstScarfError = 0;
    for (const c of CHARACTERS) {
      say(`character ${c.id} (${theme.hat})`);
      const a = namedCharacter(c.id, theme, scarfA);
      const b = namedCharacter(c.id, theme, scarfB);
      const na = bridge.collectExport(a);
      const nb = bridge.collectExport(b);
      worstScarfError = Math.max(worstScarfError, addScarfShade(na, nb, scarfA, scarfB));
      const path = `characters/${c.id}-${theme.hat}.glb`;
      await put(path, await encodeGLB(na, { character: c.id, hat: theme.hat, scarfReference: scarfA }));
      charFiles[c.id] = path;
    }
    files.characters = JSON.stringify(charFiles);

    say("manifest");
    const manifestEntry = {
      id: theme.id,
      hat: theme.hat,
      world: `world/${theme.id}.glb`,
      characters: charFiles,
      clearColor: theme.fog,
      lighting: bridge.exportThemeValues,
      colliders: host.colliders.map((c) => ({ x: c.x, z: c.z, r: c.r })),
      worldRadius: WORLD_RADIUS,
      pond: POND,
      theme: JSON.parse(JSON.stringify(theme)) as unknown,
    };
    await put(`themes/${theme.id}.json`, new TextEncoder().encode(JSON.stringify(manifestEntry, null, 2)));
    if (theme.id === THEME_IDS[0]) {
      const manifest = {
        generatedBy: "src/filament/export-assets.ts (open /?exportAssets with pnpm dev running)",
        filamentVersion: "v1.81.1",
        themes: THEME_IDS.map((id) => `themes/${id}.json`),
        characters: CHARACTERS.map((c) => c.id),
        scarfSwatches: SCARF_SWATCHES,
        styles: GRAPHICS_STYLES,
        presets: PRESETS,
      };
      await put("manifest.json", new TextEncoder().encode(JSON.stringify(manifest, null, 2)));
    }
    say(`${theme.id} done (max scarf reconstruction error ${worstScarfError.toFixed(4)})`);

    const next = THEME_IDS[THEME_IDS.indexOf(theme.id as (typeof THEME_IDS)[number]) + 1];
    if (next) {
      const url = new URL(location.href);
      url.searchParams.set("theme", next);
      location.href = url.toString();
    } else {
      say("all themes exported to shared/assets/ ✔");
      (window as unknown as { __svExportDone: boolean }).__svExportDone = true;
    }
  } catch (e) {
    say(`failed: ${e instanceof Error ? e.message : String(e)}`);
    // eslint-disable-next-line no-console
    console.error(e);
  }
}

function namedCharacter(id: (typeof CHARACTERS)[number]["id"], theme: Theme, scarf: string) {
  const m = makeCharacter(id, theme, scarf);
  m.root.name = "root";
  m.body.name = "body";
  m.body.children[0]!.name = "bodyMesh";
  m.flippers[0]!.name = "armL";
  m.flippers[1]!.name = "armR";
  m.feet[0]!.name = "footL";
  m.feet[1]!.name = "footR";
  return m.root;
}

/**
 * Adds `_SCARF` to every primitive of `a`: 0 for non-scarf vertices, otherwise
 * the shade s with colour = s * scarfLinear. Returns the worst error when
 * predicting variant `b` from it (should be ~0).
 */
function addScarfShade(a: ExportNode[], b: ExportNode[], hexA: string, hexB: string): number {
  const ca = new THREE.Color(hexA);
  const cb = new THREE.Color(hexB);
  const la = [ca.r, ca.g, ca.b];
  const lb = [cb.r, cb.g, cb.b];
  let worst = 0;
  a.forEach((node, i) => {
    const pa = node.primitive;
    const pb = b[i]?.primitive;
    if (!pa || !pb) return;
    const n = pa.geo.positions.length / 3;
    const shade = new Float32Array(n);
    for (let v = 0; v < n; v++) {
      const A = [pa.geo.colors[v * 4]!, pa.geo.colors[v * 4 + 1]!, pa.geo.colors[v * 4 + 2]!];
      const B = [pb.geo.colors[v * 4]!, pb.geo.colors[v * 4 + 1]!, pb.geo.colors[v * 4 + 2]!];
      const differs = Math.abs(A[0]! - B[0]!) + Math.abs(A[1]! - B[1]!) + Math.abs(A[2]! - B[2]!) > 1e-4;
      if (!differs) continue;
      // Least-squares s for A = s * la.
      const s = (A[0]! * la[0]! + A[1]! * la[1]! + A[2]! * la[2]!) / (la[0]! ** 2 + la[1]! ** 2 + la[2]! ** 2);
      shade[v] = Math.max(1e-4, s);
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(s * lb[k]! - B[k]!));
    }
    pa.extraAttributes = { _SCARF: shade };
  });
  return worst;
}

async function put(path: string, data: Uint8Array) {
  const res = await fetch(ENDPOINT + path, { method: "POST", body: new Blob([data as Uint8Array<ArrayBuffer>]) });
  if (!res.ok) throw new Error(`could not write ${path}: ${res.status} (is pnpm dev running?)`);
}

// ---------------------------------------------------------------------------
// glTF 2.0 binary writer

const FLOAT = 5126;
const UNSIGNED_BYTE = 5121;
const UNSIGNED_SHORT = 5123;
const UNSIGNED_INT = 5125;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;

async function encodeGLB(nodes: ExportNode[], extras: Record<string, unknown>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  const bufferViews: object[] = [];
  const accessors: object[] = [];
  const meshes: object[] = [];
  const materials: object[] = [];
  const images: object[] = [];
  const textures: object[] = [];
  const imageIndex = new Map<HTMLCanvasElement, number>();

  const addView = (bytes: Uint8Array, target?: number) => {
    const pad = (4 - (byteLength % 4)) % 4;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      byteLength += pad;
    }
    chunks.push(bytes);
    bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.byteLength, ...(target ? { target } : {}) });
    byteLength += bytes.byteLength;
    return bufferViews.length - 1;
  };
  const addFloat = (arr: Float32Array, comps: number, type: string, withBounds = false) => {
    const view = addView(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), ARRAY_BUFFER);
    const acc: Record<string, unknown> = { bufferView: view, componentType: FLOAT, count: arr.length / comps, type };
    if (withBounds) {
      const min = new Array(comps).fill(Infinity);
      const max = new Array(comps).fill(-Infinity);
      for (let i = 0; i < arr.length; i++) {
        const k = i % comps;
        if (arr[i]! < min[k]) min[k] = arr[i]!;
        if (arr[i]! > max[k]) max[k] = arr[i]!;
      }
      acc.min = min;
      acc.max = max;
    }
    accessors.push(acc);
    return accessors.length - 1;
  };
  const addUnorm8 = (arr: Float32Array) => {
    const u8 = new Uint8Array(arr.length);
    for (let i = 0; i < arr.length; i++) u8[i] = Math.round(arr[i]! * 255);
    const view = addView(u8, ARRAY_BUFFER);
    accessors.push({ bufferView: view, componentType: UNSIGNED_BYTE, normalized: true, count: arr.length / 4, type: "VEC4" });
    return accessors.length - 1;
  };
  const addIndices = (idx: Uint16Array | Uint32Array) => {
    const view = addView(new Uint8Array(idx.buffer, idx.byteOffset, idx.byteLength), ELEMENT_ARRAY_BUFFER);
    accessors.push({ bufferView: view, componentType: idx instanceof Uint32Array ? UNSIGNED_INT : UNSIGNED_SHORT, count: idx.length, type: "SCALAR" });
    return accessors.length - 1;
  };
  const addImage = async (canvas: HTMLCanvasElement) => {
    const hit = imageIndex.get(canvas);
    if (hit !== undefined) return hit;
    const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("toBlob failed"))), "image/png"));
    const view = addView(new Uint8Array(await blob.arrayBuffer()));
    images.push({ bufferView: view, mimeType: "image/png" });
    textures.push({ source: images.length - 1, sampler: 0 });
    imageIndex.set(canvas, textures.length - 1);
    return textures.length - 1;
  };

  const gltfNodes: object[] = [];
  for (const node of nodes) {
    const out: Record<string, unknown> = { name: node.name };
    if (!isIdentity(node.matrix)) out.matrix = node.matrix;
    if (node.children.length) out.children = node.children;
    const p = node.primitive;
    if (p) {
      const g = p.geo;
      // Streams are left out when they hold only their documented default (see shared/README.md).
      const attributes: Record<string, number> = { POSITION: addFloat(g.positions, 3, "VEC3", true) };
      const primExtras: Record<string, unknown> = {};
      const uses = materialStreams(p.material);
      if (p.lit && g.normals) attributes.NORMAL = addFloat(g.normals, 3, "VEC3");
      if (uses.color && !allEqual(g.colors, [1, 1, 1, 1])) {
        attributes.COLOR_0 = g.colors.every((v) => v >= 0 && v <= 1) ? addUnorm8(g.colors) : addFloat(g.colors, 4, "VEC4");
      }
      if (uses.uv0 && !allEqual(g.uvs, [0, 0])) attributes.TEXCOORD_0 = addFloat(g.uvs, 2, "VEC2");
      if (uses.custom0 && !(p.material === "sv_clay" && custom0IsPosition(g.c0, g.positions))) attributes._CUSTOM0 = addFloat(g.c0, 4, "VEC4");
      if (uses.custom1) {
        const first = Array.from(g.c1.subarray(0, 4));
        if (allEqual(g.c1, first)) primExtras.custom1 = first;
        else attributes._CUSTOM1 = addFloat(g.c1, 4, "VEC4");
      }
      if (uses.custom2) attributes._CUSTOM2 = addFloat(g.c2, 4, "VEC4");
      if (p.instances) {
        primExtras.instances = {
          count: p.instances.matrices.length / 16,
          matrices: addFloat(p.instances.matrices, 16, "MAT4"),
          colors: p.instances.colors ? addFloat(p.instances.colors, 3, "VEC3") : null,
        };
      }
      for (const [name, arr] of Object.entries(p.extraAttributes ?? {})) {
        if (arr.some((v) => v !== 0)) attributes[name] = addFloat(arr, 1, "SCALAR");
      }

      const params: Record<string, unknown> = {};
      for (const [name, v] of Object.entries(p.params) as [string, ExportParam][]) {
        if (v.type === "texture") {
          params[name] = v.image ? { type: "texture", texture: await addImage(v.image), srgb: v.srgb } : { type: "texture", texture: null };
        } else {
          params[name] = v;
        }
      }
      materials.push({ name: p.material, extras: { svMaterial: p.material, params, raster: p.raster } });
      meshes.push({
        name: node.name,
        primitives: [
          {
            attributes,
            indices: addIndices(g.indices),
            material: materials.length - 1,
            mode: 4,
            extras: {
              ...primExtras,
              lit: p.lit,
              castShadows: p.castShadows,
              receiveShadows: p.receiveShadows,
              culling: p.culling,
              priority: p.priority,
              boundingBox: p.box,
            },
          },
        ],
      });
      out.mesh = meshes.length - 1;
    }
    gltfNodes.push(out);
  }

  const json: Record<string, unknown> = {
    asset: { version: "2.0", generator: "Sketch Village export-assets.ts" },
    extras: { format: "sketch-village-filament-1", ...extras },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: gltfNodes,
    meshes,
    materials,
    accessors,
    bufferViews,
    buffers: [{ byteLength }],
  };
  if (images.length) {
    json.images = images;
    json.textures = textures;
    json.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }];
  }

  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const binPad = (4 - (byteLength % 4)) % 4;
  const total = 12 + 8 + jsonBytes.length + jsonPad + 8 + byteLength + binPad;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // "glTF"
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonBytes.length + jsonPad, true);
  dv.setUint32(16, 0x4e4f534a, true); // "JSON"
  out.set(jsonBytes, 20);
  out.fill(0x20, 20 + jsonBytes.length, 20 + jsonBytes.length + jsonPad);
  let o = 20 + jsonBytes.length + jsonPad;
  dv.setUint32(o, byteLength + binPad, true);
  dv.setUint32(o + 4, 0x004e4942, true); // "BIN\0"
  o += 8;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}

/** Vertex streams each sv_* material declares in `requires` (plus position). */
function materialStreams(name: string) {
  if (name === "sv_clay") return { color: true, uv0: true, custom0: true, custom1: true, custom2: false };
  if (name.startsWith("sv_unlit")) return { color: true, uv0: true, custom0: false, custom1: false, custom2: true };
  if (name.startsWith("sv_billboard")) return { color: true, uv0: true, custom0: true, custom1: false, custom2: false };
  return { color: false, uv0: false, custom0: false, custom1: false, custom2: false }; // sv_sky, sv_pond
}

/** True when `arr` is `pattern` repeated. */
function allEqual(arr: Float32Array, pattern: number[]) {
  const n = pattern.length;
  for (let i = 0; i < arr.length; i++) if (arr[i] !== pattern[i % n]) return false;
  return true;
}

/** sv_clay's custom0 is the pre-instancing local position; for plain meshes that is just (POSITION, 1). */
function custom0IsPosition(c0: Float32Array, pos: Float32Array) {
  const n = pos.length / 3;
  for (let i = 0; i < n; i++) {
    if (c0[i * 4] !== pos[i * 3] || c0[i * 4 + 1] !== pos[i * 3 + 1] || c0[i * 4 + 2] !== pos[i * 3 + 2] || c0[i * 4 + 3] !== 1) return false;
  }
  return true;
}

function isIdentity(m: number[]) {
  for (let i = 0; i < 16; i++) if (Math.abs(m[i]! - (i % 5 === 0 ? 1 : 0)) > 1e-7) return false;
  return true;
}
