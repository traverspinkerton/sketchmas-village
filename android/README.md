# Sketch Village for Android

A native Android client for Sketch Village, built with Kotlin, Jetpack Compose and Filament 1.81.1. It renders the
same baked village, characters and drawings as the web app, using the shared assets and materials in
`../shared` (see `../shared/README.md`). It prefers Filament's Vulkan backend and falls back to OpenGL ES.

Screenshots from the emulator, plus web screenshots for comparison, are in `docs/screenshots/`.

## Toolchain

| Piece | Version | Notes |
| --- | --- | --- |
| JDK | 21 (17+ works) | `JAVA_HOME` must point at it |
| Android SDK | platform 37.2 (compile), 36 (target), build-tools 36 | `local.properties` has `sdk.dir` (gitignored) |
| Gradle | 9.9.3 (wrapper) | |
| AGP / Kotlin | 9.5.3 / 2.5.0 | `gradle/libs.versions.toml` |
| Filament | 1.81.1 | Must match the compiled `shared/materials/android/*.filamat` exactly |

minSdk is 26. The app requires GLES 3.0 for the fallback path. Vulkan is used when the device supports it.

## Build and test

```sh
export JAVA_HOME=/path/to/jdk-21
cd android
./gradlew assembleDebug test        # APK + JVM unit tests
./gradlew assembleRelease           # talks to production, signed with the debug key
```

For a Play upload, set `SV_UPLOAD_KEYSTORE` to the absolute keystore path, and supply `SV_UPLOAD_STORE_PASSWORD`, `SV_UPLOAD_ALIAS` and `SV_UPLOAD_KEY_PASSWORD` in the build environment. Run `./gradlew bundleRelease`. Without a keystore the APK and bundle use the local debug key and are suitable only for testing. Keep credentials outside Git.

The debug APK is written to `app/build/outputs/apk/debug/app-debug.apk`.

The shared assets are **not copied**. `app/build.gradle.kts` adds `../shared/materials/android` and
`../shared/assets` as asset source dirs, so after re-exporting them (see `../shared/README.md`), rebuild the app to pick
them up.

### API base URL

- **Debug** uses `http://10.0.2.2:1337`, which is the emulator's alias for the Mac running `pnpm dev`.
  Cleartext HTTP is allowed in debug builds only (`app/src/debug/res/xml/network_security_config.xml`).
- **Release** uses the production deployment.
- To build for a physical phone on your LAN, override the URL:
  `./gradlew assembleDebug -PsvApiBase=http://192.168.x.x:1337`

## Run on an emulator or device

```sh
# one-time: create an emulator
sdkmanager "system-images;android-34;google_apis;arm64-v8a" emulator
avdmanager create avd -n sv_pixel -k "system-images;android-34;google_apis;arm64-v8a" -d pixel_7

emulator -avd sv_pixel                 # add -gpu swiftshader_indirect when running headless
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n app.sketchvillage.android/.MainActivity                          # home screen
adb shell am start -n app.sketchvillage.android/.MainActivity --es village my-village-ab12   # straight into a village
```

Deep links work for `https://<prod host>/w/<code>` and `sketchvillage://w/<code>`.

## Using the app

- **Home screen.** The illustrated title has Continue, New Village and Join Village. You can create a
  village (name, theme and guest password), or join with an invite link or code and the guest password.
- **Village screen.**
  - Open **Trail** to walk to five stops. Jump and wave at the marked stars to unlock a companion and timed runs. Progress stays on this device per village. Meet nearby players from the same map.
  - Open **☰** for music, effects and postcards. Only the creator device shows invitations, village settings and drawing removal. Changing the guest password signs out guests and keeps the owner connected. Postcards capture the rendered world without the HUD. Other players and drawings may be visible. A grown-up check precedes export.
  - Drag anywhere to steer (the joystick appears under your thumb), or tap the ground to walk there.
  - Tap a walking or hopping drawing to invite it along for 15 seconds. Wave and Jump are in the dock.
