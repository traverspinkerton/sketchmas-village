/**
 * Loads Google's Filament renderer (WebAssembly build) from /filament/ and the
 * pre-compiled Sketch Village materials. Everything here is fetched lazily,
 * only when the page runs with `?renderer=filament`.
 *
 * Runtime + materials are produced by `scripts/build-filament.sh`.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type FilamentNS = any;

export const MATERIAL_NAMES = [
  "sv_clay",
  "sv_unlit_opaque",
  "sv_unlit_transparent",
  "sv_unlit_add",
  "sv_billboard_transparent",
  "sv_billboard_add",
  "sv_sky",
  "sv_pond",
  "sv_post_bloom",
  "sv_post_final",
  "sv_post_fxaa",
] as const;
export type MaterialName = (typeof MATERIAL_NAMES)[number];

export const materialUrl = (name: MaterialName) => `/filament/${name}.filamat`;

let loading: Promise<FilamentNS> | null = null;

export function loadFilament(): Promise<FilamentNS> {
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const fail = (err: Error) => {
      loading = null;
      reject(err);
    };
    const script = document.createElement("script");
    script.src = "/filament/filament.js";
    script.async = true;
    script.onerror = () => fail(new Error("Could not load /filament/filament.js (run scripts/build-filament.sh)."));
    script.onload = () => {
      const w = window as unknown as { Filament: FilamentNS };
      const F = w.Filament;
      if (!F || typeof F.init !== "function") {
        fail(new Error("Filament runtime did not initialise."));
        return;
      }
      // Emscripten looks for filament.wasm next to the script.
      F.init(
        MATERIAL_NAMES.map(materialUrl),
        () => resolve((window as unknown as { Filament: FilamentNS }).Filament),
      );
    };
    document.head.appendChild(script);
  });
  return loading;
}
