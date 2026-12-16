#!/bin/sh
# Makes agentgrid.app in your own Applications folder (~/Applications), so the app opens
# from Spotlight, Launchpad or the Dock like any other, and macOS lets it send
# notifications under its own name. Needs no admin rights.
# Usage, from the agentgrid folder:  npm run make-app   (or: sh bin/make-app.sh [folder])
# Run it again after updating Electron; agentgrid's own code is read from this folder,
# so a git pull needs only the app restarted.
set -e
REPO=$(cd "$(dirname "$0")/.." && pwd)
DEST=${1:-"$HOME/Applications"}
NODE=$(command -v node || true)
[ -n "$NODE" ] || { echo "Node was not found: install it first (nodejs.org)."; exit 1; }
ELECTRON="$REPO/node_modules/electron/dist/Electron.app"
[ -x "$ELECTRON/Contents/MacOS/Electron" ] || {
  echo "Electron is not downloaded yet. Run, in $REPO:  npm install && node node_modules/electron/install.js"; exit 1; }
mkdir -p "$DEST"
APP="$DEST/agentgrid.app"
rm -rf "$APP"
# A copy of Electron with its own name and identity: macOS refuses notifications to the
# plain Electron download, and lists this one as agentgrid in its settings.
ditto "$ELECTRON" "$APP"
PL="$APP/Contents/Info.plist"
plutil -replace CFBundleIdentifier -string com.agentgrid.app "$PL"
plutil -replace CFBundleName -string agentgrid "$PL"
plutil -replace CFBundleDisplayName -string agentgrid "$PL"
# Without these macOS refuses, without asking, any read of the Desktop, Documents or
# Downloads folders: where agentgrid's code and your projects usually are.
plutil -replace NSDesktopFolderUsageDescription -string "agentgrid runs your agents in your projects, and its own code, from here." "$PL"
plutil -replace NSDocumentsFolderUsageDescription -string "agentgrid runs your agents in your projects here." "$PL"
plutil -replace NSDownloadsFolderUsageDescription -string "agentgrid runs your agents in your projects here." "$PL"
# The app it runs: a stub that loads agentgrid from this folder.
mkdir -p "$APP/Contents/Resources/app"
cat > "$APP/Contents/Resources/app/package.json" <<JSON
{ "name": "agentgrid", "productName": "agentgrid", "type": "module", "main": "main.mjs" }
JSON
cat > "$APP/Contents/Resources/app/main.mjs" <<JS
process.env.AGENTGRID_NODE ||= '$NODE';
process.env.PATH = '$(dirname "$NODE")' + ':/opt/homebrew/bin:/usr/local/bin:' + (process.env.PATH || '/usr/bin:/bin');
try {
  await import('$REPO/desktop/main.mjs');
} catch (err) {
  // Blocked by macOS's privacy rules: say how to allow it, in place of a stack trace.
  const { app, dialog, shell } = await import('electron');
  await app.whenReady();
  const blocked = err && (err.code === 'EPERM' || err.code === 'EACCES');
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    message: blocked ? 'agentgrid needs access to your Desktop folder' : 'agentgrid could not start',
    detail: blocked
      ? 'Its code and your projects are there. In System Settings, Privacy & Security, Files & Folders (or Full Disk Access), turn agentgrid on, then open it again.'
      : String(err && err.stack || err),
    buttons: blocked ? ['Open Settings', 'Quit'] : ['Quit'],
  });
  if (blocked && response === 0) await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders');
  app.quit();
}
JS
# Copies keep Electron's 1980 date, which Spotlight can pass over.
touch "$APP" "$APP/Contents" "$PL"
codesign --force --deep -s - "$APP" >/dev/null 2>&1
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" 2>/dev/null || true
echo "Made $APP. Open it with:  open \"$APP\"   then right-click its Dock icon, Options, Keep in Dock."
echo "macOS asks once whether agentgrid may use your Desktop (and Documents) folder, and"
echo "whether it may send notifications: allow both."
