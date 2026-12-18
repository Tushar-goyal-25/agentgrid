// The agentgrid app's helper. It runs under plain Node (not Electron), so node-pty works
// as built, and it reuses the terminal version's code to find sessions. It talks to the
// app's window over stdin/stdout, one JSON message per line:
//
//   to the window:   hello, sessions, restored, history, data, exit, reset, flash
//   from the window: open, input, resize, launch, close, hide, show, send, jump, ui, rename

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import pty from 'node-pty';
import { claudeProvider, findTranscript, sortSessions, statusOf } from '../src/sessions.js';
import { codexProvider } from '../src/codex.js';
import { mergeProviders } from '../src/providers.js';
import { dropTwins, twinsOf, withLaunched } from '../src/launched.js';
import { attachedElsewhere, focusProcess } from '../src/focus.js';
import { history, resumeCommand } from '../src/history.js';
import { conversation, loadTiles, plan, saveTiles, snapshot } from '../src/restore.js';
import { cleanName, loadNames, nameKey, setName } from '../src/names.js';
import { changes, loadSettings, message, saveSettings, subscribeUrl, toPhone } from '../src/notify.js';
import QRCode from 'qrcode';

const POLL_MS = 2000;
const HIDDEN_FILE = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'agentgrid', 'hidden.json');

