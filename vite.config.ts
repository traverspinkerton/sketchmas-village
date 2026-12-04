import { mkdirSync, writeFileSync } from "node:fs";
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

export default defineConfig({
  plugins: [nativeAssetExport()],
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 1200,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "three",
              test: /node_modules[\\/]three[\\/]/,
              priority: 20,
            },
          ],
        },
      },
    },
  },
});
