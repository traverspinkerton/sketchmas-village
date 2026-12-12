# Sketch Village

Sketch a friend on screen or photograph a paper drawing. Explore the village together as a penguin, bunny, bear, fox, cat or frog.

On the web, choose **New Village**, **Join Village**, or **Continue** to return to your last village. Tap **Draw!** to open the sketchpad. Choose ink and brush size, draw with a pointer or finger, then tap **Bring to life!** Undo works on strokes and on Clear. Camera access starts only when you choose **Camera**. **Pick photo** and drag-and-drop also work without camera access.

Create a named village with your choice of theme (**Christmas** by default, plus **Winter**, **Spring**, **Summer**, **Autumn**, or **Halloween**) and optional colour, weather, and password settings. To preview any preset theme on the fly, add `?theme=spring` (or `winter`, `summer`, `autumn`, `halloween`, `christmas`) to the URL.

## Playing on the web

- **Draw!** Fill a closed shape with a tap, undo or redo edits, and use **Customize** to name a friend, preview movement or add googly eyes. Walking is available when the sketch has legs. Tap a walking or hopping drawing to take it along for a short walk.
- **Star Trail** opens a map of the village. Select a star and choose **Walk there**, or find your own way. Walk, jump or wave at each stop to earn a star buddy. Finish all five to unlock timed runs. The map can put your companion to rest, bring it back or end a trial. Progress and best times stay in this browser for each village.
- **Play together** with **Menu → Invite**. Join with a QR code or link. Visitors appear on the map. Select a visitor to walk over, or tap **Meet here** to invite others. Web visitors can see each other wave, jump and greet drawings.
- **Postcard camera** captures the game world. Drag to frame the shot, zoom or strike a pose. Pick a border or save the plain picture. A grown-up can save the PNG or open the system share sheet on supported devices. The picture can include visible drawings and other characters. It leaves out the controls, room code and speech bubbles. Making a postcard does not publish a link.
- **Menu** has separate music and sound effect switches, plus Storybook, Diorama, Plush Clay and Classic rendering. These preferences are local to this browser. A style in the URL overrides the saved look.

## How it works

The web sketchpad extracts the original ink and estimates eyes, mouth and legs in the browser. It sends the finished cutout and motion data to the village through `POST /creations`. It skips the cloud vision and redrawing steps. Camera and uploaded photos follow the pipeline below.

```
 photo(s) ──► POST /look ──► POST /lift ──► lift.ts ──► puppet.ts + actor.ts ──► 3D world (three.js scene, drawn by Filament)
              what is it?    draw it alone,   cut out      body, bones, blinking       ▲
              who is it?     check, rig it    the figure                               │ WebSocket
                                                 │                                     │
                                                 └─► POST /creations ──► R2 + World Durable Object ──► everyone in the world
```

Take a photo or drop in up to 60. If recognition misses a drawing or the daily allowance runs out, **Try my original** can open a local preview of the detected ink before saving.

1. **Look** (`lookAtPhoto` in `worker/magic.ts`). A Workers AI vision model (`inkling-2-small`, backup `llama-4-scout`) finds the drawing in the photo, ignoring tape, walls and neighbouring sheets. It describes every part and colour, lists what is hidden, and picks a name, greeting, size and how it moves: `walker`, `hopper`, `flyer` (circles overhead), `vehicle` (drives the ring road) or `still`. Other characters on the same sheet come along as friends.
2. **Lift** (`liftDrawing` in `worker/magic.ts`). An image-editing model (`flux-2-klein-9b`, backup `flux-2-dev`) lifts the child's own drawing off the paper onto flat gray, without tape or shadows, and finishes covered parts in the same style. The vision model then compares it with the photo and scores how faithful it is. Below 7 out of 10 it says what is wrong and the picture is drawn again. The same check marks the eyes, mouth, arms, legs, wings, tail and loose bits: the **rig**.
3. **Cut out** (`src/lift.ts`). The browser removes the gray. If the lift is too different from the drawing, or the models are down, it cuts the original photo out instead (`src/cutout.ts`). Wild scribbles always keep the child's real strokes.
4. **Puppet** (`src/puppet.ts`, `src/actor.ts`). The figure is puffed into a soft body with bones from the rig, so it walks, waves, blinks with its own drawn eyes and moves its own mouth. Googly eyes are only added when a living thing has none. Drawings made before rigs existed still use `src/inflate.ts` and `src/cartoon.ts`.
   You can add the **artist's first name** ("Who drew it?"). It shows in the ♥ list, the drawing may thank the child by name, and the name is remembered on that device for next time. Everyone with the world's link can see it, so first names only.
5. **Shared villages**. Each village code (`/w/maple-street-a4k9`) is one SQLite-backed Durable Object storing its drawings, name, theme, and optional password hash. New drawings, settings updates, and other visitors' characters are pushed live over hibernatable WebSockets. Use **Menu → Invite** to scan a QR code on a phone: draw on the phone and the drawing pops up on the laptop. Use **Menu → Settings** to rename the village, change its theme, or manage its password.

AI work has daily caps per visitor, per village and overall (`worker/limits.ts`). Past them, `/look` and `/lift` answer 429 and the app says the magic is resting until tomorrow.

