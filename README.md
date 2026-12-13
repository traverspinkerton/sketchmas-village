<div align="center">

# ⭐ Sketch Village

**Draw on screen or on paper. Watch it come to life.**

Hold a drawing up to your phone or laptop camera and it hops out of the page into a cozy 3D village you can walk around in, together with friends and family.

**[Website](https://sketchvillage.app)** · [How it works](#how-it-works) · [Run it locally](#run-it-locally) · [iOS](./ios) · [Android](./android)

<img src="public/og-default.png" alt="A paper drawing of a star becoming a 3D character" width="720">

</div>

---

## What is it?

Sketch Village is a drawing toy for kids and the grown-ups around them. A child draws a creature, a house, a car, anything, on a sheet of paper. You snap a photo, and a little later the drawing steps out of the paper as a soft, puppet-like 3D character that walks, hops, flies or drives around a shared village. It keeps the child's own strokes, blinks with its own drawn eyes, and says hello.

<p align="center">
  <img src="android/docs/screenshots/draw-review.png" alt="Reviewing a drawing before bringing it to life" width="220">
  &nbsp;
  <img src="ios/docs/screenshots/web-village-christmas.png" alt="Walking around a Christmas village" width="220">
  &nbsp;
  <img src="android/docs/screenshots/web-sees-android-visitor.png" alt="Visitors and drawings in a shared village" width="220">
</p>

- **Draw on real paper.** No drawing app needed: use crayons, markers, whatever is to hand. Drop in up to 60 photos at once.
- **It really comes alive.** Each drawing gets a name, a greeting, a size and a way of moving (walker, hopper, flyer, vehicle or still). Friends drawn on the same sheet come along too.
- **Shared villages.** Guests need a village code or invitation link and a password. The creating device controls settings and deletion. Changing the password disconnects guests.
- **Six seasons.** Christmas, Winter, Spring, Summer, Autumn and Halloween.
- **Family postcards.** A grown-up can export a picture. Public sharing links are disabled.

- **Web, iOS and Android.** All three use the same renderer and materials, so they look the same everywhere.

### Prelaunch builds

The public build (`pnpm build`) contains the [landing page](launch.html). Run `pnpm dev` for the development game and visit `/launch.html` for the marketing preview. `pnpm build:game` creates a separate local game build in `dist-game`. Keep that build private until mobile-created accounts can authorize browser sessions. The Worker still serves native API requests.

**Migration warning** — Review [the launch plan](docs/launch-plan.md) before merging to main or deploying. Existing villages have no owner credential and need a recovery plan. Clearing local data loses the new owner credential.

### Playing on the web in development

Choose **New Village**, **Join Village** or **Continue**. Explore as a penguin, bunny, bear, fox, cat or frog. Tap **Draw!** to sketch with a finger or pointer. Choose **Bring to life!** when you’re ready. For paper drawings, use **Camera**, **Pick photo** or drag and drop a photo.

- **Draw!** Fill a closed shape with a tap, undo or redo edits, and use **Customize** to name a friend, preview movement or add googly eyes. Walking is available when the sketch has legs. Tap a walking or hopping drawing to take it along for a short walk.
- **Star Trail** opens a map of the village. Select a star and choose **Walk there**, or find your own way. Walk, jump or wave at each stop to earn a star buddy. Finish all five to unlock timed runs. The map can put your companion to rest, bring it back or end a trial. Progress and best times stay in this browser for each village.
- **Play together** with **Menu → Invite**. Join with a QR code or link. Visitors appear on the map. Select a visitor to walk over, or tap **Meet here** to invite others. Web visitors can see each other wave, jump and greet drawings.
- **Postcard camera** captures the game world. Drag to frame the shot, zoom or strike a pose. Pick a border or save the plain picture. A grown-up can save the PNG or open the system share sheet on supported devices. The picture can include visible drawings and other characters. It leaves out the controls, room code and speech bubbles. Making a postcard does not publish a link.
- **Menu** has separate music and sound effect switches, plus Storybook, Diorama, Plush Clay and Classic rendering. These preferences are local to this browser. A style in the URL overrides the saved look.

| | Keyboard and mouse | Touch |
|---|---|---|
| Walk | WASD or arrow keys (Shift to run) | Drag on the left side |
| Look | Drag | Drag on the right side |
| Jump | Space | Jump button |
| Zoom | Scroll | Pinch |
| Make a drawing hop | Click it | Tap it |

Tip: add `?theme=spring` (or `winter`, `summer`, `autumn`, `halloween`, `christmas`) to any URL to preview a season.

## How it works

The web sketchpad extracts the original ink and estimates eyes, mouth and legs in the browser. It sends the finished cutout and motion data to the village through `POST /creations`. It skips the cloud vision and redrawing steps. Camera and uploaded photos follow the pipeline below.

```
 photo(s) ──► POST /look ──► POST /lift ──► lift.ts ──► puppet.ts + actor.ts ──► 3D world (three.js scene, drawn by Filament)
              what is it?    draw it alone,   cut out      body, bones, blinking       ▲
              who is it?     check, rig it    the figure                               │ WebSocket
                                                 │                                     │
                                                 └─► POST /creations ──► R2 + World Durable Object ──► everyone in the world
```

1. **Look** (`lookAtPhoto` in [`worker/magic.ts`](./worker/magic.ts)). A Workers AI vision model finds the drawing in the photo, ignoring tape, walls and neighbouring sheets. It describes the drawing and picks a name, greeting, size and movement style.
2. **Lift** (`liftDrawing`). An image-editing model lifts the child's own drawing off the paper and finishes any covered parts in the same style. The vision model checks it against the photo and tries again if it isn't faithful enough. The same check marks the eyes, mouth, arms, legs, wings and tail, which become the **rig**.
3. **Cut out** ([`src/lift.ts`](./src/lift.ts)). The browser removes the background. If the lift drifted too far, or the AI is unavailable, it cuts the original photo out instead ([`src/cutout.ts`](./src/cutout.ts)), so it always works.
4. **Puppet** ([`src/puppet.ts`](./src/puppet.ts), [`src/actor.ts`](./src/actor.ts)). The figure is puffed into a soft body with bones from the rig, so it can walk, wave, blink and talk.
5. **Share** ([`worker/world.ts`](./worker/world.ts)). Each village is a SQLite-backed Durable Object holding its drawings and settings. Updates and visitors are pushed live over WebSockets.

AI usage has daily caps per visitor, per village and overall ([`worker/limits.ts`](./worker/limits.ts)). See [`docs/ai-costs.md`](./docs/ai-costs.md) for what a drawing costs (about 3 cents).

## Tech stack

| Layer | What |
|---|---|
| Client | TypeScript, Vite, [three.js](https://threejs.org) as the scene graph |
| Renderer | [Google Filament](https://github.com/google/filament) (WebAssembly + WebGL 2 on the web, Metal on iOS, Vulkan/GLES on Android) |
| Backend | One Cloudflare Worker, Durable Objects (SQLite), R2, Workers AI |
| Infrastructure | [Alchemy](https://alchemy.run), declared in [`alchemy.run.ts`](./alchemy.run.ts) |
| Native apps | SwiftUI ([`ios/`](./ios)), Kotlin + Jetpack Compose ([`android/`](./android)) |

## Run it locally

You need [Node.js](https://nodejs.org) 24+ and [pnpm](https://pnpm.io).

```bash
git clone https://github.com/traverspinkerton/sketchmas-village.git
cd sketchmas-village
pnpm install
pnpm dev            # → http://localhost:1337
```

Local dev runs the Worker, Durable Object and R2 storage on your machine. **No Cloudflare account is needed to start.** Workers AI only runs on Cloudflare, so without an account drawings are cut straight out of the photo and get friendly default names. To turn on the full AI magic, connect an account:

```bash
pnpm exec alchemy profile edit --add Cloudflare
```

Phones only allow camera access over HTTPS. To test on a phone, deploy (below) or use **Pick photo**.

Other useful commands:

```bash
pnpm typecheck                  # type-check client + worker
./scripts/build-filament.sh     # recompile filament/materials/*.mat after editing them
```

Add `?stats` to the URL for a small renderer badge with per-frame CPU time.

### Checks

Use Node 24 or newer. The browser test creates a new village and a drawing on a running local server. It exercises direct sketches, navigation, rewards, two visitors and postcard export.

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install chromium
pnpm test:homepage
pnpm test:village
```

Set `VILLAGE_TEST_URL` to use another local port. The test needs the Worker and its storage bindings. A standalone Vite server only serves the client.

## Deploy your own

Sketch Village runs entirely on Cloudflare. Before deploying, open [`alchemy.run.ts`](./alchemy.run.ts) and change `domain` to a domain in your own Cloudflare account, or delete it to use the free `workers.dev` URL Cloudflare gives you.

```bash
pnpm exec alchemy profile edit --add Cloudflare   # one-time: connect your account
pnpm deploy                                       # prints your URL
pnpm destroy                                      # tear it all down
```

To deploy from GitHub Actions instead, [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml) deploys every push to `main`. Add two repository secrets: `CLOUDFLARE_API_TOKEN` (with Workers Scripts, Workers R2 Storage, Workers AI and Secrets Store edit permissions, plus Zone Read, DNS Edit, Workers Routes Edit and Dynamic Redirect Edit if you use a custom domain) and `CLOUDFLARE_ACCOUNT_ID`. Deploy state is stored in your Cloudflare account, so CI and laptops share one deployment.

## Project layout

```
src/                 Web client: world, characters, drawing flow, sharing, UI
  filament/          Bridge that copies the three.js scene into Filament each frame
worker/              Cloudflare Worker: API, AI "magic", village Durable Object, link previews
filament/materials/  Shared material sources (clay, sky, pond, post-processing)
public/              Static assets, including compiled Filament materials and wasm
shared/              Baked village, characters and themes used by the native apps
ios/                 Native iOS app (SwiftUI + Filament on Metal)
android/             Native Android app (Kotlin + Filament on Vulkan/GLES)
docs/                Design notes: AI costs, renderer migration
```

## Learn more

- [`docs/renderer-migration.md`](./docs/renderer-migration.md): why the renderer moved from three.js to Filament, with before/after numbers. The old renderer is tagged `threejs-renderer-final`.
- [`docs/ai-costs.md`](./docs/ai-costs.md): cost per drawing and per AI call.
- [`ios/README.md`](./ios/README.md) and [`android/README.md`](./android/README.md): building the native apps.
- [`shared/README.md`](./shared/README.md): how the shared assets are exported.

### Sharing and privacy details

Invitation previews are generic. The API checks access to artwork and restricts settings and removal to the creator. A village displays up to 150 drawings. When another arrives, the longest-active drawing moves to **Friends → Saved drawings**. The owner can restore it or delete it after a grown-up check. Guests can see active drawings only. Review [the parent drafts](docs/parents/README.md) for remaining prelaunch work.

## Credits

The [Fredoka](https://fonts.google.com/specimen/Fredoka) font is used under the [SIL Open Font License](./android/licenses/Fredoka-OFL.txt).

## License

[MIT](./LICENSE). Have fun with it!
