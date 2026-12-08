#!/usr/bin/env bash
# Compiles filament/materials/*.mat for every app from the same sources:
#
#   web      -> public/filament/*.filamat (+ filament.js/.wasm runtime)   matc -a opengl
#   ios      -> shared/materials/ios/*.filamat                              matc -a metal
#   android  -> shared/materials/android/*.filamat                          matc -a vulkan -a opengl
#
# The Filament tools are downloaded once into .filament/ (git-ignored).
# The runtime and matc MUST come from the same release (FILAMENT_VERSION),
# otherwise Filament refuses to load the compiled materials. Native apps must
# link the same Filament version.
#
#   ./scripts/build-filament.sh            # all targets
#   ./scripts/build-filament.sh ios        # one target (web | ios | android)
set -euo pipefail

FILAMENT_VERSION="v1.81.1"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TOOLS="$ROOT/.filament/$FILAMENT_VERSION"
SRC="$ROOT/filament/materials"
TARGETS=("$@")
[ ${#TARGETS[@]} -eq 0 ] && TARGETS=(web ios android)

case "$(uname -s)" in
  Darwin) HOST_PKG="filament-$FILAMENT_VERSION-mac.tgz" ;;
  Linux) HOST_PKG="filament-$FILAMENT_VERSION-linux.tgz" ;;
  *) echo "Unsupported host OS for matc: $(uname -s)" >&2; exit 1 ;;
esac
WEB_PKG="filament-$FILAMENT_VERSION-web.tgz"
BASE_URL="https://github.com/google/filament/releases/download/$FILAMENT_VERSION"

mkdir -p "$TOOLS"
if [ ! -x "$TOOLS/host/filament/bin/matc" ]; then
  echo "Downloading $HOST_PKG ..."
  mkdir -p "$TOOLS/host"
  curl -fsSL "$BASE_URL/$HOST_PKG" | tar -xz -C "$TOOLS/host"
fi
if [ ! -f "$TOOLS/web/filament.wasm" ]; then
  echo "Downloading $WEB_PKG ..."
  mkdir -p "$TOOLS/web"
  curl -fsSL "$BASE_URL/$WEB_PKG" | tar -xz -C "$TOOLS/web"
  # The web archive nests its files one level down on some releases.
  if [ ! -f "$TOOLS/web/filament.wasm" ]; then
    find "$TOOLS/web" -name 'filament.*' -exec mv {} "$TOOLS/web/" \;
  fi
fi

MATC="$TOOLS/host/filament/bin/matc"

build_target() { # <web|ios|android>
  local target="$1" out api
  case "$target" in
    web) out="$ROOT/public/filament"; api=(-a opengl) ;;
    ios) out="$ROOT/shared/materials/ios"; api=(-a metal) ;;
    android) out="$ROOT/shared/materials/android"; api=(-a vulkan -a opengl) ;;
    *) echo "Unknown target: $target (web | ios | android)" >&2; exit 1 ;;
  esac
  mkdir -p "$out"
  [ "$target" = web ] && cp "$TOOLS/web/filament.js" "$TOOLS/web/filament.wasm" "$out/"

  local pids=()
  compile() { # <source.mat> <output name> [extra matc args...]
    local src="$1" name="$2"
    shift 2
    echo "  [$target] matc $(basename "$src") -> $name.filamat"
    "$MATC" "${api[@]}" -p mobile -S "$@" -o "$out/$name.filamat" "$src" &
    pids+=($!)
  }

  compile "$SRC/sv_clay.mat" sv_clay
  compile "$SRC/sv_unlit.mat" sv_unlit_opaque -TBLENDING=opaque
  compile "$SRC/sv_unlit.mat" sv_unlit_transparent -TBLENDING=transparent
  compile "$SRC/sv_unlit.mat" sv_unlit_add -TBLENDING=add
  compile "$SRC/sv_billboard.mat" sv_billboard_transparent -TBLENDING=transparent
  compile "$SRC/sv_billboard.mat" sv_billboard_add -TBLENDING=add
  compile "$SRC/sv_sky.mat" sv_sky
  compile "$SRC/sv_pond.mat" sv_pond
  compile "$SRC/sv_post_bloom.mat" sv_post_bloom
  compile "$SRC/sv_post_final.mat" sv_post_final
  compile "$SRC/sv_post_fxaa.mat" sv_post_fxaa
  for pid in "${pids[@]}"; do wait "$pid"; done
  echo "Done -> $out"
}

echo "Compiling Filament materials ($FILAMENT_VERSION) ..."
for t in "${TARGETS[@]}"; do build_target "$t"; done