function out(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function loadHidden() {
  try {
    const ids = JSON.parse(fs.readFileSync(HIDDEN_FILE, 'utf8'));
    return new Set(Array.isArray(ids) ? ids.map(String) : []);
  } catch {
    return new Set();
  }
}

function saveHidden(set) {
  try {
    fs.mkdirSync(path.dirname(HIDDEN_FILE), { recursive: true });
    fs.writeFileSync(HIDDEN_FILE, JSON.stringify([...set].slice(-300)));
  } catch {
    // Not saved: the choice still holds while the app runs.
  }
}

const sources = [claudeProvider({}), codexProvider({})];
const provider = withLaunched(mergeProviders(sources));

let sessions = new Map(); // id -> session
const terms = new Map(); // id -> { proc, watch, cols, rows }
const pidOf = (id) => terms.get(id)?.proc?.pid;

// ─── carrying on where the app was closed ───
// A check run (AGENTGRID_SHOT) neither reopens nor saves the person's tiles.
const remember = !process.env.AGENTGRID_SHOT && !process.env.AGENTGRID_NO_RESTORE;
let restorePending = remember;
let restoreTries = 0;
const ended = new Set(); // started tiles whose program ended by itself
const ui = { focus: null, main: null }; // what the window has focused, and in the main spot
let shown = []; // the sessions with a tile, in tile order, at the last check
let twins = new Map();

/** Open again, on their conversations, the tiles that were on screen when the app closed. */
function restore(list) {
  const saved = loadTiles();
  if (!saved.tiles.length) return list;
  const canResume = (tool, sessionId, cwd) => tool === 'codex' || fs.existsSync(findTranscript(sessionId, cwd));
  const started = [];
  const ids = plan(saved.tiles, list, canResume).map((step) => {
    if (!step) return null;
    if (step.use) return step.use;
    const { cmd, cwd, name, resume } = step.launch;
    const s = provider.launch(cmd, cwd && fs.existsSync(cwd) ? cwd : os.homedir(), name, { resume });
    if (!s) return null;
    started.push({ ...s });
    return s.id;
  });
  restored = { focus: ids[saved.focus] || null, main: ids[saved.main] || null, count: started.length };
  // Kept until the window says otherwise, so a quick close does not forget them.
  ui.focus = restored.focus;
  ui.main = restored.main;
  return started.length ? sortSessions([...list, ...started]) : list;
}
let restored = null;

function save() {
  if (!remember || restorePending) return;
  const tiles = snapshot(shown, twins, ended);
  const at = (id) => tiles.findIndex((e) => e.id === id);
  saveTiles({ tiles, focus: at(ui.focus), main: at(ui.main) });
}

/** What the window needs to know about a session. */
function describe(s, hidden, names) {
  const st = statusOf(s);
  return {
    id: s.id,
    sessionId: s.sessionId || (String(s.id).startsWith('codex-') ? String(s.id).slice(6) : ''),
    // A name you gave it; a tile started here carries its own.
    name: (!s.launched && names.get(nameKey(s))) || s.name || s.id,
    cwd: s.cwd || '',
    kind: s.kind || '',
    program: s.program || '',
    launched: Boolean(s.launched),
    // A live Claude Code session: ← on its empty input box opens agentgrid's list. Not
    // Claude's own agent view (`claude agents`) in a tile, which uses ← itself.
    claude:
      !s.watch &&
      (s.launched ? s.program === 'claude' && !/(^|\/)claude[^\s/]*\s+agents\s*$/.test(String(s.cmd).trim()) : s.kind === 'background'),
    watch: Boolean(s.watch),
    elsewhere: Boolean(s.elsewhere),
    status: st.key,
    label: st.label,
    sub: s.sub || 0,
    hidden: hidden.has(s.id),
    // How a message reaches it, when the tile is not the session itself.
    messages: String(s.id).startsWith('codex-') ? 'queue' : s.launched || !s.watch ? 'direct' : s.kind === 'interactive' ? 'window' : 'none',
  };
}

// One check at a time: two at once could open the restored tiles twice. A check asked
// for while one runs follows it, so a new tile still shows straight away.
let polling = null;
let pollAgain = false;
function poll() {
  if (polling) {
    pollAgain = true;
    return polling;
  }
  polling = pollOnce().finally(() => {
    polling = null;
    if (pollAgain) {
      pollAgain = false;
      poll();
    }
  });
  return polling;
}

async function pollOnce() {
  let list = [];
  let answered = true; // every source said what is running
  try {
    list = await provider.list();
    if (provider.warning) answered = false;
  } catch (err) {
    answered = false;
    out({ t: 'flash', text: String(err.message || err) });
  }
  // Reopen only knowing what runs already: a conversation running as a background agent
  // must not be opened a second time. After a few failed checks (Claude Code not
  // installed, say) it goes ahead with what it has.
  if (restorePending && (answered || ++restoreTries >= 3)) {
    list = restore(list);
    restorePending = false;
  }
  // A claude or codex started in a tile is also found by the scan: show it once. Before
  // that, note which conversation each one holds, to open it again next time.
  twins = twinsOf(list, pidOf);
  list = dropTwins(list, pidOf);
  // A started tile holds a conversation too: the history then goes to it, not to a copy.
  for (const s of list) {
    if (!s.launched) continue;
    const held = conversation(twins.get(s.id)) || s.resume;
    if (held) s.sessionId = held.sessionId;
  }
  const hidden = loadHidden();
  const next = new Map(list.map((s) => [s.id, s]));
  for (const [id, term] of terms) {
    const s = next.get(id);
    if (!s) {
      stop(id);
      continue;
    }
    // Opened (or closed) in another window: the tile starts again the other way.
    if (!s.launched && term.watch !== Boolean(s.watch)) {
      stop(id);
      start(s, term.cols, term.rows);
      out({ t: 'reset', id });
    }
  }
  sessions = next;
  const names = loadNames();
  const described = list.map((s) => describe(s, hidden, names));
  out({ t: 'sessions', list: described, warning: provider.warning || '' });
  if (restored) {
    out({ t: 'restored', ...restored });
    restored = null;
  }
  shown = list.filter((s) => s.launched || !hidden.has(s.id));
  save();
  notifyChanges(described.filter((s) => !s.launched));
}

// ─── the history: kept ready, so the agent list shows it the moment it opens ───
let past = null; // every past session, newest first
let pastSig = '';

function refreshHistory() {
  try {
    past = history();
  } catch {
    past = past || [];
  }
  const sig = past.map((e) => `${e.id}:${e.updatedAt}`).join('|');
  const changed = sig !== pastSig;
  pastSig = sig;
  return changed;
}

function sendHistory() {
  // Each past session, and the tile it already has when it is running.
  const running = new Map();
  for (const s of sessions.values()) {
    if (s.sessionId) running.set(s.sessionId, s.id);
    if (String(s.id).startsWith('codex-')) running.set(String(s.id).slice(6), s.id);
  }
  const names = loadNames();
  out({
    t: 'history',
    list: (past || []).map((e) => ({ ...e, name: names.get(e.sessionId) || e.name, tileId: running.get(e.sessionId) || null })),
  });
}

// ─── notifications: an agent needs you, finished, or failed ───
const lastStatus = new Map();
function notifyChanges(list) {
  const events = changes(lastStatus, list);
  if (!events.length) return;
  const settings = loadSettings();
  for (const e of events) {
    if (!settings.on[e.kind]) continue;
    const m = { ...message(e), kind: e.kind, id: e.id };
    if (settings.desktop) out({ t: 'notify', ...m });
    if (settings.phone) toPhone(settings, m);
  }
}

async function settingsView() {
  const settings = loadSettings();
  const url = subscribeUrl(settings);
  let qr = '';
  try {
    qr = await QRCode.toDataURL(url, { margin: 1, width: 220, color: { dark: '#111111', light: '#ffffff' } });
  } catch {
    // Shown without the code.
  }
  return { t: 'settings', settings, url, qr };
}

function start(s, cols, rows) {
  const command = provider.command(s);
  let proc;
  try {
    proc = pty.spawn(command.file, command.args, {
      name: 'xterm-256color',
      cols: Math.max(2, cols | 0),
      rows: Math.max(1, rows | 0),
      cwd: s.launched && s.cwd ? s.cwd : os.homedir(),
      env: { ...process.env, COLORTERM: 'truecolor', TERM_PROGRAM: 'agentgrid', ...command.env },
    });
  } catch (err) {
    out({ t: 'data', id: s.id, d: `\r\nCould not start: ${err.message}\r\n` });
    out({ t: 'exit', id: s.id, code: -1 });
    return;
  }
  const term = { proc, watch: Boolean(s.watch), cols, rows };
  terms.set(s.id, term);
  proc.onData((d) => out({ t: 'data', id: s.id, d }));
  proc.onExit(({ exitCode }) => {
    if (terms.get(s.id) !== term) return;
    terms.delete(s.id);
    // Ended by itself (not by agentgrid closing): it is not reopened next time.
    if (s.launched) ended.add(s.id);
    out({ t: 'exit', id: s.id, code: exitCode });
    save();
  });
}

function stop(id) {
  const term = terms.get(id);
  if (!term) return;
  terms.delete(id);
  try {
    term.proc.kill();
  } catch {
    // Already gone.
  }
}

const handlers = {
  open({ id, cols, rows }) {
    const s = sessions.get(id);
    if (s && !terms.has(id)) start(s, cols, rows);
  },
  input({ id, d }) {
    terms.get(id)?.proc.write(d);
  },
  resize({ id, cols, rows }) {
    const term = terms.get(id);
    if (!term || (term.cols === cols && term.rows === rows)) return;
    term.cols = cols;
    term.rows = rows;
    try {
      term.proc.resize(Math.max(2, cols | 0), Math.max(1, rows | 0));
    } catch {
      // It is exiting.
    }
  },
  restart({ id, cols, rows }) {
    const s = sessions.get(id);
    stop(id);
    ended.delete(id);
    if (s) start(s, cols, rows);
    save();
  },
  rename({ id, name }) {
    const s = sessions.get(id);
    if (!s) return;
    const clean = cleanName(name);
    if (s.launched) provider.rename(id, clean);
    // Kept with the conversation, so the history shows it and it outlives the tile. A tile
    // with no conversation yet carries its name itself (and through a reopen).
    if (!s.launched || s.sessionId) setName(nameKey(s), clean);
    poll();
    save();
  },
  ui({ focus, main }) {
    ui.focus = typeof focus === 'string' ? focus : null;
    ui.main = typeof main === 'string' ? main : null;
    save();
  },
  launch({ cmd }) {
    const s = provider.launch(cmd, os.homedir());
    if (s) poll();
  },
  close({ id }) {
    const s = sessions.get(id);
    if (s?.launched) {
      stop(id);
      provider.close(id);
    } else {
      const hidden = loadHidden();
      hidden.add(id);
      saveHidden(hidden);
    }
    poll();
  },
  show({ id, shown }) {
    const hidden = loadHidden();
    if (shown) hidden.delete(id);
    else hidden.add(id);
    saveHidden(hidden);
    poll();
  },
  async settings({ patch }) {
    if (patch) {
      const s = loadSettings();
      const next = { ...s, ...patch, on: { ...s.on, ...(patch.on || {}) } };
      if (patch.newTopic) {
        delete next.newTopic;
        next.topic = '';
      }
      saveSettings(next);
    }
    out(await settingsView());
  },
  async testNotify() {
    const settings = loadSettings();
    const m = { title: 'agentgrid test', body: 'Notifications reach you here.', kind: 'done' };
    if (settings.desktop) out({ t: 'notify', ...m, test: true });
    if (settings.phone) {
      const ok = await toPhone(settings, m);
      out({ t: 'flash', text: ok ? 'Test sent to your phone' : `Could not reach ${settings.server}` });
    }
  },
  history() {
    // What is already known goes straight back; a fresh look follows only if it changed.
    if (!past) refreshHistory();
    sendHistory();
    setTimeout(() => {
      if (refreshHistory()) sendHistory();
    }, 0);
  },
  resume({ tool, sessionId, cwd, name }) {
    // Open already, or opening since the last check (clicked twice): go to that tile.
    const running =
      [...sessions.values()].find((s) => s.sessionId === sessionId || s.id === `codex-${sessionId}`) ||
      provider.findStarted((s) => !sessions.has(s.id) && s.resume?.sessionId === sessionId);
    if (running) return out({ t: 'goto', id: running.id });
    const where = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
    const s = provider.launch(resumeCommand({ tool, sessionId }), where, name, { resume: { tool, sessionId } });
    if (s) {
      out({ t: 'goto', id: s.id, later: true });
      poll();
    }
    if (where !== cwd && cwd) out({ t: 'flash', text: `${cwd} is gone: opened in your home folder` });
  },
  async send({ id, text }) {
    const s = sessions.get(id);
    if (!s || !provider.send) return;
    const ok = await provider.send(s, text);
    out({ t: 'flash', text: ok ? `Queued for ${s.name}: it takes it next` : `Could not send it to ${s.name}` });
  },
  async jump({ id }) {
    const s = sessions.get(id);
    // Open in another window: that window's attach process. Otherwise the session's own.
    const other = s?.elsewhere ? await attachedElsewhere(s.id) : null;
    const pid = other?.pid || (s?.kind === 'interactive' ? s.pid : null);
    const { ok } = pid ? await focusProcess(pid) : { ok: false };
    out({ t: 'flash', text: ok ? `Switched to ${s.name}'s window` : `${s?.name || 'It'} runs in a window of its own: type there` });
  },
};

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const h = handlers[msg.t];
  if (h) Promise.resolve(h(msg)).catch((err) => out({ t: 'flash', text: String(err.message || err) }));
});

// The window went away: so does everything started here. What was on screen is saved
// first, to be opened again next time.
process.stdin.on('end', () => {
  save();
  for (const id of [...terms.keys()]) stop(id);
  provider.dispose?.();
  process.exit(0);
});

// A new helper (the app opening, or this one restarted after a crash) starts from
// nothing: the window drops the tiles of the one before.
out({ t: 'hello' });
poll().then(() => {
  // Read the history once the tiles are up, so the first ← finds it ready.
  setTimeout(() => {
    refreshHistory();
    sendHistory();
  }, 200);
});
setInterval(poll, POLL_MS);
