#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ $# -gt 1 || ( $# -eq 1 && "$1" != test ) ]]; then
  echo "Usage: crossytop/build.sh [test]" >&2
  exit 2
fi

out="$PWD/../dist/crossytop"
mkdir -p "$out"
work=$(mktemp -d "$out/build.XXXXXX")
trap 'rm -rf "$work"' EXIT
name="Multibots CrossyTop.app"
app="$work/$name/Contents"
mkdir -p "$app"/{MacOS,Helpers,Resources,Frameworks}
cp Info.plist "$app/"
cp ../build/icon.icns ../LICENSE WebRTC-LICENSE "$app/Resources/"
bun project.ts > "$work/App.swift"
cat features/*.swift >> "$work/App.swift"
flags=()
if [[ "${1:-}" == test ]]; then
  flags+=(-DSMOKE)
  if [[ "${SCREENSHOTS:-}" == 1 ]]; then flags+=(-DCROSSY_SCREENSHOTS); fi
  plutil -replace CFBundleIdentifier -string com.multibots.crossytop.smoke "$app/Info.plist"
  cat Smoke.swift >> "$work/App.swift"
fi

# Only the Mac slice of Jitsi's WebRTC is used. Check the cache on each build.
version=124.0.2
zip="$out/WebRTC-$version.zip"
verify_webrtc() {
  echo "a5fc15bd2547e9e282e3756885c76fe78a223082e0f6a767a03791ea525f0e2e  $1" | shasum -a 256 -c -
}
if [[ ! -f "$zip" ]] || ! verify_webrtc "$zip"; then
  curl -fsSL --retry 3 "https://github.com/jitsi/webrtc/releases/download/v$version/WebRTC.xcframework.zip" -o "$work/WebRTC.zip"
  verify_webrtc "$work/WebRTC.zip"
  mv "$work/WebRTC.zip" "$zip"
fi
mac=WebRTC.xcframework/macos-arm64_x86_64
unzip -q "$zip" "$mac/*" -d "$work"
mv "$work/$mac/WebRTC.framework" "$app/Frameworks/"
bun avatars.ts "$app/Resources/avatars"
bun build --compile bridge.ts --outfile "$app/Helpers/MultibotsBridge"
target="$(uname -m)-apple-macosx13.0"
xcrun swiftc -parse-as-library -target "$target" RenderBoard.swift features/BoardScene.swift \
  -o "$app/Helpers/RenderBoard"
xcrun swiftc ${flags[@]+"${flags[@]}"} -parse-as-library -target "$target" \
  -F "$app/Frameworks" -Xlinker -rpath -Xlinker @executable_path/../Frameworks \
  "$work/App.swift" -o "$app/MacOS/Multibots"
codesign -f -s - "$app/Helpers/MultibotsBridge"
codesign -f -s - "$app/Helpers/RenderBoard"
codesign -f -s - "$app/Frameworks/WebRTC.framework"
codesign -f -s - "$work/$name"
codesign --verify --deep --strict "$work/$name"

if [[ "${1:-}" == test ]]; then
  ./smoke.sh "$app/MacOS/Multibots" "$out"
else
  rm -rf "$out/$name"
  mv "$work/$name" "$out/"
  echo "$out/$name"
fi
