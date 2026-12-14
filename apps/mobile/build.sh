#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."

API_BASE="${API_BASE:-http://127.0.0.1:8080}"
OUT="apps/mobile/build/Tezis.app"
SDK="$(xcrun --sdk iphonesimulator --show-sdk-path)"
TARGET="arm64-apple-ios17.0-simulator"

node packages/contracts/scripts/generate.mjs

rm -rf "$OUT"
mkdir -p "$OUT"
sed "s|__API_BASE__|$API_BASE|" apps/mobile/Info.plist > "$OUT/Info.plist"

xcrun --sdk iphonesimulator swiftc \
  -target "$TARGET" \
  -sdk "$SDK" \
  -parse-as-library \
  -O \
  apps/mobile/Tezis/*.swift \
  -o "$OUT/Tezis"

chmod +x "$OUT/Tezis"
codesign --force --sign - "$OUT" >/dev/null 2>&1 || true

echo "Собрано: $OUT"
echo "API: $API_BASE"
