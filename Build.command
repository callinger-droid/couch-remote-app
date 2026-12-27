#!/bin/zsh
# Double-click this file to build (or update) "Couch Remote.app" in this folder.
# It also turns this folder into a git repository the first time it runs.

cd "$(dirname "$0")" || exit 1
APP="Couch Remote.app"
BUNDLE_ID="com.couchremote.mac"
mkdir -p build

finish() {
  echo ""
  if [ -t 0 ]; then read -r "?Press Return to close this window."; fi
  exit "$1"
}

echo "Building Couch Remote"
echo "====================="

# --- 1. Node.js (runs the server inside the app) -----------------------------
[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
NODE="$(command -v node 2>/dev/null)"
if [ -z "$NODE" ]; then
  echo "Node.js was not found. Install it from https://nodejs.org and run this again."
  finish 1
fi
echo "Node.js: $NODE ($("$NODE" --version))"

# --- 2. The menu bar app (only rebuilt when app/main.swift changes) ----------
# A rebuild changes the app's signature, and macOS then asks for Accessibility again.
HASH="$(shasum -a 256 app/main.swift | cut -d' ' -f1)"
REBUILT=0
if [ ! -x "$APP/Contents/MacOS/CouchRemote" ] || [ "$(cat build/swift-hash 2>/dev/null)" != "$HASH" ]; then
  if ! command -v swiftc >/dev/null 2>&1; then
    echo "The Swift compiler is missing. Run this in Terminal, then build again:"
    echo "  xcode-select --install"
    finish 1
  fi
  echo "Compiling the app (about 30 seconds)..."
  swiftc -O -swift-version 5 app/main.swift -o build/CouchRemote > build/build.log 2>&1
  RC=$?
  cat build/build.log
  if [ $RC -ne 0 ]; then
    echo ""
    echo "The build failed. The messages above are saved in build/build.log."
    finish 1
  fi
  REBUILT=1
else
  echo "App code unchanged, keeping the existing build."
fi

# --- 3. Put the app together --------------------------------------------------
# Stop a running copy first so its files can be replaced safely.
pkill -x CouchRemote >/dev/null 2>&1 && sleep 1

mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
if [ $REBUILT -eq 1 ]; then
  cp build/CouchRemote "$APP/Contents/MacOS/CouchRemote.new" \
    && mv -f "$APP/Contents/MacOS/CouchRemote.new" "$APP/Contents/MacOS/CouchRemote"
  echo "$HASH" > build/swift-hash
fi
cp app/Info.plist "$APP/Contents/Info.plist"
rm -rf "$APP/Contents/Resources/server"
cp -R server "$APP/Contents/Resources/server"
rm -rf "$APP/Contents/Resources/server/.data"
echo "$NODE" > "$APP/Contents/Resources/node-path"

# App icon (skipped quietly if the tools are missing)
if command -v sips >/dev/null 2>&1 && command -v iconutil >/dev/null 2>&1; then
  ICONSET="build/AppIcon.iconset"
  rm -rf "$ICONSET" && mkdir -p "$ICONSET"
  for S in 16 32 128 256 512; do
    D=$((S * 2))
    sips -z $S $S app/icon-1024.png --out "$ICONSET/icon_${S}x${S}.png" >/dev/null 2>&1
    sips -z $D $D app/icon-1024.png --out "$ICONSET/icon_${S}x${S}@2x.png" >/dev/null 2>&1
  done
  iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns" >/dev/null 2>&1
fi
touch "$APP"

# A rebuilt app is a "new" app to macOS: clear the old Accessibility entry so it asks cleanly.
if [ $REBUILT -eq 1 ]; then
  tccutil reset Accessibility "$BUNDLE_ID" >/dev/null 2>&1
fi

# --- 4. Git (first run only) --------------------------------------------------
if command -v git >/dev/null 2>&1 && [ ! -d .git ]; then
  if git init -q -b main . && git add -A && git commit -q -m "Couch Remote menu bar app: first version"; then
    echo "Git: repository created with a first commit."
  else
    echo "Git: repository created, but the first commit did not go through."
    echo "     Run 'git add -A && git commit' here once git knows your name and email."
  fi
fi

# --- 5. Done ------------------------------------------------------------------
echo ""
echo "Built: $(pwd)/$APP"
if [ $REBUILT -eq 1 ]; then
  echo "macOS will ask for Accessibility permission: turn on Couch Remote under"
  echo "System Settings > Privacy & Security > Accessibility."
fi
echo "Opening it now. Look for the pointer icon in the menu bar."
open "$APP"
finish 0
