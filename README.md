# Sketch Village

Draw something on paper, hold it up to your phone or laptop camera, and it comes to life in a cozy 3D village that you can walk around in as a little penguin.

Create a named village with your choice of theme (**Christmas** by default, plus **Winter**, **Spring**, **Summer**, **Autumn**, or **Halloween**) and optional colour, weather, and password settings. To preview any preset theme on the fly, add `?theme=spring` (or `winter`, `summer`, `autumn`, `halloween`, `christmas`) to the URL.

## How it works

```
 camera / photo ──► cutout.ts ──► inflate.ts ──► creatures.ts ──► 3D world (Three.js)
                     │                               ▲
                     ▼                               │ WebSocket
                POST /api/worlds/:id/creations ──► World Durable Object ──► everyone in the world
                     │
                     ├─► R2 (cutout PNG)
                     └─► Workers AI (names the drawing and picks how it moves)
```

1. **Cutout** (`src/cutout.ts`). The app models the paper's lighting with a quadratic fit to the photo's border and divides it out, so the paper turns white and crayon colours stand out. It scores every pixel's "inkiness" and picks a threshold automatically (Otsu). It then closes gaps in the outlines, fills enclosed areas so an outline-only snowman stays solid, keeps the main shapes and feathers the edge. A slider lets you adjust the result.
   If something that isn't part of the drawing gets picked up, like a thumb, a pencil or the table edge, turn on the **Eraser** and rub it out. There are three brush sizes and Undo (or ⌘/Ctrl+Z). Rub-outs are kept when you move the slider.
2. **Inflate** (`src/inflate.ts`). This turns the silhouette into a puffy plush-toy mesh. Height grows with the distance from the outline (an exact Euclidean distance transform), the outline is smoothed, and the drawing appears on both sides.
3. **Bring it to life**. The Worker stores the PNG in R2 and asks a Workers AI vision model (`llama-4-scout`) what the drawing is. The model returns a cute name, a greeting, a size, which way it faces, and how it moves: `walker`, `hopper`, `flyer` (circles overhead), `vehicle` (drives the ring road) or `still`. If the vision model is unavailable, a captioning model is tried next, and after that friendly defaults are used.
   You can add the **artist's first name** ("Who drew it?"). It shows under the drawing's name tag and in the ♥ list, the drawing may thank the child by name, and the name is remembered on that device for next time. Everyone with the world's link can see it, so first names only.
4. **Shared villages**. Each village code (`/w/maple-street-a4k9`) is one SQLite-backed Durable Object storing its drawings, name, theme, and optional password hash. New drawings, settings updates, and other visitors' penguins are pushed live over hibernatable WebSockets. Use **Invite** to scan a QR code on a phone: draw on the phone and the drawing pops up on the laptop. Use the gear icon to rename the village, change its theme, or manage its password.

Controls: WASD or arrow keys to walk, Shift to run, drag to look, scroll to zoom, Space to jump. On touch screens, drag the left side to walk and the right side to look. Tap a drawing to make it hop.

## Infrastructure (Alchemy)

Everything is declared in [`alchemy.run.ts`](./alchemy.run.ts):

- `Cloudflare.Website.Vite`: serves the Vite-built client as static assets and runs [`worker/index.ts`](./worker/index.ts) for `/api/*`.
- `Cloudflare.R2.Bucket("Drawings")`: stores the drawing cutouts.
- `Cloudflare.DurableObject("World")`: [`worker/world.ts`](./worker/world.ts) holds each world's creations and live presence.
- `Cloudflare.Workers.AI()`: names and classifies drawings.

## Run it

```bash
pnpm install
pnpm dev            # alchemy dev → http://localhost:1337
```

Local dev runs workerd, the Durable Object and R2 on your machine. Workers AI always runs on Cloudflare, so until you connect a Cloudflare account, drawings get friendly default names instead of AI-chosen ones.

Phones only allow camera access over HTTPS, so test on a phone with the deployed URL, or use **Choose a photo**.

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
