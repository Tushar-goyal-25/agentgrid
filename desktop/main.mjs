// The agentgrid app: one window, every agent a real terminal in it.
// The window draws; desktop/host.mjs, run under plain Node, runs the sessions.

import { app, BrowserWindow, ipcMain, Menu, Notification, shell } from 'electron';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

// Started from the Dock or Finder, an app gets a bare PATH: add where node, claude and
// codex are usually installed.
const extra = ['/opt/homebrew/bin', '/usr/local/bin', path.join(process.env.HOME || '', '.local/bin')];
process.env.PATH = [...new Set([...(process.env.PATH || '').split(':'), ...extra])].filter(Boolean).join(':');

function nodeBinary() {
  if (process.env.AGENTGRID_NODE) return process.env.AGENTGRID_NODE;
  try {
    return execFileSync('/bin/sh', ['-c', 'command -v node'], { encoding: 'utf8' }).trim() || 'node';
  } catch {
    return 'node';
  }
}

let win = null;
let host = null;
// Messages from the helper wait until the window has loaded: sent before, they are lost.
let ready = false;
const queue = [];
function toWindow(msg) {
  if (!win) return;
  if (ready) win.webContents.send('host', msg);
  else queue.push(msg);
}

function startHost() {
  host = spawn(nodeBinary(), [path.join(HERE, 'host.mjs')], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env });
  readline.createInterface({ input: host.stdout }).on('line', (line) => {
    try {
      const msg = JSON.parse(line);
      if (msg.t === 'notify') return notify(msg);
      toWindow(msg);
    } catch {
      // Not a message.
    }
  });
  host.on('exit', (code) => {
    host = null;
    toWindow({ t: 'flash', text: `The session helper stopped (${code}). Restarting it.` });
    if (win) setTimeout(startHost, 1000);
  });
}

/** A desktop notification; clicking it brings the window up on that agent's tile. */
function notify({ id, title, body, test }) {
  // Looking at the window already: the tile's colour says it.
  if (!test && win?.isFocused()) return;
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: false });
  n.on('click', () => {
    if (!win) return;
    win.show();
    win.focus();
    if (id) toWindow({ t: 'goto', id });
  });
  n.show();
}

ipcMain.on('host', (_e, msg) => {
  if (host?.stdin.writable) host.stdin.write(`${JSON.stringify(msg)}\n`);
});

function menu() {
  const send = (t, extraMsg = {}) => () => win?.webContents.send('command', { t, ...extraMsg });
  const tpl = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    {
      label: 'Agents',
      submenu: [
        { label: 'New Agent…', accelerator: 'CmdOrCtrl+T', click: send('launch') },
        { label: 'Agent List…', accelerator: 'CmdOrCtrl+L', click: send('list') },
        { label: 'Rename Tile…', accelerator: 'CmdOrCtrl+Shift+R', click: send('rename') },
        { label: 'Hide or Close Tile', accelerator: 'CmdOrCtrl+W', click: send('close') },
        { type: 'separator' },
        { label: 'Next Tile', accelerator: 'CmdOrCtrl+]', click: send('cycle', { step: 1 }) },
        { label: 'Previous Tile', accelerator: 'CmdOrCtrl+[', click: send('cycle', { step: -1 }) },
        { label: 'Next Waiting for You', accelerator: 'CmdOrCtrl+Shift+W', click: send('waiting') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Grid', accelerator: 'CmdOrCtrl+G', click: send('view', { view: 'grid' }) },
        { label: 'Main + Side', accelerator: 'CmdOrCtrl+Shift+M', click: send('view', { view: 'main' }) },
        { label: 'Selected Agent to Main', accelerator: 'CmdOrCtrl+Shift+Return', click: send('toMain') },
        { label: 'Full Window', accelerator: 'CmdOrCtrl+Return', click: send('zoom') },
        { type: 'separator' },
        { label: 'Blank Tile (for a PiP video)', accelerator: 'CmdOrCtrl+E', click: send('pip') },
        { type: 'separator' },
        { label: 'Redraw Every Tile', accelerator: 'CmdOrCtrl+R', click: send('refresh') },
        { label: 'Notifications…', accelerator: 'CmdOrCtrl+,', click: send('settings') },
        { type: 'separator' },
        { label: 'Bigger Text', accelerator: 'CmdOrCtrl+Plus', click: send('font', { step: 1 }) },
        { label: 'Smaller Text', accelerator: 'CmdOrCtrl+-', click: send('font', { step: -1 }) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'agentgrid on GitHub', click: () => shell.openExternal('https://github.com/Tushar-goyal-25/agentgrid') }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

// A check run keeps its saved view and settings to itself, away from the real app's.
if (process.env.AGENTGRID_SHOT) app.setPath('userData', path.join(process.env.TMPDIR || '/tmp', `agentgrid-check-${process.pid}`));

app.whenReady().then(() => {
  app.setName('agentgrid');
  menu();
  win = new BrowserWindow({
    width: 1600,
    height: 1000,
    backgroundColor: '#16161a',
    title: 'agentgrid',
    titleBarStyle: 'hiddenInset',
    // A check run (AGENTGRID_SHOT) draws without putting a window on screen.
    show: !process.env.AGENTGRID_SHOT,
    paintWhenInitiallyHidden: true,
    webPreferences: { preload: path.join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: false },
  });
  win.webContents.on('did-finish-load', () => {
    ready = true;
    for (const msg of queue.splice(0)) win?.webContents.send('host', msg);
  });
  win.loadFile(path.join(HERE, 'ui', 'index.html'));
  // For checking the window without a person: AGENTGRID_SHOT=<file.png> saves what it
  // shows after a few seconds, then quits.
  if (process.env.AGENTGRID_SHOT_CMD) {
    const cmd = process.env.AGENTGRID_SHOT_CMD;
    const cmds = cmd.startsWith('[') ? JSON.parse(cmd) : [cmd.startsWith('{') ? JSON.parse(cmd) : { t: cmd }];
    cmds.forEach((c, i) => setTimeout(() => win?.webContents.send('command', c), 5000 + i * 300));
  }
  // Keys for a check run, pressed for real after the command: AGENTGRID_SHOT_KEYS=Down,Down
  if (process.env.AGENTGRID_SHOT_KEYS) {
    setTimeout(async () => {
      for (const key of process.env.AGENTGRID_SHOT_KEYS.split(',')) {
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: key });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: key });
        await new Promise((r) => setTimeout(r, 150));
      }
    }, 6500);
  }
  if (process.env.AGENTGRID_SHOT) {
    setTimeout(async () => {
      const img = await win.webContents.capturePage();
      if (process.env.AGENTGRID_SHOT_TEXT) (await import('node:fs')).writeFileSync(process.env.AGENTGRID_SHOT_TEXT, await win.webContents.executeJavaScript('[...document.querySelectorAll("#modal .row")].findIndex(r=>r.classList.contains("cur")) + " " + document.querySelector("#modal .row.cur .name")?.textContent'));
      (await import('node:fs')).writeFileSync(process.env.AGENTGRID_SHOT, img.toPNG());
      app.quit();
    }, Number(process.env.AGENTGRID_SHOT_MS) || 9000);
  }
  win.on('closed', () => {
    win = null;
    host?.stdin.end();
  });
  startHost();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => host?.stdin.end());
