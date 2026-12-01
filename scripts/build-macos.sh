#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
version=$(/usr/bin/plutil -extract version raw -o - "$root/package.json")
out="$root/outputs"
mkdir -p "$out"
stage=$(mktemp -d "$out/.ergo-mac-build.XXXXXX")
trap 'rm -rf "$stage"' EXIT
trap 'exit 1' HUP INT TERM
app="$stage/Ergo Proxy.app"
contents="$app/Contents"
bridge="$contents/Resources/bridge"
src="$root/scripts/macos"
executable="$contents/MacOS/ErgoProxy"
archive="ergo-proxy-$version-macos.zip"

mkdir -p "$contents/MacOS" "$bridge"
node "$root/scripts/build-preview.mjs"
cp "$root/outputs/ergo-proxy-preview.html" "$contents/Resources/Preview.html"
/usr/bin/xcrun clang -Os -fobjc-arc -mmacosx-version-min=11.0 -arch x86_64 -arch arm64 \
    -Wall -Wextra "$src/launcher.m" -framework AppKit -o "$executable"
/usr/bin/xcrun clang -Os -fobjc-arc -Wall -Wextra "$src/test-addresses.m" -framework AppKit -o "$stage/test-addresses"
"$stage/test-addresses"
/usr/bin/xcrun clang -Os -Wall -Wextra "$src/make-icon.c" -framework CoreGraphics -framework ImageIO \
    -framework CoreFoundation -o "$stage/make-icon"
"$stage/make-icon" "$contents/Resources/ErgoProxy.icns"

cat > "$contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key><string>ErgoProxy</string>
    <key>CFBundleName</key><string>Ergo Proxy</string>
    <key>CFBundleDisplayName</key><string>Ergo Proxy</string>
    <key>CFBundleIdentifier</key><string>dev.ergoproxy.launcher</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleVersion</key><string>$version</string>
    <key>CFBundleShortVersionString</key><string>$version</string>
    <key>CFBundleIconFile</key><string>ErgoProxy.icns</string>
    <key>LSMinimumSystemVersion</key><string>11.0</string>
    <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
install -m 755 "$root/Start Ergo Proxy.command" "$bridge/Start Ergo Proxy.command"
cp "$root/package.json" "$root/"*.mjs "$bridge/"
cp -R "$root/public" "$bridge/public"
/usr/bin/plutil -lint "$contents/Info.plist"
/usr/bin/codesign --force --sign - --timestamp=none "$app"
/usr/bin/ditto -c -k --norsrc --noextattr --keepParent "$app" "$stage/$archive"

# Verify the actual extracted archive, including both CPU slices and executable modes.
/usr/bin/ditto -x -k "$stage/$archive" "$stage/verify"
copy="$stage/verify/Ergo Proxy.app"
/usr/bin/codesign --verify --strict --all-architectures "$copy"
/usr/bin/lipo "$copy/Contents/MacOS/ErgoProxy" -verify_arch x86_64 arm64
"$copy/Contents/MacOS/ErgoProxy" --check-installation
mv "$stage/$archive" "$out/$archive"
printf 'Built and verified %s\n' "$out/$archive"
