#!/bin/sh
# Makes agentgrid.app in your own Applications folder (~/Applications), so the app opens
# from Spotlight, Launchpad or the Dock like any other. Needs no admin rights.
# Usage, from the agentgrid folder:  npm run make-app   (or: sh bin/make-app.sh [folder])
set -e
REPO=$(cd "$(dirname "$0")/.." && pwd)
DEST=${1:-"$HOME/Applications"}
NODE=$(command -v node || true)
[ -n "$NODE" ] || { echo "Node was not found: install it first (nodejs.org)."; exit 1; }
[ -x "$REPO/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" ] || {
  echo "Electron is not downloaded yet. Run, in $REPO:  npm install && node node_modules/electron/install.js"; exit 1; }
mkdir -p "$DEST"
APP="$DEST/agentgrid.app"
rm -rf "$APP"
# A tiny AppleScript app that starts agentgrid's window, using this folder's Electron and Node.
osacompile -o "$APP" -e "do shell script \"cd '$REPO' && AGENTGRID_NODE='$NODE' PATH='$(dirname "$NODE")':/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin '$REPO/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron' '$REPO/desktop/main.mjs' > /dev/null 2>&1 &\""
echo "Made $APP. Open it from Spotlight (⌘ space, then agentgrid), or drag it to the Dock."
