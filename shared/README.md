# Shared rendering assets (web → iOS / Android)

The web, iOS and Android apps render Sketch Village with the same [Filament](https://github.com/google/filament) version (**v1.81.1**) and the same materials, so they look the same. This folder holds what the native apps load:

```
shared/
  materials/ios/*.filamat        Metal build of filament/materials/*.mat
  materials/android/*.filamat    Vulkan + OpenGL ES build
  assets/manifest.json           themes, style presets, scarf swatches, file list
  assets/themes/<theme>.json     lighting values, colliders, sky/fog colours for one theme
  assets/world/<theme>.glb       the static village for that theme (no player, no drawings)
  assets/characters/<id>-<hat>.glb   playable characters (penguin, bunny, bear, fox, cat, frog) × hats
```

Everything here is generated. Don't edit it by hand:

- **Materials:** `./scripts/build-filament.sh` (or `… ios` / `… android`) after changing `filament/materials/*.mat`.
- **Native audio** ships in `assets/audio/`. Run `node scripts/mobile-score.mjs` on macOS to regenerate the three loops and short cues from the score in `src/audio.ts`.
- **Assets** can be regenerated with `pnpm exec playwright install chromium` followed by `node scripts/export-mobile.mjs` from the repository root. For manual export, with `pnpm dev` running, open `http://localhost:1337/?exportAssets`. The page goes through every theme (one reload each) and writes `shared/assets/` through a dev-only Vite endpoint (`vite.config.ts`). The code is in `src/filament/export-assets.ts`, which uses `Bridge.collectExport()` in `src/filament/bridge.ts`. Re-export after changing `world.ts`, `characters.ts`, a theme, or how the bridge maps materials.

The `.glb` files contain exactly what the web bridge uploads to Filament: the same vertex streams, the same `sv_*` material for each object and the same parameter values. A native app that follows this spec draws the same pixels as the web app, without porting `world.ts`.

## `.glb` format (`extras.format = "sketch-village-filament-1"`)

These are standard glTF 2.0 binary files, so any glTF parser can read the containers. The Sketch Village specifics are in `extras`. The format writes no PBR data, so generic glTF viewers can show the shapes but not the real look.

### Nodes
- Node 0 is the root. Each node has a `name`, an optional column-major `matrix` (relative to its parent; identity if missing) and `children`. World transform = product of matrices from the root down.
- Named nodes the native app drives every frame:
  - `sky`: move it to the player's position each frame (`world.ts` does `sky.position.copy(focus)`).
  - `treeStar` (Christmas only): rotation.y = t × 0.8.
  - `treeStarGlow`: its tint alpha = 0.58 + sin(t × 2.2) × 0.14.
- `Paintbox windmill sails` and `Paper glider` are animated independently of the baked village.
- Articulated character joints include `head`, `eyes`, `scarfEnd` and, for some animals, `tail`.
- Character files: `root` → `body` → `bodyMesh`, `armL`, `armR`, plus `footL` and `footR` under `root`. Animate these as `waddle()` in `src/characters.ts` does.

### Primitives
There is one primitive per mesh, always triangles. `indices` are u16 or u32.

| glTF attribute | Filament `VertexAttribute` | If the attribute is missing |
|---|---|---|
| `POSITION` (float3) | `POSITION` | — |
| `NORMAL` (float3, lit primitives only) | build `TANGENTS` quaternions from the normals with `SurfaceOrientation` | non-lit: identity quaternion (0,0,0,1) as normalized `SHORT4` |
| `COLOR_0` (normalized UBYTE4 *or* float4, **linear**) | `COLOR` | (1,1,1,1) |
| `TEXCOORD_0` (float2) | `UV0` | (0,0) |
| `_CUSTOM0` (float4) | `CUSTOM0` | `sv_clay`: (POSITION, 1); other materials: 0 |
| `_CUSTOM1` (float4) | `CUSTOM1` | `primitive.extras.custom1` repeated for every vertex |
| `_CUSTOM2` (float4) | `CUSTOM2` | 0 |
| `_SCARF` (float, characters only) | not uploaded; see *Scarf colour* | 0 |

Each material only gets the streams its `.mat` file `requires`: `sv_clay` uses color, uv0, custom0 and custom1; `sv_unlit_*` uses color, uv0 and custom2; `sv_billboard_*` uses color, uv0 and custom0; `sv_sky` and `sv_pond` use position only. The web bridge uploads all seven buffers to every primitive (`LAYOUT` in `bridge.ts`), and doing the same natively is simplest.

`primitive.extras` holds:
- `lit`: whether to build tangent frames from `NORMAL`.
- `castShadows`, `receiveShadows`, `culling` (frustum culling on/off) and `priority` (0 for the sky, 4 for everything else): pass these to `RenderableManager::Builder`.
- `boundingBox`: `{center, halfExtent}` in the node's local space, already padded for sway and outlines. Billboards and the sky use a huge box on purpose.
- `custom1`: see the attribute table.
- `instances` (instanced vegetation): `{count, matrices, colors}`. `matrices` is a MAT4 accessor and `colors` a VEC3 accessor (linear RGB) or null. The primitive holds **one** base mesh; expand it on the CPU into a single buffer at load time, exactly as `meshGeoData()` in `bridge.ts` does. For instance `k` with matrix `M`, and the node's world matrix `W`:
  - `custom0 = (basePosition, 1)` (pre-instance local position, used by the sway shader)
  - `position = M × basePosition`, `normal = normalize(normalMatrix(M) × baseNormal)`
  - `custom1 = (M[12] + W[12], M[14] + W[14], atan2(M[8], M[0]), hypot(M[0], M[1], M[2]))` = (originX, originZ, yaw, scale)
  - `color.rgb = baseColor.rgb × instanceColor` (or × 1 when `colors` is null)
  - `indices += k × baseVertexCount`, and switch to u32 if the total goes over 65535.

### Materials
`material.extras = { svMaterial, params, raster }`:
- `svMaterial`: which compiled material to instantiate: `sv_clay`, `sv_unlit_opaque|transparent|add`, `sv_billboard_transparent|add`, `sv_sky` or `sv_pond`.
- `params`: `{ name: { type: "float"|"float2"|"float3"|"float4", value } }` or `{ type: "texture", texture: <glTF texture index> | null, srgb }`. Set each one with the matching `setParameter` call. **Every enum-like parameter (`kind`, `aoMode`, `outlineMode`, …) is a float**, because the web bindings can't set ints and the shaders compare with `int(x + 0.5)`. A `null` texture means bind a 1×1 white texture. Textures are PNGs: use `SRGB8_A8` when `srgb` is true and `RGBA8` otherwise, with full mipmaps and a linear-mipmap-linear, repeat sampler.
- `raster`: only the states the bridge set explicitly (`culling` none/front/back, `depthWrite`, `depthCulling`, `polygonOffset [factor, units]`). Missing fields keep the `.mat` defaults.

### Scarf colour (characters)
Vertex colours bake in the scarf. A vertex with `_SCARF = s > 0` is scarf: set `COLOR.rgb = s × linear(scarfHex)`, where linear = sRGB→linear of the chosen swatch (`manifest.scarfSwatches`). Other vertices keep `COLOR_0`. This reproduces the web colours exactly (export check error 0.0000).

## Per-theme JSON (`themes/<theme>.json`)
- `lighting`: the theme constants every `sv_clay` instance gets (`rimColor`, `shadowTint`, `inkColor`, `fogColor`, `hemiSky`, `hemiGround`, `sunRadiance`, `sunDir`, `bounceRadiance`, `bounceDir`, `envTop`, `envHorizon`, `envGround`), plus `fogNear`/`fogFar` for material global G2. The `.glb` world already has these baked into its params. **Characters and creatures you create natively must be given them from here.** The theme values inside a character `.glb` come from whichever theme last exported that hat.
- `colliders` (`{x, z, r}` circles the player can't enter), `worldRadius` and `pond`. Ground height is the small pure function `groundHeight(x, z)` in `src/world.ts`; port it as is.
- `clearColor` and the full `theme` object (sky colours, particle kind, accents, hat, …).

## Things the app sets every frame (see `Bridge.render()` in `src/filament/bridge.ts`)
- **Material globals** (`View::setMaterialGlobal`): `G0 = (time, styleAmount, wind, grain)`, `G1 = (rim, ao, wrap, gouache)`, `G2 = (hatch, fogNear, fogFar, envIntensity)`, `G3 = (0, 0, 0, 1)`. The style values come from `manifest.presets[style]`, with the tier adjustments in `createStyleController()` (`src/graphics.ts`).
- **Camera**: the same projection as three.js (`PerspectiveCamera`, fov 55° in landscape or 68° in portrait, near 0.1, far 280) through `setCustomProjection`, and post depth mode 1 (reversed Z). The player camera follows `Player.update()` in `src/player.ts`.
- **Sun**: a directional light pointing along `-lighting.sunDir`, used only for shadow visibility (colour and intensity are applied in the materials). Shadow options: mapSize 2048, 2 cascades, shadowFar 70, stable, constantBias 0.002, normalBias 1, polygonOffset 0.5/2. Exposure: `setExposure(1)` direct.
- **Falling particles** (`sv_billboard` with `kind == 3`): set `focus` to the player position every frame.
- **Post chain**: the scene renders to an RGBA16F + DEPTH32F target, then: bloom bright pass at half resolution, 2-level separable blur at quarter and eighth resolution (`sv_post_bloom`), `sv_post_final` into RGBA8, then `sv_post_fxaa` to the swap chain. Parameter derivation per style and tier is in `Bridge.render()` and `Bridge.resize()`.
