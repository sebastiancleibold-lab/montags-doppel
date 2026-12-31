#!/bin/bash
# Baut Durchblick.app für Intel und Apple Silicon. Braucht nur die Xcode Command Line Tools.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf build; APP=build/Durchblick.app
mkdir -p $APP/Contents/MacOS $APP/Contents/Resources
pids=()
for a in arm64 x86_64; do
  swiftc -O -swift-version 5 -target $a-apple-macos11.0 -o build/d-$a Sources/*.swift & pids+=($!)
done
for p in "${pids[@]}"; do wait "$p"; done
lipo -create build/d-arm64 build/d-x86_64 -output $APP/Contents/MacOS/Durchblick
cp Info.plist $APP/Contents/
[ -f icon.png ] && { mkdir build/AppIcon.iconset
  for s in 16 32 128 256 512; do
    sips -z $s $s icon.png --out build/AppIcon.iconset/icon_${s}x$s.png >/dev/null
    sips -z $((s*2)) $((s*2)) icon.png --out build/AppIcon.iconset/icon_${s}x$s@2x.png >/dev/null
  done; iconutil -c icns build/AppIcon.iconset -o $APP/Contents/Resources/AppIcon.icns; }
codesign --force -s - $APP
ditto -c -k --keepParent $APP build/Durchblick.zip
ls -la build
