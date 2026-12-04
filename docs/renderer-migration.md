# Renderer migration: three.js → Google Filament

**Status:** done on the web. The village is drawn only by [Google Filament](https://github.com/google/filament) (v1.81.1, WebAssembly + WebGL 2). three.js no longer renders the village.

This file explains what changed, where the old code is in git, and how to compare the two renderers. It is written for people and coding agents.

## Why

1. **Same look on every platform.** The native iOS and Android apps use Filament too (Metal on iOS, Vulkan/OpenGL ES on Android). They compile the same material sources in [`filament/materials/`](../filament/materials), so the web, iOS and Android apps share one lighting, shading and post-processing implementation instead of three hand-tuned copies.
2. **Smoother frames.** Measured 2026-12-04 in Chrome on an M2 Pro at 1280×800, with quality locked to "high" and the Storybook style:

   | | three.js (`threejs-renderer-final`) | Filament |
   |---|---|---|
   | Average fps (120 Hz screen) | 89 | 120 |
   | Frames that missed their slot (>12 ms) | 204 of 600 | 0 of 600 |
   | Frame time, median / slowest 5% | 8.6 / 17.3 ms | 8.3 / 9.2 ms |
   | JavaScript cost per frame | ~0.6 ms | ~0.5 ms |

   Some of the GPU saving comes from Filament's simpler 2-level bloom (three.js used 5 mip levels) and from doing the whole post chain in one pass.

**Costs:** about 2.5 MB more to download (filament.wasm is about 1.9 MB compressed, plus 0.28 MB of loader script and 0.46 MB of compiled materials). The app needs WebGL 2; browsers without it get a friendly error instead of the village.

## Where the previous version lives in git

| Ref | What it is |
|---|---|
| tag **`threejs-renderer-final`** (commit `02c4da7`) | **Last version where three.js renders the village.** Filament is already there but only runs with `?renderer=filament`. Best place to compare the two renderers side by side. |
| commit `4097aee` ("Add Magic polish for drawings…") | Last commit before any Filament code. Note: the Storybook ink/gouache shader changes were first committed in `02c4da7`, so `4097aee` shows an older Storybook look. |

The tag exists locally until someone runs `git push origin threejs-renderer-final`. Push it before (or together with) this branch. A squash merge would drop `02c4da7` from `main`'s history, and the tag is then the only way to find it.

Useful commands:

```bash
# Read a file as it was when three.js rendered the village
git show threejs-renderer-final:src/graphics.ts      # EffectComposer post chain, UnrealBloom, PMREM env
git show threejs-renderer-final:src/main.ts          # WebGLRenderer setup, shadow-map tiers

# What the migration changed
git diff threejs-renderer-final -- src/ docs/

# Run the old renderer next to the new one
git worktree add ../sketch-village-threejs threejs-renderer-final
cd ../sketch-village-threejs && pnpm install && pnpm dev   # three.js by default, ?renderer=filament for Filament
git worktree remove ../sketch-village-threejs              # when done
```

To restore the three.js renderer, revert the migration commit (the one that adds this file). Don't hand-port old code.

## What changed

| Before (`threejs-renderer-final`) | Now |
|---|---|
| `main.ts` created a `THREE.WebGLRenderer` on `#scene` with three.js shadow maps and ACES tone mapping | `main.ts` sizes `#scene` itself and creates the Filament renderer with `createFilamentGraphics()`. No village `WebGLRenderer` is created. |
| `graphics.ts` held the presets plus the whole post chain (`EffectComposer`, `UnrealBloomPass`, `OutputPass`, `StorybookPostShader`, FXAA, a PMREM environment) | `graphics.ts` holds only the art direction: `PRESETS`, `graphicsUniforms` and `createStyleController()` (current style and tier). The rendering is done in `src/filament/`. |
| Lighting and stylization were `onBeforeCompile` shader chunks in `world.ts`, `cartoon.ts` and `characters.ts` | Ported to Filament materials: `sv_clay.mat` (clay, ground, characters, plush, toon, standard, lambert), `sv_unlit.mat` (basic + cartoon outlines), `sv_billboard.mat` (sprites, particles, fairy lights, smoke, lamp glows), `sv_sky.mat` and `sv_pond.mat` |
| Post: bloom → ACES → sRGB → tilt-shift → ink outlines → grading → paper grain → vignette → FXAA | `sv_post_bloom.mat` (bright pass + 2-level blur), `sv_post_final.mat` (everything from the bloom composite through the vignette, in one pass) and `sv_post_fxaa.mat` |
| Share card: `snapshotScene()` re-rendered and copied the canvas synchronously | `graphics.capture()` resolves with a copy of the next frame Filament actually draws (`share.ts` awaits it) |
| Restoring a lost WebGL context rebuilt three.js state | The page reloads instead, because Filament can't rebuild its GPU state on a restored context |

**What three.js still does:** it is still the scene graph. World building, the penguin and characters, creatures, animation, raycasting, collisions and CSS2D name labels are all unchanged. Each frame, [`src/filament/bridge.ts`](../src/filament/bridge.ts) copies the visible meshes, points and sprites into Filament renderables. It updates transforms by comparing them with the previous frame, re-uploads geometry only when its attributes change, and maps every three.js material onto one of the `sv_*` materials. Materials are recognized by their `userData.clay`, `customProgramCacheKey` and uniforms. If you add a new kind of material or shader, also teach `createMatRec()` in the bridge about it, or it will render with a fallback.

**What three.js still renders:** the share card's 3D character turntable and video (`src/sharecard.ts`) still use a small offscreen `THREE.WebGLRenderer`. That is why the `onBeforeCompile` shader chunks in `world.ts`, `cartoon.ts` and `characters.ts` are still there. Moving share cards to Filament is a possible next step.

## Working on the renderer

- After editing a `.mat` file, run `./scripts/build-filament.sh`. It downloads the pinned Filament release into `.filament/` (git-ignored), compiles the materials into `public/filament/*.filamat`, and copies `filament.js`/`filament.wasm` there. The compiled files are committed, so CI doesn't need `matc`.
- Material globals: `G0 = (time, styleAmount, wind, grain)`, `G1 = (rim, ao, wrap, gouache)`, `G2 = (hatch, fogNear, fogFar, envIntensity)`.
- Quirks of Filament's web bindings: there is no `setIntParameter` (int-like parameters are floats, compared with `int(x + 0.5)`), `SurfaceOrientation$Builder` methods don't chain, `generateMipmaps` is unusable (mips are built on the CPU), and exceptions arrive as raw numbers (`describeError()` decodes them).
- URL flags: `?stats` shows a renderer/CPU-time badge, `?style=diorama|plush|classic|storybook` picks a style, `?filamentDebug=depth` shows linear depth, and `?filamentDepth=0|1|2` overrides how depth is decoded for the ink outlines (default 1 = reversed Z).
- From the console, `sketchVillage.graphics.stats` and `sketchVillage.quality.setTier('high'|'medium'|'low')` help with profiling.

## Known differences from the three.js version

- Bloom uses 2 blur levels instead of `UnrealBloomPass`'s 5, so glows are a little tighter.
- Environment reflections and fog are approximations (a 3-color sky gradient instead of a PMREM cube map).
- The shadow map is a fixed 2048 px with 2 cascades on every tier. Shadows are still turned off on "low".
- Phones and tablets have not been profiled yet.
