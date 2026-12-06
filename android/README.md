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

The APK is written to `app/build/outputs/apk/debug/app-debug.apk`.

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

- **Home screen.** It has a slowly orbiting 3D village behind a card. You can continue to recent villages, create a
  village (name, theme and optional password), or join one by its code or invite link.
- **Village screen.**
  - The HUD is laid out like the mobile web app: the brand row, then pills for character, friends (♥), invite and
    settings.
  - Drag anywhere to steer (the joystick appears under your thumb), or tap the ground to walk there.
  - Tap a creature to meet it. Wave and Jump are in the dock.
- **Drawing.** The **Draw** button opens the camera (CameraX) or the photo picker.
  - The same cutout algorithm as the web finds the paper and cuts out the drawing.
  - Review lets you set the cutout strength, googly eyes, an optional Magic polish, a name and the artist.
  - The drawing is then uploaded and walks into the village.
- **Live updates.** A WebSocket (`/api/worlds/<code>/live`) shows other players as walking characters. New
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
  render/   SvRenderer (engine, swapchain, materials, post chain, quality), AssetInstance
  game/     VillageWorld, Terrain (groundHeight / raycast), Player, CharacterModel, Cartoon (eyes/feet/wings rig),
            Creatures (port of creatures.ts), Cutout (port of cutout.ts), Inflate, VillageScene (frame loop + labels)
  net/      Models (wire types), Api (OkHttp REST), Live (WebSocket), Prefs (tokens, recents, settings)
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

- **GlbTest:** the GLB format, clay defaults, instance expansion, loading every exported asset, the character rig and
  the scarf.
- **GameMathTest:** terrain height against values computed from the web code, the ground raycast, the scarf colour,
  the projection and village codes.
- **ImageAlgoTest:** Otsu, a cutout of a synthetic photo, rejection of blank paper, and inflation.

## Known limitations

- No audio (greeting chimes, music).
- No batch import (several drawings on one sheet), eraser, or share-card image.
- Per-village colour overrides in `ThemeSettings` (sky and ground colours) are not applied. The world is baked
  per theme preset in `shared/assets`, so only the preset is honoured.
- Tap picking uses a bounding sphere per creature, not a mesh raycast.
- Camera occlusion is approximate, so the camera can occasionally clip into a tree canopy.
- Name tags near the screen edge can be clipped.
- The release build is signed with the debug key and not minified.
