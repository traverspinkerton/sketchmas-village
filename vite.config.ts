import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

/**
 * Dev-only: lets `/?exportAssets` (src/filament/export-assets.ts) write the
 * native apps' shared scene assets into shared/assets/.
 */
function nativeAssetExport(): Plugin {
  const root = resolve(import.meta.dirname, "shared/assets");
  return {
    name: "sv-native-asset-export",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__sv-export/", (req, res) => {
        const rel = normalize(decodeURIComponent((req.url ?? "").split("?")[0]!)).replace(/^[/\\]+/, "");
        const target = join(root, rel);
        if (req.method !== "POST" || !rel || rel.startsWith("..") || !target.startsWith(root)) {
          res.statusCode = 400;
          res.end("bad export path");
          return;
        }
        const parts: Buffer[] = [];
        req.on("data", (c: Buffer) => parts.push(c));
        req.on("end", () => {
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, Buffer.concat(parts));
          res.end("ok");
        });
      });
    },
  };
}

/**
 * The live village renders with Filament (never Three.js' WebGLRenderer); only
 * lazy-loaded `src/sharecard.ts` uses `THREE.WebGLRenderer`. Pointing all other
 * `three` imports at `three.core.js` keeps `WebGLRenderer` and all Three.js
 * GLSL shader chunks (~350 KB) out of the initial bundle while sharing the
 * exact same Three.js class instances with `sharecard.ts`.
 */
function threeCoreSplit(): Plugin {
  const corePath = resolve(import.meta.dirname, "node_modules/three/build/three.core.js");
  return {
    name: "sv-three-core-split",
    enforce: "pre",
    resolveId(source, importer) {
      if (source !== "three" || !importer) return null;
      // The full build by path: the dev server's pre-bundled "three" would be the core one, without WebGLRenderer.
      if (importer.replace(/\\/g, "/").endsWith("/src/sharecard.ts")) return corePath.replace("three.core.js", "three.module.js");
      return corePath;
    },
  };
}

export default defineConfig({
  plugins: [
    threeCoreSplit(), nativeAssetExport(),
    // Until mobile accounts can authorize browser sessions, ship only the public
    // landing page. Never put the playable SPA in the public site's fallback.
    {
      name: "sv-prelaunch",
      apply: (_config, env) => env.command === "build" && env.mode !== "game",
      transformIndexHtml: {
        order: "pre",
        handler: () => readFileSync(resolve(import.meta.dirname, "launch.html"), "utf8"),
      },
    },
  ],
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 1200,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "three",
              test: /node_modules[\\/]three[\\/](build[\\/]three\.core\.js|examples[\\/])/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
});
