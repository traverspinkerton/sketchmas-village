import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import type { World } from "./worker/world.ts";

/** R2 bucket holding every drawing cutout (transparent PNGs). */
export const Drawings = Cloudflare.R2.Bucket("Drawings", { forceDestroy: true });

/**
 * One Worker serves the Vite-built Three.js client as static assets and
 * runs `worker/index.ts` for `/api/*` (and the HTML pages that need link-preview meta):
 *  - WORLD:              SQLite Durable Object per world code (creations + live WebSocket presence)
 *  - DRAWINGS:           R2 bucket of cutout PNGs
 *  - AI:                 Workers AI vision model that names each drawing and picks how it moves
 *  - OPENROUTER_API_KEY: Secret key for OpenRouter Decisions content moderation (`google/gemini-decision-2`)
 */
export class Website extends Cloudflare.Website.Vite<Website>()("Website", {
  main: "./worker/index.ts",
  // https://sketchvillage.app is the canonical address; www redirects to it.
  // The workers.dev URL stays enabled so app builds that still call it keep working.
  domain: {
    name: "sketchvillage.app",
    redirects: ["www.sketchvillage.app"],
  },
  assets: {
    // "/", "/s/*", "/w/*": the Worker injects Open Graph meta for link previews (worker/share.ts).
    runWorkerFirst: ["/api/*", "/", "/s/*", "/w/*"],
    notFoundHandling: "single-page-application",
  },
  env: {
    DRAWINGS: Drawings,
    WORLD: Cloudflare.DurableObject<World>("World"),
    AI: Cloudflare.Workers.AI(),
    OPENROUTER_API_KEY: Config.String("OPENROUTER_API_KEY").pipe(Config.withDefault("")),
  },
}) {}

export type Env = Cloudflare.InferEnv<typeof Website>;

// Keep the stack id "SketchmasVillage" (and resource ids above) unchanged even
// though the game is named Sketch Village: renaming them would cause Alchemy to
// create a new Cloudflare deployment with a different URL and orphan the existing one.
export default Alchemy.Stack(
  "SketchmasVillage",
  {
    providers: Cloudflare.providers(),
    // Deploy state lives in a Cloudflare-hosted state store so CI (GitHub
    // Actions) and any machine see the same deployment.
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const website = yield* Website;
    return { url: website.url.as<string>() };
  }),
);
