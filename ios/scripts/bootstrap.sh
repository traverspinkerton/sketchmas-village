#!/usr/bin/env bash
# Downloads the Filament iOS SDK (must match the version the shared .filamat files
# were compiled with: see shared/assets/manifest.json "filamentVersion") into
# ios/vendor/filament, then generates the Xcode project with XcodeGen.
set -euo pipefail

FILAMENT_VERSION="v1.81.1"
HERE="$(cd "$(dirname "$0")/.." && pwd)"
VENDOR="$HERE/vendor"
DEST="$VENDOR/filament"
URL="https://github.com/google/filament/releases/download/${FILAMENT_VERSION}/filament-${FILAMENT_VERSION}-ios.tgz"

if [[ -f "$DEST/.version" && "$(cat "$DEST/.version")" == "$FILAMENT_VERSION" ]]; then
  echo "Filament $FILAMENT_VERSION already present in $DEST"
else
  echo "Downloading Filament $FILAMENT_VERSION for iOS…"
  rm -rf "$DEST" "$VENDOR/tmp"
  mkdir -p "$VENDOR/tmp"
  curl -fL --retry 3 -o "$VENDOR/tmp/filament-ios.tgz" "$URL"
  tar -xzf "$VENDOR/tmp/filament-ios.tgz" -C "$VENDOR/tmp"
  # The archive unpacks to filament/{include,lib/universal|arm64...}
  SRC="$(find "$VENDOR/tmp" -maxdepth 2 -type d -name include -print -quit | xargs dirname)"
  mv "$SRC" "$DEST"
  rm -rf "$VENDOR/tmp"
  echo "$FILAMENT_VERSION" > "$DEST/.version"
fi

# Sanity check: the shared materials must have been compiled by the same version.
MANIFEST="$HERE/../shared/assets/manifest.json"
if [[ -f "$MANIFEST" ]] && ! grep -q "\"filamentVersion\": \"$FILAMENT_VERSION\"" "$MANIFEST"; then
  echo "warning: shared/assets/manifest.json was exported for a different Filament version" >&2
fi

if command -v xcodegen >/dev/null 2>&1; then
  (cd "$HERE" && xcodegen generate --quiet)
  echo "Generated $HERE/SketchVillage.xcodeproj"
else
  echo "xcodegen not found: brew install xcodegen, then run 'xcodegen generate' in ios/" >&2
fi
