#!/usr/bin/env bash
# Compiles filament/materials/*.mat into public/filament/*.filamat for the
# WebGL build and copies the matching Filament web runtime next to them.
#
# The Filament tools are downloaded once into .filament/ (git-ignored).
# The runtime (filament.js/.wasm) and matc MUST come from the same release,
# otherwise Filament refuses to load the compiled materials.
#
#   ./scripts/build-filament.sh          # compile for web (opengl)
#
# Native targets later reuse the same .mat sources with
#   matc -a metal -p mobile   (iOS)      matc -a vulkan -a opengl -p mobile (Android)
set -euo pipefail

FILAMENT_VERSION="v1.81.1"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TOOLS="$ROOT/.filament/$FILAMENT_VERSION"
OUT="$ROOT/public/filament"
SRC="$ROOT/filament/materials"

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
mkdir -p "$OUT"
cp "$TOOLS/web/filament.js" "$TOOLS/web/filament.wasm" "$OUT/"

compile() { # <source.mat> <output name> [extra matc args...]
  local src="$1" name="$2"
  shift 2
  echo "  matc $(basename "$src") -> $name.filamat"
  "$MATC" -a opengl -p mobile "$@" -o "$OUT/$name.filamat" "$src"
}

echo "Compiling Filament materials ($FILAMENT_VERSION) ..."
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
echo "Done -> $OUT"
