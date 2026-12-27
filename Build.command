#!/bin/zsh
# Double-click this file to build (or update) "Couch Remote.app" in this folder.
# It also turns this folder into a git repository the first time it runs.

cd "$(dirname "$0")" || exit 1
APP="Couch Remote.app"
BUNDLE_ID="com.couchremote.mac"
mkdir -p build

# The app is signed with a certificate made on this Mac the first time this runs. macOS ties
# the Accessibility permission to that certificate, so later rebuilds keep the permission.
# The certificate lives in its own small keychain file, apart from your login keychain.
SIGN_DIR="${COUCH_SIGN_DIR:-$HOME/Library/Application Support/Couch Remote/signing}"
SIGN_KEYCHAIN="$SIGN_DIR/couch-remote.keychain-db"
SIGN_NAME="Couch Remote Local Signing"

finish() {
  echo ""
  if [ -t 0 ]; then read -r "?Press Return to close this window."; fi
  exit "$1"
}

# Makes the signing certificate and its keychain (first build only).
make_identity() {
  local tmp pw rc
  mkdir -p "$SIGN_DIR" && chmod 700 "$SIGN_DIR" || return 1
  tmp="$(mktemp -d)" || return 1
  [ -d "$tmp" ] || return 1
  pw="$(/usr/bin/openssl rand -hex 24)" || return 1
  cat > "$tmp/req.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = $SIGN_NAME
[ext]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 7300 -config "$tmp/req.cnf" \
      -keyout "$tmp/key.pem" -out "$tmp/cert.pem" \
    && /usr/bin/openssl pkcs12 -export -inkey "$tmp/key.pem" -in "$tmp/cert.pem" \
      -name "$SIGN_NAME" -out "$tmp/id.p12" -passout pass:couch \
    && security create-keychain -p "$pw" "$SIGN_KEYCHAIN" \
    && security set-keychain-settings "$SIGN_KEYCHAIN" \
    && security unlock-keychain -p "$pw" "$SIGN_KEYCHAIN" \
    && security import "$tmp/id.p12" -k "$SIGN_KEYCHAIN" -P couch -T /usr/bin/codesign \
    && security set-key-partition-list -S apple-tool:,apple: -s -k "$pw" "$SIGN_KEYCHAIN" >/dev/null \
    && (umask 077; print -r -- "$pw" > "$SIGN_DIR/password")
  rc=$?
  rm -f "$tmp/req.cnf" "$tmp/key.pem" "$tmp/cert.pem" "$tmp/id.p12"
  rmdir "$tmp" 2>/dev/null
  # A half-made keychain is no use: take it away so the next build starts clean.
  [ $rc -ne 0 ] && security delete-keychain "$SIGN_KEYCHAIN" 2>/dev/null
  return $rc
}

# Signs the finished app. Returns non-zero if that isn't possible.
sign_app() {
  local rc k
  local -a before
  if [ ! -f "$SIGN_KEYCHAIN" ] || [ ! -s "$SIGN_DIR/password" ]; then
    make_identity || return 1
  fi
  security unlock-keychain -p "$(cat "$SIGN_DIR/password")" "$SIGN_KEYCHAIN" || return 1
  # codesign only looks in keychains on your search list, so ours is added for a moment
  # and the list is put back exactly as it was straight afterwards.
  before=("${(@f)$(security list-keychains -d user | sed -e 's/^[[:space:]]*"//' -e 's/"[[:space:]]*$//')}")
  before=("${(@)before:#$SIGN_KEYCHAIN}")
  [ ${#before} -gt 0 ] || return 1
  for k in "${before[@]}"; do
    case "$k" in /*) ;; *) return 1 ;; esac      # unexpected output: leave the list alone
  done
  security list-keychains -d user -s "${before[@]}" "$SIGN_KEYCHAIN" || return 1
  codesign --force --sign "$SIGN_NAME" --keychain "$SIGN_KEYCHAIN" "$APP"
  rc=$?
  security list-keychains -d user -s "${before[@]}"
  return $rc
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

# --- 2. The menu bar app (only recompiled when app/main.swift changes) -------
HASH="$(shasum -a 256 app/main.swift | cut -d' ' -f1)"
REBUILT=0
if [ ! -x build/CouchRemote ] || [ "$(cat build/swift-hash 2>/dev/null)" != "$HASH" ]; then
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
# Always start from the freshly compiled copy: signing (below) writes into the one in the app.
cp build/CouchRemote "$APP/Contents/MacOS/CouchRemote.new" \
  && mv -f "$APP/Contents/MacOS/CouchRemote.new" "$APP/Contents/MacOS/CouchRemote"
[ $REBUILT -eq 1 ] && echo "$HASH" > build/swift-hash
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

# --- 4. Sign it ---------------------------------------------------------------
# With the certificate, macOS recognises every later build as the same app.
# If signing isn't possible the app still works, but each change to app/main.swift
# makes macOS ask for Accessibility again (how it was before signing was added).
SIGNED_AS="unsigned"
if sign_app > build/sign.log 2>&1; then
  SIGNED_AS="$(codesign -d -r- "$APP" 2>&1 | sed -n 's/.*certificate leaf = H"\([0-9a-f]*\)".*/\1/p')"
  [ -n "$SIGNED_AS" ] || SIGNED_AS="unsigned"
fi
NEEDS_APPROVAL=0
if [ "$SIGNED_AS" = "unsigned" ]; then
  echo "Signing: skipped (details in build/sign.log). The app still works."
  [ $REBUILT -eq 1 ] && NEEDS_APPROVAL=1
else
  echo "Signing: done."
  [ "$(cat build/signed-as 2>/dev/null)" != "$SIGNED_AS" ] && NEEDS_APPROVAL=1
fi
echo "$SIGNED_AS" > build/signed-as

# macOS sees a differently signed app as a new one: clear the old Accessibility entry so it asks cleanly.
if [ $NEEDS_APPROVAL -eq 1 ]; then
  tccutil reset Accessibility "$BUNDLE_ID" >/dev/null 2>&1
fi

# --- 5. Git (first run only) --------------------------------------------------
if command -v git >/dev/null 2>&1 && [ ! -d .git ]; then
  if git init -q -b main . && git add -A && git commit -q -m "Couch Remote menu bar app: first version"; then
    echo "Git: repository created with a first commit."
  else
    echo "Git: repository created, but the first commit did not go through."
    echo "     Run 'git add -A && git commit' here once git knows your name and email."
  fi
fi

# --- 6. Done ------------------------------------------------------------------
echo ""
echo "Built: $(pwd)/$APP"
if [ $NEEDS_APPROVAL -eq 1 ]; then
  echo "macOS will ask for Accessibility permission: turn on Couch Remote under"
  echo "System Settings > Privacy & Security > Accessibility."
  [ "$SIGNED_AS" != "unsigned" ] && echo "Later builds keep this permission."
fi
echo "Opening it now. Look for the pointer icon in the menu bar."
open "$APP"
finish 0