The native apps use the same flow. `POST /polish` stays for copies installed before that. Costs: [`docs/ai-costs.md`](./docs/ai-costs.md).

### Sharing

**Menu → Share** shares the village. To share one drawing, tap it and choose **Share**, or select **Share** in the ♥ list. The app draws a share card in the browser (the flat drawing next to its 3D self, plus its name and an invitation to make your own village) and can record a few seconds of video of it hopping. Phones get the system share sheet; elsewhere there's copy link, X, Facebook, WhatsApp, Reddit, email and image/video download (for Instagram and TikTok). No third-party scripts are loaded.

When you share, the card is uploaded to R2 and the link points at `/s/<world>/<id>` (a drawing) or `/w/<world>` (a village). The Worker injects Open Graph and Twitter tags into those pages so link previews show the card; villages without a card fall back to `public/og-default.png`. Someone opening a drawing's link is greeted by it, with buttons to visit the village or start their own. Only the drawing you chose becomes public, the artist's first name is left out unless you tick the box, and deleting a drawing removes its public card too.

**Password-protected villages** stay private: their `/w/` link gets the generic preview (no name, no card), there is no public village card, and uploading a share card needs the village's access token. You can still share a single drawing from a locked village; its `/s/` page shows only that drawing, and "Visit this village" asks for the password. "Make my own Sketch Village" opens the create-village screen (`/#create`). The village name on cards and previews always comes from the village's settings, never from the client.

See `worker/share.ts` and `src/share.ts`.

Click or tap the ground to walk around obstacles. Use WASD or arrow keys to walk, Shift to run, Space to jump, E to wave and M for the map. Drag to look and scroll to zoom. On touch screens, drag the left side to walk and the right side to look.

## Infrastructure (Alchemy)

Everything is declared in [`alchemy.run.ts`](./alchemy.run.ts):

- `Cloudflare.Website.Vite`: serves the Vite-built client as static assets and runs [`worker/index.ts`](./worker/index.ts) for `/api/*`.
- `Cloudflare.R2.Bucket("Drawings")`: stores the drawing cutouts.
- `Cloudflare.DurableObject("World")`: [`worker/world.ts`](./worker/world.ts) holds each world's creations and live presence.
- `Cloudflare.Workers.AI()`: looks at photos, lifts drawings off the paper and names them.

## Run it

```bash
pnpm install
pnpm dev            # alchemy dev → http://localhost:1337
```

Local dev runs workerd, the Durable Object and R2 on your machine. Workers AI always runs on Cloudflare, so until you connect a Cloudflare account, drawings are cut straight out of the photo and get friendly default names.

Phones only allow camera access over HTTPS, so test on a phone with the deployed URL, or use **Pick photo**.

### Checks

Use Node 24 or newer. The browser test creates a new village and a drawing on a running local server. It exercises direct sketches, navigation, rewards, two visitors and postcard export.

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install chromium
pnpm test:village
```

Set `VILLAGE_TEST_URL` to use another local port. The test needs the Worker and its storage bindings. A standalone Vite server only serves the client.

## Rendering (Filament)

The village is drawn by [Google Filament](https://github.com/google/filament) (WebAssembly + WebGL 2). three.js is still the scene graph, so world building, characters, creatures, animation and labels all live in three.js objects. Each frame, [`src/filament/bridge.ts`](./src/filament/bridge.ts) copies the visible scene into Filament. The look (clay/toon lighting, ground, sky, pond, particles, and the Storybook post chain of bloom, ACES, ink outlines, grading, paper grain, vignette and FXAA) is defined as Filament materials in [`filament/materials/`](./filament/materials). The native iOS (Metal) and Android (Vulkan/GLES) apps compile the same sources, so all platforms look the same.

Until December 2026 three.js rendered the village. [`docs/renderer-migration.md`](./docs/renderer-migration.md) explains the switch, gives before/after performance numbers, and shows how to find the old renderer in git (tag `threejs-renderer-final`).

After editing a `.mat` file, run `./scripts/build-filament.sh`. It downloads the pinned Filament release into `.filament/` on first run, compiles the materials into `public/filament/`, and copies the matching `filament.js`/`filament.wasm` there. `?stats` shows a small renderer badge with per-frame CPU time.

## Deploy

Live at **https://sketchmasvillage-website-prod-lgjnpndyjpwuhqkf.traversp.workers.dev** (stage `prod`).

**Every push to `main` deploys automatically.** [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml) installs dependencies, type-checks, then runs `alchemy deploy --stage prod`. It uses the repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. The token needs Workers Scripts, Workers R2 Storage, Workers AI and Secrets Store edit permissions. You can also start a deploy by hand from the Actions tab ("Run workflow").

Deploy state is kept in Cloudflare (`Cloudflare.state()`, a small `alchemy-state-store` Worker in your account), so CI and every laptop see the same deployment. To deploy from your own machine instead:

```bash
pnpm exec alchemy profile edit --add Cloudflare   # one-time: connect your Cloudflare account
pnpm deploy                                       # alchemy deploy --stage prod → prints the URL
```

To tear it down: `pnpm destroy`.

```bash
pnpm typecheck      # client + worker
```
