# Sketch Village for iOS

A native iOS app for Sketch Village, written in SwiftUI with Google Filament v1.81.1 on Metal. Kids can draw with a finger or photograph a drawing on paper. The drawing is spotted, lifted off the paper, and steps out of its paper in the shared village as a soft puppet with moving parts (eyes, mouth, head, arms, legs, wings, tails, floppy bits). Older creations without a rig continue to render through the classic puffy plush path. The player walks around it as a penguin, bunny, bear, fox, cat or frog.

The app talks to the same Worker API as the web app and draws the same scene with the same compiled materials. Those materials and the exported village and characters come from `../shared/`.

## Setup

Requirements:
- Xcode 26 or later (tested with the iOS 27 simulator)
- [XcodeGen](https://github.com/yonaskolb/XcodeGen): `brew install xcodegen`
- `curl`

Run this once:

```sh
cd ios
./scripts/bootstrap.sh
```

The script does two things:
- Downloads `filament-v1.81.1-ios.tgz` into `ios/vendor/filament`. The version must match `shared/assets/manifest.json`, because the `.filamat` files are tied to it.
- Generates `SketchVillage.xcodeproj` from `project.yml`.

Both `vendor/` and the `.xcodeproj` are git-ignored.

## Build and run

```sh
cd ios
xcodebuild -project SketchVillage.xcodeproj -scheme SketchVillage \
  -destination 'platform=iOS Simulator,name=iPhone 18 Pro' \
  -derivedDataPath build/DerivedData build

xcrun simctl boot 'iPhone 18 Pro' || true
xcrun simctl install booted build/DerivedData/Build/Products/Debug-iphonesimulator/SketchVillage.app
xcrun simctl launch booted app.sketchvillage.ios
```

Unit tests:

```sh
xcodebuild test -project SketchVillage.xcodeproj -scheme SketchVillage \
  -destination 'platform=iOS Simulator,name=iPhone 18 Pro' -derivedDataPath build/DerivedData
```

To build for a real device, open the project in Xcode, choose a signing team and run.

### API server

| Build | Default `SVAPIBaseURL` |
|---|---|
| Debug | `http://localhost:1337` (`pnpm dev` at the repo root) |
| Release | the production Worker URL |

The value comes from `SV_API_BASE_URL` in `project.yml` and is written into Info.plist. You can override it at runtime from the Debug menu:
- Long-press the Sketch Village logo on the home screen, or
- Open Settings, then "Debug menu…".

### Launch arguments for automation

Arguments go into the `NSUserDefaults` argument domain.

| Argument | Effect |
|---|---|
| `-village <code>` | Opens that village directly. |
| `-autoplay YES` | Skips the welcome card. |
| `-sv.tier high\|medium\|low` | Locks the quality tier. Without it, adaptive quality runs. |
| `-sv.cycleTiers YES` | Steps through the tiers every 3 s (a stress test for target re-creation). |
| `-sv.simShadows YES` | Forces sun shadows on in the Simulator (see Known differences). |
| `-sv.logStats YES` | Logs FPS, frame time, quality tier, and renderable count every second. |
| `-sv.visit <id\|name\|index>` | Moves the player to visit a specific creation once loaded. |
| `-sv.ingestPhoto <path>` | Feeds a local image file directly through the Draw/magic upload flow (`-sv.ingestCopies <n>` queues it n times). |
| `-sv.saveMagicFixtures <dir>` | (Debug) Saves raw `/look` and `/lift` JSON responses to `<dir>`. |
| `-sv.replayMagicFixtures <dir>` | (Debug) Replays saved `/look` and `/lift` JSON responses from `<dir>` without calling the AI endpoints. |

Example:

```sh
xcrun simctl launch booted app.sketchvillage.ios -village ios-test-village -autoplay YES
```

## How it uses `shared/`

`project.yml` adds two folder references as bundle resources. They are not copied into `ios/`:

- `../shared/materials/ios` is copied to `SketchVillage.app/ios/`. It holds the 11 `.filamat` files (Metal).
- `../shared/assets` is copied to `SketchVillage.app/assets/`. It holds:
  - `manifest.json`: style presets, scarf swatches, Filament version.
  - `themes/<id>.json`: lighting, fog, colliders and the UI palette.
  - `world/<id>.glb`: one village per theme.
  - `characters/<animal>-<hat>.glb`.

The `.glb` files follow the "sketch-village-filament-1" format in `shared/README.md`. Material and primitive `extras` are applied as given:
- Instances are expanded on the CPU with the documented recipe.
- Missing attributes get the documented defaults.
- Characters get the scarf recolour and the current theme's lighting parameters.

## Architecture

```
SketchVillage/
  Renderer/   SVRenderer.{h,mm}   Objective-C++ facade over Filament (integer handles + live vertex updates)
  Engine/     Swift ports of the web game code (including Puppet.swift and Actor.swift)
  Cutout/     Cutout.swift, Lift.swift, Magic.swift (ports of cutout.ts, lift.ts, magic.ts)
  Net/        API.swift, Models.swift
  UI/         SwiftUI screens and GameView (CAMetalLayer + CADisplayLink + touches)
  App/        SketchVillageApp (entry), AppModel (state / main.ts glue)
SketchVillageTests/                  XCTest unit tests
```

**`Renderer/SVRenderer`** ports `Bridge` from `src/filament/bridge.ts`, minus the three.js mirroring.
- Engine and swap chain:
  - Metal engine; swap chain on the view's `CAMetalLayer`.
  - The drawable is sized to the tier's pixel ratio.
- Sun light:
  - mapSize 2048, 2 cascades, shadowFar 70, stable.
  - Biases: constantBias 0.002, normalBias 1, polygonOffset 0.5/2.
  - Zero IBL; `setExposure(1)`.
- Render targets:
  - Scene: RGBA16F + DEPTH32F.
  - Bright pass at 1/2 size, blurs at 1/4 and 1/8, then an RGBA8 LDR target.
- Post chain: `sv_post_bloom` (bright pass + 2-level blur) → `sv_post_final` → `sv_post_fxaa`.
- Camera: a three.js projection through `setCustomProjection`, with `depthMode` 1.
- Textures: sRGB or linear as specified, with a full mip chain via `generateMipmaps`.
- Vertex layout: seven buffers in the bridge's LAYOUT order. Tangent frames come from `SurfaceOrientation`.
- Live mesh updates: `updateMesh:positions:quats:custom2:vertexCount:` re-uploads `POS` (float3), `TAN` (normalized short4), and `C2` (float4) buffers in place for animated puppets, matching `syncLive` in `src/filament/bridge.ts`.
- Swift owns everything else through nodes, meshes, textures and material instances.

**`Engine/`** and **`Cutout/`** files and the web code they port:

| File | Web source | Contents |
|---|---|---|
| `GLB.swift`, `ModelLoader.swift` | — | glTF loader for the shared format |
| `WorldScene.swift` | `world.ts` | sky follows the player, treeStar spin, glow pulse, falling-particle `focus`, particle ratio |
| `Characters.swift` | `characters.ts`, `kids.ts` | rig and waddle, dance |
| `Player.swift` | `player.ts` | movement, colliders, jump, follow + showcase camera, tap-to-walk ground raycast |
| `Inflate.swift` | `inflate.ts` | classic plush mesh and anatomy (used for legacy unrigged creations) |
| `Cartoon.swift` | `cartoon.ts` | legacy cartoon rig + shared eye/mouth/paper/shadow resources; uses the bridge's `createMatRec` mapping |
| `Puppet.swift` | `puppet.ts` | `undoVillageLight`, painted back + crayon strokes, soap-film puff, geodesic bones, blink/jaw warps, live CPU skinning (built off the main thread) |
| `Actor.swift` | `actor.ts` | living puppet animation (walk, wave, flap, blink, talk, synthetic open mouth, scribble googly eyes), distance-throttled skinning & GPU upload |
| `Creatures.swift` | `creatures.ts` | dual rigged (`Actor`) / legacy (`CartoonRig`) dispatch, paper arrival, `flatteringYaw`, greet/`lookAt`, `quietUntil`, `giveSpace`, camera-view ducking, `homeOf`/newcomers, obstacle avoidance, legless hopping, picking, talking bubbles |
| `Graphics.swift` | `graphics.ts`, `main.ts` | style presets to material globals and post parameters, quality tiers, adaptive quality |
| `SpawnSpots.swift` | `spawn.ts` | spawn-spot allocation (with friend `reach`) |
| `GameEngine.swift` | `main.ts` | the frame loop, showcase camera, over-the-shoulder visit |
| `Cutout.swift`, `Lift.swift`, `Magic.swift` | `cutout.ts`, `lift.ts`, `magic.ts` | lifted & scribble keying, `asPaper`, concurrent magic queue (3 at once, star before friends, faithful thresholds, HTTP 429 resting handling, fallbacks) |

Material mapping for the native runtime objects (`Cartoon.swift`):

| Object | Material |
|---|---|
| Plush body | `sv_clay` kind 3 + cutout map (sRGB) |
| Body ink | `sv_unlit_opaque` outlineMode 2, front culling |
| Thin rims | `sv_unlit_opaque` outlineMode 1, front culling |
| Toys, cheeks, wheels | `sv_clay` kind 4 |
| Eyes | `sv_unlit_opaque` with vertex colours |
| Contact shadow | `sv_unlit_transparent` |
| Sparkles | `sv_billboard_add` kind 5 |

**`Net/`** covers the REST API from `net.ts`:
- Requests: village info, create (retries on 409), unlock, settings, creations list (with safe `Rig` decoding), `/look` (90 s timeout), `/lift` (120 s timeout), upload (multipart with `identity` and `rig` fields), delete, image download.
- HTTP 429 ("The magic is resting, come back tomorrow") surfaces directly without falling back to a plain cutout.
- Tokens are stored per village (`village-token:<code>`) and sent as `Authorization: Bearer` or `?key=`.
- `LiveSocket` uses `URLSessionWebSocketTask`:
  - Reconnects with backoff from 0.5 s up to 10 s.
  - Close code 4001 opens the unlock sheet.
  - `move` messages are throttled to 100 ms, as on the web.

**`UI/`** contains:
- Home: continue the last village, create a village with a world picker and a required guest password, join by code or link and password, recent villages.
- Village HUD:
  - Village card and buttons for character, friends, invite QR and settings.
  - Find Friend pill with a direction arrow, plus a floating magic-progress pill when jobs are running in the background.
  - Native speech bubbles while creations are talking, positioned by projecting 3D points.
  - Floating joystick, Draw!, Photo, Wave and Jump. Tap a walking or hopping drawing to invite it on a 15-second walk.
  - Star Trail guides players to five stops, unlocks a star buddy and tracks timed replays. Progress is local to this device and village. Use the map to invite visitors to meet or walk to them.
  - The camera icon captures a private postcard from the Metal scene without the HUD. Other visitors and drawings can appear. Export goes through a grown-up check and the system share sheet.
  - Music and sound effects have separate switches in Settings.
  - Toasts, the "Meet …" celebration and the welcome card.
- Sheets:
  - **Draw!** opens a finger sketchpad with adjustable brush size, fill, eraser and undo/redo. Customize a friend's movement, eyes and name. Sketches send a local cutout and rig directly to the village.
  - **Photo** opens a two-step flow matching `index.html #capture` / `src/capture.ts` — camera or multi-photo picker (up to 60 photos) with a cloud AI disclosure, followed by the magic progress view (tilted paper card, spotlight box, sweep shimmer, rotating lift lines, multi-photo thumbnail strip, "Keep playing while I work"). Auto-dismisses when a drawing steps out of its paper in the village.
  - Character and scarf picker.
  - Friends list with "Go see!" and owner-only swipe-to-remove. Up to 150 drawings can appear at once. Adding or restoring another friend moves the longest-active drawing to Saved drawings, preserving its original creation date.
  - **Friends → Saved drawings** opens a grown-up check on the creator device. Browse 24 drawings at a time, pull down to refresh, restore a friend, or confirm permanent deletion. Archived deletion uses `?archived=1` to avoid accidentally deleting a friend restored in another session. Guest devices cannot open the archive.
  - The creator device can show an invite QR code or share a link. Visitors need the guest password.
  - Grown-up settings include local sound and graphics. Only the creator device can rename the village or change its guest password. A password change signs out guests and keeps the owner connected.
  - Unlock and Debug (style, tier, FPS, API URL).

Touch controls match `Controls` in `player.ts`:
- A floating joystick on the left 44% of the screen: 50 pt travel, 0.16 dead zone, the same response curve.
- Drag anywhere else to look; two-finger pinch to zoom.
- A tap (9 pt slop) picks a drawing to make it hop. Otherwise the player walks to that point on the ground.

## Status

### Done, and checked in the iOS 27 simulator against the local dev server

- Home screen.
- Joining a village, including locked villages with the unlock flow. Creating a village uses the same API.
- World `.glb` rendering with the Storybook post chain (ink, bloom, tilt-shift, grain, FXAA). Styles can be switched in the Debug menu.
- The player character with the saved character and scarf.
- Rigged living puppets (`Puppet` + `Actor`) with painted backs, live CPU skinning and per-frame Filament vertex buffer updates, walking, hopping (legless walkers), waving, blinking, synthetic talking mouths, scribble googly eyes, camera-view ducking, and talking speech bubbles — verified against `lab-all-samples` (45 rigged creations).
- Legacy unrigged drawings continue to render via the classic plush `CartoonRig` path.
- Full end-to-end upload flow (`/look` → `/lift` → keying → `/creations` → paper arrival → showcase camera → greeting & celebration) verified in the simulator.
- A drawing uploaded by another client arrives live over the WebSocket, with a celebration.
- Adaptive quality tiers, plus tier switching under stress (`-sv.cycleTiers`).
- Unit tests (26 tests): ground height, ground raycast, instance expansion, distance transform, inflate, cutout texture, Otsu, the cutout pipeline, rig decoding/sanitization, lifted & scribble keying, `asPaper`, puppet building/skinning, village behaviour helpers, village codes, and spawn spots.

### Implemented but not exercised end to end in the simulator

The simulator cannot inject touches from the command line, and it has no camera.
- Physical camera capture (`UIImagePickerController`) and multi-photo `PhotosPicker` touch selection (multi-photo queue concurrency and UI strip are implemented, while simulator upload testing feeds photos via `-sv.ingestPhoto`).
- Joystick, look, pinch, tap-to-walk and tap-to-hop.
- Visitors' characters.
- Settings saves and deletes.

### Not done

- The share card and the share landing page.
- Browser-style camera posing and zoom inside the postcard preview. Frame the scene before tapping the camera.
- Village theme overrides (sky, ground, accent and particle colours from village settings). The exported world `.glb` is per preset, so overrides cannot be applied natively.

### Screenshots

All screenshots are in `docs/screenshots/`.

| iOS | Web reference |
|---|---|
| `ios-home.png` | `web-home.png` |
| `ios-village-christmas.png` (high tier) | `web-village-christmas.png` |
| `ios-village-christmas-low.png` (low tier) | — |
| `ios-live-new-drawing.png` (a drawing uploaded from another client arriving live) | — |
| `ios-simulator-shadows-broken.png` (Simulator with shadows forced on) | — |

## Known differences from the web app

- **Simulator shadows.** The Simulator GPU reports "sample comparison not supported", and Filament's shadow lookups then return "fully shadowed": the ground turns blue-tinted. Sun shadows are therefore off in Simulator builds and on for devices. Pass `-sv.simShadows YES` to see the effect.
- **Bloom targets on Metal.** On Metal, newly created render targets are not zero-filled as they are in WebGL. With bloom off (Low tier), `sv_post_final` read garbage from the bloom inputs and the screen went black. The renderer now runs the bloom chain for two frames after every resize.
- **Camera occlusion.** The web casts rays against the occluder meshes. Natively, the camera pulls in against the collider cylinders instead.
- **Tilt-shift direction.** `sv_post_final` uses `uvToRenderTargetUV`, which flips y on Metal. The one-sided tilt-shift weight (`y > focusY`) may therefore apply to the other half of the screen compared with WebGL.
- **Camera picker.** The camera uses `UIImagePickerController`, not a custom AVFoundation capture view.