- **Saved drawings.** A village holds 150 active drawings. When another drawing arrives, the one that has been active longest moves into the archive. On the device that created the village, open **♥ Friends → Saved drawings**, pass the grown-up check, then browse 24 drawings per page. Confirm **Restore** to bring a drawing back or **Delete** to permanently remove it. Restoring at capacity moves another drawing into the archive. Guests cannot view the archive. Refresh to see the latest saved drawings after a change on another device.
- **Drawing.** Choose **Draw!** for the touch sketchpad with adjustable pen size, fill, eraser, undo and redo. Customize the movement, eyes and name before sending the finished cutout and rig to the village. Sketches bypass the photo AI pipeline.
- **Paper drawings.** Tap **Photo** for the camera (CameraX) or the multi-photo picker. The photo screen explains cloud AI processing and reminds families to keep faces and names out of pictures.
  - There are no review, eraser, polish or split steps. After taking or picking photo(s), the app calls
    `/api/worlds/<code>/look` and `/lift` (running up to 3 lifts at once), keys the lifted drawing, builds a soft
    rigged puppet mesh off the main thread, and uploads it with its `identity` and `rig`.
  - Tap **Keep playing while I work** to return to the village while drawings finish in the background (tracked by a
    progress pill in the HUD).
  - Each new drawing arrives on its paper in the village and steps out as a living puppet with moving limbs, blinking
    eyes and a talking mouth. Creations without a `rig` keep using the legacy cartoon path.
  - HTTP 429 stops with *"The magic is resting, come back tomorrow"*; if the AI models are unavailable for other
    reasons, the queue falls back to a local cutout.
- **Live updates.** A WebSocket (`/api/worlds/<code>/ws`) shows other players as walking characters. New
  drawings, removals, renames, theme changes and password changes arrive live. It reconnects with backoff from 500ms
  to 10s.
- **Grown-up gate.** Settings, removing drawings and unlocking ask a quick multiplication question first, as on the
  web.
- **Debug panel.** Long-press the village name in the HUD. It shows:
  - the active backend, fps, quality tier and drawable count;
  - switches for graphics style (the styles listed in `manifest.json`), quality tier (Auto / High / Medium / Low) and backend
    (Vulkan / OpenGL, applied on the next village load).

## Architecture

```
app/src/main/java/app/sketchvillage/android/
  assets/   Glb.kt (GLB parser per shared/README), SvAsset (instance expansion), AssetStore, ThemeData
  render/   SvRenderer (engine, swapchain, materials, live puppet buffers, post chain, quality), AssetInstance
  game/     VillageWorld, Terrain (groundHeight / raycast), Player, CharacterModel, Cartoon (legacy eyes/feet/wings rig),
            Puppet (port of puppet.ts), Actor (port of actor.ts), Creatures (port of creatures.ts),
            Lift (port of lift.ts), Cutout (port of cutout.ts), Inflate, MagicQueue (port of magic.ts),
            Spawn (port of spawn.ts), VillageScene (frame loop + labels)
  net/      Models (wire types + Rig sanitizer), Api (OkHttp REST), Live (WebSocket), Prefs (tokens, recents, settings)
  ui/       Compose: AppRoot, HomeScreen, VillageScreen (HUD + sheets), VillageSession, SceneHost, DrawFlow, Theme
```

- Filament draws into a `SurfaceView`. Compose overlays the HUD, name tags and speech bubbles, which are positioned
  from projected positions each frame.
- The camera preview uses `PreviewView` in COMPATIBLE (TextureView) mode, so it doesn't fight the Filament surface.
- Quality tiers follow the web's touch-device tiers:
  - High: 1.35 DPR.
  - Medium (the default): 1.2 DPR.
  - Low: 1.0 DPR, no shadows, and fewer particles and creatures.
- Auto mode steps the tier down when frames average over 36ms, and back up after sustained frames under 19ms.

## Tests

`./gradlew test` runs JVM tests against the real exported assets:

- **ArchiveApiTest** checks authenticated pagination, upload and restore responses, separate active and archived deletion requests and conflict handling against a local HTTP fixture.
- **AdventureTest** covers the five guided routes in all six themes, ink at a page edge and best-time persistence.
- **GlbTest:** the GLB format, clay defaults, instance expansion, loading every exported asset, the character rig and
  the scarf.
- **GameMathTest:** terrain height against values computed from the web code, the ground raycast, the scarf colour,
  the projection and village codes.
- **ImageAlgoTest:** Otsu, a cutout of a synthetic photo, rejection of blank paper, and inflation.
- **PuppetLiftRigTest:** rig decoding and sanitization (missing/malformed fields), keying (`cutoutFromLifted`,
  `cutoutFromScribble`, `splitAnalysis`), puppet mesh building and CPU skinning (`undoVillageLight`, painted back,
  bones/weights, blink and jaw warps), and village helpers (`flatteringYaw`, `homeOf`, `Spawn`, `asPaper`, `cropSubject`).

## Known limitations

- Native postcards use the system share sheet. Public drawing cards are disabled.
- Per-village colour overrides in `ThemeSettings` (sky and ground colours) are not applied. The world is baked
  per theme preset in `shared/assets`, so only the preset is honoured.
- Tap picking uses a bounding sphere per creature, not a mesh raycast.
- Camera occlusion is approximate, so the camera can occasionally clip into a tree canopy.
- Greeting bubbles near the screen edge can be clipped.
- Release minification is off.
