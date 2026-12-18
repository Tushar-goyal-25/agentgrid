// The agentgrid window. Every tile is a real terminal (xterm.js) connected to its
// session through the helper; the layout comes from the terminal version's layout.js.

import { Terminal } from '../../node_modules/@xterm/xterm/lib/xterm.mjs';
import { FitAddon } from '../../node_modules/@xterm/addon-fit/lib/addon-fit.mjs';
import { Unicode11Addon } from '../../node_modules/@xterm/addon-unicode11/lib/addon-unicode11.mjs';
import { computeLayout, neighbor } from '../../src/layout.js';
import { promptState } from '../../src/prompt.js';

const api = window.agentgrid;
const $ = (sel) => document.querySelector(sel);
const area = $('#area');

// Each session's own colour while it works; the state's colour when it needs saying.
const SESSION_COLORS = ['#5fafff', '#af87ff', '#00d7d7', '#ff87d7', '#87afff', '#d787ff', '#87afaf', '#d7af87', '#afafff', '#5fafaf', '#d7d7ff', '#87d7ff'];
// Only when it needs you (or broke) does a tile change colour; done keeps its own.
const STATE_COLORS = { waiting: '#ffd700', failed: '#ff5f5f' };
const MARK = { working: '●', waiting: '▲', done: '✓', failed: '✗', idle: '·' };
const CELL_W = 8; // layout units, roughly a character, so layout.js's limits mean the same here
const CELL_H = 17;
// The blank tile's size: about a macOS picture-in-picture video's.
const PIP_W = 400;
const PIP_H = 225;

const state = {
  all: [], // every session the helper found
  order: [], // ids shown as tiles
  focusId: null,
  mainId: null,
  view: localStorage.getItem('view') || 'grid',
  lastTiled: 'grid',
  pip: localStorage.getItem('pip') === '1',
  font: Number(localStorage.getItem('font')) || 13,
  colors: new Map(),
};
const tiles = new Map(); // id -> { el, term, fit, opened, exited, session }

// ─────────────────────────────── helpers ───────────────────────────────

function colorOf(id) {
  if (!state.colors.has(id)) {
    const taken = new Set([...state.colors].filter(([k]) => state.order.includes(k)).map(([, v]) => v));
    state.colors.set(id, SESSION_COLORS.find((c) => !taken.has(c)) ?? SESSION_COLORS[state.colors.size % SESSION_COLORS.length]);
  }
  return state.colors.get(id);
}
const edgeOf = (s) => STATE_COLORS[s.status] ?? colorOf(s.id);
const shortPath = (p) => String(p || '').replace(/^\/Users\/[^/]+/, '~').split('/').slice(-2).join('/');

let flashTimer;
function flash(text, warn = false, ms = 5000) {
  const el = $('#flash');
  el.textContent = text;
  el.classList.toggle('warn', warn);
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => (el.textContent = ''), ms);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// ─────────────────────────────── tiles ───────────────────────────────

function makeTile(s) {
  const root = el('div', 'tile');
  const head = el('div', 'head');
  const num = el('span', 'num');
  const name = el('span', 'name');
  const cwd = el('span', 'cwd');
  const status = el('span', 'status');
  const toMain = el('button', 'toMain', 'Make main');
  const redo = el('button', 'redo', '↻');
  redo.title = 'Redraw this tile';
  redo.addEventListener('click', (e) => {
    e.stopPropagation();
    refreshTile(s.id);
  });
  const renameBtn = el('button', 'rename', '✎');
  renameBtn.title = 'Rename this tile (⌘⇧R)';
  renameBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    startRename(s.id);
  });
  const zoom = el('button', 'zoom', 'Full');
  const close = el('button', '', '✕');
  toMain.title = 'Put this agent in the main spot (⌘⇧↩)';
  toMain.addEventListener('click', (e) => {
    e.stopPropagation();
    makeMain(s.id);
  });
  zoom.title = 'Fill the window (⌘↩)';
  close.title = 'Hide this tile, or close an agent started here (⌘W)';
  head.append(num, name, cwd, status, toMain, renameBtn, redo, zoom, close);
  const body = el('div', 'body');
  const note = el('div', 'note');
  note.hidden = true;
  root.append(head, body, note);
  area.append(root);

  const term = new Terminal({
    fontFamily: "'SF Mono', Menlo, Monaco, monospace",
    fontSize: state.font,
    lineHeight: 1.15,
    cursorBlink: true,
    allowProposedApi: true,
    macOptionIsMeta: true,
    scrollback: 5000,
    theme: { background: '#1d1d22', foreground: '#d8d8de', cursor: '#d8d8de', selectionBackground: '#3a4a66' },
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.open(body);
  // ⌘ keys belong to the app (switching tiles, views), never to the agent.
  term.attachCustomKeyEventHandler((e) => {
    // ⌘⌫ deletes the line, as in Mac terminals: ctrl-U to the program.
    if (e.metaKey && e.key === 'Backspace') {
      if (e.type === 'keydown' && !t.exited) api.send({ t: 'input', id: s.id, d: '\x15' });
      return false;
    }
    if (e.metaKey) return false;
    // In a live Claude session, ← on an empty input line would leave for Claude's own
    // agent list and change this tile's session. It opens agentgrid's list instead.
    if (e.key === 'ArrowLeft' && !e.shiftKey && !e.altKey && !e.ctrlKey && t.session.claude && !t.exited) {
      if (e.type !== 'keydown') return !t.leftHeld;
      if (t.leftHeld) return false;
      const box = promptState(term);
      if (box === true) {
        openList();
        return false;
      }
      // Just opened or redrawn, the box is not drawn yet: wait for it rather than let the
      // key reach Claude, which would take it as ← on an empty box.
      if (box === null && Date.now() - t.drawnAt < 2500) {
        leftOnceDrawn(t);
        return false;
      }
    }
    return true;
  });

  const t = { el: root, head, num, name, cwd, status, note, body, term, fit, opened: false, exited: false, session: s, over: null, drawnAt: Date.now(), leftHeld: false };
  term.onData((d) => {
    if (t.exited) {
      if (d.includes('\r')) restart(s.id);
      return;
    }
    if (t.session.watch && t.session.messages !== 'direct') return; // read-only: the note below says how to talk to it
    api.send({ t: 'input', id: s.id, d });
  });
  term.textarea?.addEventListener('focus', () => setFocus(s.id, false));
  root.addEventListener('mousedown', () => setFocus(s.id, false));
  zoom.addEventListener('click', (e) => {
    e.stopPropagation();
    setFocus(s.id);
    toggleZoom();
  });
  close.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTile(s.id);
  });
  head.addEventListener('dblclick', () => {
    setFocus(s.id);
    toggleZoom();
  });

  // Files dropped on a tile go to that agent, as if dropped in its own terminal.
  root.addEventListener('dragover', (e) => {
    e.preventDefault();
    root.classList.add('drop');
  });
  root.addEventListener('dragleave', (e) => {
    if (!root.contains(e.relatedTarget)) root.classList.remove('drop');
  });
  root.addEventListener('drop', (e) => {
    e.preventDefault();
    root.classList.remove('drop');
    const paths = [...e.dataTransfer.files].map((f) => api.pathOf(f)).filter(Boolean);
    const text = paths.length ? paths.map((p) => p.replace(/([ \\'"()&;$`!*?[\]{}<>|#~])/g, '\\$1')).join(' ') : e.dataTransfer.getData('text/plain');
    if (!text) return;
    setFocus(s.id);
    if (t.session.watch && t.session.messages !== 'direct') {
      const input = t.note.querySelector('input');
      if (input) input.value = `${input.value}${input.value ? ' ' : ''}${text}`;
      return flash(`Added to ${s.name}'s message`);
    }
    term.paste(`${text} `);
    flash(paths.length ? `${paths.length > 1 ? `${paths.length} files` : 'File'} added to ${s.name}` : `Added to ${s.name}`);
  });

  new ResizeObserver(() => fitTile(s.id)).observe(body);
  tiles.set(s.id, t);
  return t;
}

/**
 * ← pressed while a Claude tile is still drawing its screen: decide once the input box
 * shows. Empty, it opens agentgrid's list; otherwise the key goes to Claude as pressed.
 */
function leftOnceDrawn(t) {
  t.leftHeld = true;
  const until = Date.now() + 1200;
  const check = () => {
    if (t.exited || !tiles.has(t.session.id)) return void (t.leftHeld = false);
    const box = promptState(t.term);
    if (box === null && Date.now() < until) return void setTimeout(check, 40);
    t.leftHeld = false;
    if (box === true) return openList();
    const appKeys = t.term.modes.applicationCursorKeysMode;
    api.send({ t: 'input', id: t.session.id, d: appKeys ? '\x1bOD' : '\x1b[D' });
  };
  setTimeout(check, 40);
}

/**
 * Rename a tile in place: its name becomes a box. Enter (or clicking away) keeps it, Esc
 * leaves it as it was, and an empty name gives the tile back its own.
 */
function startRename(id) {
  const t = tiles.get(id);
  if (!t || t.renaming || !$('#modal').hidden) return;
  t.renaming = true;
  const input = el('input', 'renameInput');
  input.type = 'text';
  input.maxLength = 80;
  input.value = t.session.name;
  input.placeholder = 'Empty puts its own name back';
  t.name.hidden = true;
  t.name.after(input);
  const done = (keep) => {
    if (!t.renaming) return;
    t.renaming = false;
    const name = input.value.replace(/\s+/g, ' ').trim();
    input.remove();
    t.name.hidden = false;
    if (keep && name !== t.session.name) {
      api.send({ t: 'rename', id, name });
      if (name) {
        t.session = { ...t.session, name };
        render();
      }
    }
    // After the key is over: moved during it, the rest of an Enter would reach the agent.
    setTimeout(() => setFocus(id), 0);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    done(e.key === 'Enter');
  });
  input.addEventListener('blur', () => done(true));
  // Double-clicking a word in the box selects it: not the title bar's zoom.
  input.addEventListener('dblclick', (e) => e.stopPropagation());
  input.addEventListener('mousedown', (e) => e.stopPropagation());
  setFocus(id, false);
  input.focus();
  input.select();
}

function fitTile(id) {
  const t = tiles.get(id);
  if (!t || t.el.classList.contains('hiddenTile') || !t.body.clientWidth) return;
  try {
    t.fit.fit();
  } catch {
    return;
  }
  const { cols, rows } = t.term;
  if (!t.opened) {
    t.opened = true;
    t.size = `${cols}x${rows}`;
    api.send({ t: 'open', id, cols, rows });
  } else if (t.size !== `${cols}x${rows}`) {
    t.size = `${cols}x${rows}`;
    api.send({ t: 'resize', id, cols, rows });
    // Once the size settles, redraw from scratch: a resize re-wraps old text in the
    // terminal while the agent repaints only what it thinks changed, and the two drift.
    clearTimeout(t.settle);
    t.settle = setTimeout(() => refreshTile(id), 400);
  }
}

/**
 * Redraw a tile from scratch: clear it, and nudge the program's size by a column and
 * back, which makes Claude (and most full-screen programs) draw everything again.
 */
function refreshTile(id) {
  const t = tiles.get(id);
  if (!t || !t.opened || t.exited) return;
  const { cols, rows } = t.term;
  t.term.reset();
  t.drawnAt = Date.now();
  api.send({ t: 'resize', id, cols: Math.max(2, cols - 1), rows });
  setTimeout(() => api.send({ t: 'resize', id, cols, rows }), 120);
}

function refreshAll() {
  for (const id of state.order) refreshTile(id);
}

// Coming back to the window (from another app, or another macOS user): redraw, as the
// display may have changed size or gone to sleep meanwhile.
let lastAway = 0;
window.addEventListener('blur', () => (lastAway = Date.now()));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) lastAway = Date.now();
  else setTimeout(refreshAll, 300);
});
window.addEventListener('focus', () => {
  if (lastAway && Date.now() - lastAway > 20000) setTimeout(refreshAll, 300);
});

function restart(id) {
  const t = tiles.get(id);
  if (!t) return;
  t.exited = false;
  t.over?.remove();
  t.over = null;
  t.term.reset();
  t.drawnAt = Date.now();
  api.send({ t: 'restart', id, cols: t.term.cols, rows: t.term.rows });
}

/** The strip under a tile that can't be typed into: why, and how to talk to it. */
function updateNote(t) {
  const s = t.session;
  const note = t.note;
  const kind = !s.watch ? '' : s.messages === 'queue' ? 'queue' : s.elsewhere ? 'elsewhere' : s.messages === 'window' ? 'window' : 'readonly';
  if (note.dataset.kind === kind) return;
  note.dataset.kind = kind;
  note.replaceChildren();
  note.hidden = !kind;
  if (!kind) return;
  if (kind === 'queue') {
    const input = el('input');
    input.placeholder = `Message ${s.name}… (Enter queues it for Codex)`;
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !input.value.trim()) return;
      api.send({ t: 'send', id: s.id, text: input.value.trim() });
      input.value = '';
    });
    input.addEventListener('focus', () => setFocus(s.id, false));
    note.append(input);
  } else {
    const text =
      kind === 'elsewhere'
        ? 'Open in another window, so read-only here. Close it there and this tile becomes the live session.'
        : kind === 'window'
          ? 'Runs in a terminal window of its own: type there.'
          : 'Read-only.';
    note.append(el('span', '', text));
    if (kind === 'elsewhere' || kind === 'window') {
      const go = el('button', '', 'Go to that window');
      go.addEventListener('click', () => api.send({ t: 'jump', id: s.id }));
      note.append(go);
    }
  }
  requestAnimationFrame(() => fitTile(s.id));
}

function paintTile(i, t) {
  const s = t.session;
  const edge = edgeOf(s);
  t.el.style.setProperty('--edge', edge);
  t.el.classList.toggle('focused', s.id === state.focusId);
  t.num.textContent = String(i + 1);
  t.name.textContent = s.name;
  t.cwd.textContent = [shortPath(s.cwd), s.launched ? 'started here' : s.sub ? `${s.sub} sub-agent${s.sub === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
  t.status.className = `status ${s.status}`;
  t.status.textContent = `${MARK[s.status] || '·'} ${s.label}`;
  t.el.querySelector('.head .zoom').textContent = state.view === 'single' ? 'Tiles' : 'Full';
  // Main + side: each side tile can take the main spot.
  t.el.querySelector('.head .toMain').hidden = !(state.view === 'main' && s.id !== state.mainId);
  updateNote(t);
}

// ─────────────────────────────── layout ───────────────────────────────

function render() {
  const W = Math.max(10, Math.floor(area.clientWidth / CELL_W));
  const H = Math.max(4, Math.floor(area.clientHeight / CELL_H));
  const n = state.order.length;
  area.querySelectorAll('.blank, .empty').forEach((e) => e.remove());
  if (!n) {
    const empty = el('div', 'empty');
    empty.append(el('div', '', 'No agents running.'));
    const b = el('button', 'primary', '+ Start one');
    b.addEventListener('click', openLaunch);
    empty.append(b);
    area.append(empty);
  }
  if (state.view === 'main' && !state.order.includes(state.mainId)) state.mainId = state.focusId;
  const big = state.view === 'main' ? Math.max(0, state.order.indexOf(state.mainId)) : Math.max(0, state.order.indexOf(state.focusId));
  const layout = n ? computeLayout(n, W, H, state.view, big, false) : { rects: [], visible: [], blank: null };
  state.layout = layout;
  const sx = area.clientWidth / W;
  const sy = area.clientHeight / H;
  const gap = 3;
  // Each tile's box in pixels, inside a small gap.
  const boxes = layout.rects.map((r) => ({
    x: Math.round(r.x * sx) + gap,
    y: Math.round(r.y * sy) + gap,
    w: Math.round(r.w * sx) - gap * 2,
    h: Math.round(r.h * sy) - gap * 2,
  }));
  // The blank tile: always the same small 16:9 rectangle, about a picture-in-picture
  // video's size, in the bottom-right corner. Only the tile in that corner makes room.
  let blank = null;
  if (state.pip && n) {
    const bw = Math.min(PIP_W, area.clientWidth - 2 * gap);
    const bh = Math.min(PIP_H, area.clientHeight - 2 * gap);
    blank = { x: area.clientWidth - gap - bw, y: area.clientHeight - gap - bh, w: bw, h: bh };
    const corner = boxes.findIndex((b, i) => layout.visible.includes(i) && b.x + b.w >= area.clientWidth - gap * 2 && b.y + b.h >= area.clientHeight - gap * 2);
    if (corner >= 0) {
      const b = boxes[corner];
      // Narrower if it can spare the width and still be readable, otherwise shorter.
      if (b.w - (bw + gap * 2) >= 360 && b.h <= bh * 2.2) b.w = blank.x - gap * 2 - b.x;
      else if (blank.y - gap * 2 - b.y >= 120) b.h = blank.y - gap * 2 - b.y;
      else {
        // Too short that way (the side column in main + side): squeeze the whole
        // column above the blank tile instead.
        const col = boxes.filter((c, i) => layout.visible.includes(i) && c.x === b.x && c.w === b.w);
        const top = Math.min(...col.map((c) => c.y));
        const scale = (blank.y - gap - top) / (b.y + b.h + gap - top);
        for (const c of col) {
          const y0 = top + (c.y - gap - top) * scale + gap;
          const y1 = top + (c.y + c.h + gap - top) * scale - gap;
          c.y = Math.round(y0);
          c.h = Math.round(y1 - y0);
        }
      }
    }
  }
  const px = (b) => ({ left: `${b.x}px`, top: `${b.y}px`, width: `${Math.max(0, b.w)}px`, height: `${Math.max(0, b.h)}px` });
  for (const [id, t] of tiles) {
    const i = state.order.indexOf(id);
    const shown = i >= 0 && layout.visible.includes(i);
    t.el.classList.toggle('hiddenTile', !shown);
    if (!shown) continue;
    Object.assign(t.el.style, px(boxes[i]));
    paintTile(i, t);
  }
  if (blank) {
    const b = el('div', 'blank', 'picture-in-picture');
    Object.assign(b.style, px(blank));
    area.append(b);
  }
  renderTabs();
  document.querySelectorAll('#views button').forEach((b) => b.classList.toggle('on', b.dataset.view === state.view));
  $('#pip').classList.toggle('on', state.pip);
  requestAnimationFrame(() => state.order.forEach(fitTile));
}

function renderTabs() {
  const tabs = $('#tabs');
  tabs.replaceChildren();
  state.order.forEach((id, i) => {
    const s = tiles.get(id).session;
    const tab = el('div', `tab${id === state.focusId ? ' focused' : ''}`);
    const dot = el('span', 'dot');
    dot.style.background = edgeOf(s);
    tab.append(dot, el('span', '', `${i + 1} ${s.name}`));
    tab.title = `${s.name} · ${s.label} (⌘${i + 1})`;
    tab.addEventListener('click', () => setFocus(id));
    tabs.append(tab);
  });
}

// ─────────────────────────────── focus and views ───────────────────────────────

/** Tell the helper what is focused and in the main spot: it reopens them that way. */
function reportUi() {
  api.send({ t: 'ui', focus: state.focusId, main: state.view === 'main' ? state.mainId : null });
}

function setFocus(id, takeKeys = true) {
  if (!id || !tiles.has(id)) return;
  const changed = state.focusId !== id;
  state.focusId = id;
  if (changed) {
    reportUi();
    if (state.view === 'single') render();
    else {
      for (const [tid, t] of tiles) t.el.classList.toggle('focused', tid === id);
      renderTabs();
    }
  }
  const t = tiles.get(id);
  if (takeKeys && document.activeElement !== t.term.textarea && !t.note.contains(document.activeElement)) {
    const input = t.session.watch && t.note.querySelector('input');
    (input || t.term).focus();
  }
}

function setView(view) {
  if (view === state.view) return;
  if (view !== 'single') state.lastTiled = view;
  if (view === 'main') state.mainId = state.focusId;
  state.view = view;
  localStorage.setItem('view', view);
  render();
  setFocus(state.focusId);
  reportUi();
}

function makeMain(id = state.focusId) {
  if (state.view !== 'main') setView('main');
  state.mainId = id;
  render();
  setFocus(id);
  reportUi();
}

function toggleZoom() {
  setView(state.view === 'single' ? state.lastTiled : 'single');
}

function cycle(step) {
  const n = state.order.length;
  if (!n) return;
  const at = Math.max(0, state.order.indexOf(state.focusId));
  setFocus(state.order[(at + step + n) % n]);
}

function move(dir) {
  if (state.view === 'single') return cycle(dir === 'left' || dir === 'up' ? -1 : 1);
  const to = neighbor(state.layout, Math.max(0, state.order.indexOf(state.focusId)), dir);
  if (to >= 0) setFocus(state.order[to]);
  else cycle(dir === 'left' || dir === 'up' ? -1 : 1);
}

function closeTile(id = state.focusId) {
  const t = tiles.get(id);
  if (!t) return;
  api.send({ t: 'close', id });
  flash(t.session.launched ? `Closed ${t.session.name}` : `Hid ${t.session.name}: Agents (⌘L) shows it again`);
}

// ─────────────────────────────── sessions from the helper ───────────────────────────────

function applySessions(list) {
  state.all = list;
  const shown = list.filter((s) => !s.hidden);
  for (const s of shown) {
    const t = tiles.get(s.id) || makeTile(s);
    t.session = s;
  }
  for (const [id, t] of tiles) {
    if (!shown.some((s) => s.id === id)) {
      t.term.dispose();
      t.el.remove();
      tiles.delete(id);
    }
  }
  const before = state.order;
  state.order = shown.map((s) => s.id);
  if (!state.order.includes(state.focusId)) {
    const was = Math.max(0, before.indexOf(state.focusId));
    state.focusId = state.order[Math.min(was, state.order.length - 1)] ?? null;
    if (state.focusId) setTimeout(() => setFocus(state.focusId), 0);
  }
  render();
  if (pendingFocus && tiles.has(pendingFocus)) {
    setFocus(pendingFocus);
    pendingFocus = null;
  }
  if (!$('#modal').hidden && $('#modal').dataset.kind === 'list') drawList();
}

let pendingFocus = null;

api.onHost((msg) => {
  if (msg.t === 'hello') {
    // A new helper: the tiles of the one before have nothing behind them any more.
    for (const t of tiles.values()) {
      t.term.dispose();
      t.el.remove();
    }
    tiles.clear();
    state.order = [];
    render();
  } else if (msg.t === 'restored') {
    if (msg.main && tiles.has(msg.main)) {
      state.mainId = msg.main;
      render();
    }
    if (msg.focus && tiles.has(msg.focus)) setFocus(msg.focus);
    if (msg.count) flash(`Reopened ${msg.count} agent${msg.count === 1 ? '' : 's'} from last time`);
  } else if (msg.t === 'sessions') {
    applySessions(msg.list);
    if (msg.warning) flash(msg.warning, true, 8000);
  } else if (msg.t === 'data') {
    tiles.get(msg.id)?.term.write(msg.d);
  } else if (msg.t === 'reset') {
    tiles.get(msg.id)?.term.reset();
  } else if (msg.t === 'exit') {
    const t = tiles.get(msg.id);
    if (!t) return;
    t.exited = true;
    t.over?.remove();
    t.over = el('div', 'over');
    t.over.append(el('div', '', `Ended${msg.code ? ` (code ${msg.code})` : ''}.`));
    const again = el('button', '', 'Start it again');
    again.addEventListener('click', () => restart(msg.id));
    t.over.append(again);
    t.body.append(t.over);
  } else if (msg.t === 'flash') {
    flash(msg.text);
  } else if (msg.t === 'settings') {
    drawSettings(msg);
  } else if (msg.t === 'history') {
    list.history = msg.list;
    list.loaded = true;
    if (!$('#modal').hidden && $('#modal').dataset.kind === 'list') drawList();
  } else if (msg.t === 'goto') {
    if (tiles.has(msg.id) && !msg.later) goTo(msg.id);
    else pendingFocus = msg.id;
  }
});

// ─────────────────────────────── dialogs ───────────────────────────────

function closeModal() {
  const m = $('#modal');
  m.hidden = true;
  m.dataset.kind = '';
  m.replaceChildren();
  setFocus(state.focusId);
}

function openLaunch() {
  const m = $('#modal');
  m.replaceChildren();
  m.dataset.kind = 'launch';
  const d = el('div', 'dialog');
  d.append(el('h2', '', 'Start an agent in a new tile'));
  const input = el('input');
  input.type = 'text';
  input.placeholder = 'claude   ·   codex   ·   claude --resume   ·   gemini   ·   aider   ·   zsh';
  input.value = localStorage.getItem('lastLaunch') || '';
  d.append(input, el('div', 'hint', 'Runs in your home folder; start with "cd ~/project && …" for another. Enter starts it, Esc cancels.'));
  m.append(d);
  m.hidden = false;
  input.focus();
  input.select();
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return closeModal();
    if (e.key !== 'Enter' || !input.value.trim()) return;
    const cmd = input.value.trim();
    localStorage.setItem('lastLaunch', cmd);
    api.send({ t: 'launch', cmd });
    closeModal();
    flash(`Starting ${cmd}…`);
  });
}

// ─────────────────────────────── the agent list ───────────────────────────────
// Running sessions first, then every past one, Claude Code and Codex together. A running
// one goes to its tile; a past one opens again in a new tile, in its own folder.

const list = { cursor: 0, filter: 'all', query: '', history: [], loaded: false, rows: [] };

function openList() {
  const m = $('#modal');
  m.dataset.kind = 'list';
  m.hidden = false;
  list.query = '';
  list.cursor = 0;
  api.send({ t: 'history' });
  drawList(true);
}

const ago = (ms) => {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 90) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)} d ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

function listRows() {
  const q = list.query.trim().toLowerCase();
  const toolOf = (x) => (String(x.id).startsWith('codex-') || x.tool === 'codex' ? 'codex' : x.launched ? 'other' : 'claude');
  const match = (x) =>
    (list.filter === 'all' || toolOf(x) === list.filter) &&
    (!q || `${x.name} ${x.cwd} ${x.prompt || ''}`.toLowerCase().includes(q));
  const running = state.all.filter(match).map((s) => ({ kind: 'running', s, tool: toolOf(s) }));
  const open = new Set(state.all.map((s) => s.sessionId || s.id));
  const past = list.history
    .filter((h) => !h.tileId && !open.has(h.sessionId) && match(h))
    .map((h) => ({ kind: 'past', h, tool: h.tool }));
  return [...running, ...past];
}

function drawList(focusSearch = false) {
  const m = $('#modal');
  const keep = m.querySelector('.search');
  const hadFocus = keep && document.activeElement === keep;
  m.replaceChildren();
  const d = el('div', 'dialog agents');
  const top = el('div', 'agentsTop');
  const search = el('input', 'search');
  search.type = 'text';
  search.placeholder = 'Search sessions by name, folder or first message';
  search.value = list.query;
  search.addEventListener('input', () => {
    list.query = search.value;
    list.cursor = 0;
    drawList();
  });
  const filters = el('div', 'filters');
  for (const [key, label] of [['all', 'All'], ['claude', 'Claude'], ['codex', 'Codex']]) {
    const b = el('button', list.filter === key ? 'on' : '', label);
    b.addEventListener('click', () => {
      list.filter = key;
      list.cursor = 0;
      drawList();
    });
    filters.append(b);
  }
  top.append(search, filters);
  d.append(top);

  list.rows = listRows();
  list.cursor = Math.min(list.cursor, Math.max(0, list.rows.length - 1));
  const rows = el('div', 'rows');
  let section = '';
  list.rows.forEach((r, i) => {
    const title = r.kind === 'running' ? 'Running' : 'History';
    if (title !== section) {
      section = title;
      rows.append(el('div', 'section', title));
    }
    const row = el('div', `row${i === list.cursor ? ' cur' : ''}`);
    const x = r.kind === 'running' ? r.s : r.h;
    const dot = el('span', 'dot');
    dot.style.background = r.kind === 'running' ? (STATE_COLORS[x.status] ?? colorOf(x.id)) : '#3a3a44';
    const badge = el('span', `badge ${r.tool}`, r.tool === 'codex' ? 'Codex' : r.tool === 'claude' ? 'Claude' : 'Started here');
    const main = el('div', 'rowMain');
    main.append(el('div', 'name', x.name));
    const sub = el('div', 'meta', [shortPath(x.cwd), r.kind === 'running' ? x.label : ago(x.updatedAt)].filter(Boolean).join('  ·  '));
    main.append(sub);
    const action = el(
      'span',
      'action',
      r.kind === 'running' ? (x.hidden ? 'Show' : 'Go to tile') : 'Open in a new tile',
    );
    row.append(dot, badge, main, action);
    // Only a mouse that moves takes the highlight: a row that appears under a resting
    // pointer must not undo the arrow keys.
    row.addEventListener('mousemove', () => {
      if (list.cursor !== i) moveCursor(i);
    });
    row.addEventListener('click', () => pick(r));
    rows.append(row);
  });
  if (!list.loaded) rows.append(el('div', 'section', 'History · loading…'));
  else if (!list.rows.length) rows.append(el('div', 'none', list.query ? 'Nothing matches.' : 'No sessions yet.'));
  d.append(rows, el('div', 'hint', 'Type to search · ↑↓ and Enter, or click · Tab switches All / Claude / Codex · Esc closes'));
  m.append(d);
  rows.querySelector('.row.cur')?.scrollIntoView({ block: 'nearest' });
  if (focusSearch || hadFocus || !keep) {
    search.focus();
    search.setSelectionRange(search.value.length, search.value.length);
  }
}

// ─────────────────────────────── notifications ───────────────────────────────

function openSettings() {
  const m = $('#modal');
  m.dataset.kind = 'settings';
  m.hidden = false;
  m.replaceChildren(el('div', 'dialog', ''));
  api.send({ t: 'settings' });
}

function switchRow(label, hint, on, flip) {
  const row = el('div', 'setRow');
  const text = el('div', 'setText');
  text.append(el('div', 'setLabel', label));
  if (hint) text.append(el('div', 'setHint', hint));
  const sw = el('button', `switch${on ? ' on' : ''}`);
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-checked', String(on));
  sw.addEventListener('click', () => flip(!on));
  row.append(text, sw);
  return row;
}

function drawSettings({ settings: s, url, qr }) {
  const m = $('#modal');
  if (m.hidden || m.dataset.kind !== 'settings') return;
  const save = (patch) => api.send({ t: 'settings', patch });
  const d = el('div', 'dialog settings');
  d.append(el('h2', '', 'Notifications'));
  const body = el('div', 'setBody');
  body.append(switchRow('On this Mac', 'A notification when you are in another app; click it to go to the agent.', s.desktop, (v) => save({ desktop: v })));

  const when = el('div', 'setRow');
  const wt = el('div', 'setText');
  wt.append(el('div', 'setLabel', 'Tell me when an agent'));
  const chips = el('div', 'chips');
  for (const [key, label] of [['waiting', 'needs me'], ['done', 'finishes'], ['failed', 'fails']]) {
    const c = el('button', `chip${s.on[key] ? ' on' : ''}`, label);
    c.addEventListener('click', () => save({ on: { [key]: !s.on[key] } }));
    chips.append(c);
  }
  wt.append(chips);
  when.append(wt);
  body.append(when);

  body.append(switchRow('On my phone', 'Through ntfy, a free app with no account. Off until you turn it on.', s.phone, (v) => save({ phone: v })));
  if (s.phone) {
    const phone = el('div', 'phone');
    if (qr) {
      const img = document.createElement('img');
      img.src = qr;
      img.alt = 'QR code to subscribe on your phone';
      phone.append(img);
    }
    const steps = el('div', 'steps');
    steps.append(
      el('div', '', '1. Install ntfy on your phone (App Store or Google Play).'),
      el('div', '', '2. Scan this code with the phone camera, or in ntfy tap + and add this topic:'),
    );
    const topic = el('code', 'topic', s.topic);
    steps.append(topic);
    steps.append(el('div', 'setHint', `Anyone who knows the topic can read these, so it is random. What is sent: an agent's name and that it needs you, finished or failed, through ${s.server.replace(/^https?:\/\//, '')}.`));
    const actions = el('div', 'actions');
    const fresh = el('button', '', 'New private topic');
    fresh.addEventListener('click', () => save({ newTopic: true }));
    const server = el('input');
    server.type = 'text';
    server.value = s.server;
    server.title = 'Your own ntfy server, if you run one';
    server.addEventListener('change', () => save({ server: server.value.trim() || 'https://ntfy.sh' }));
    actions.append(fresh, server);
    steps.append(actions);
    phone.append(steps);
    body.append(phone);
  }
  d.append(body);
  const foot = el('div', 'setFoot');
  const test = el('button', 'primary', 'Send a test');
  test.addEventListener('click', () => api.send({ t: 'testNotify' }));
  const done = el('button', '', 'Done');
  done.addEventListener('click', closeModal);
  foot.append(test, done);
  d.append(foot);
  m.replaceChildren(d);
}

/** Highlight another row, without redrawing the list. */
function moveCursor(i) {
  const rows = [...document.querySelectorAll('#modal .row')];
  if (!rows.length) return;
  list.cursor = Math.max(0, Math.min(rows.length - 1, i));
  rows.forEach((r, k) => r.classList.toggle('cur', k === list.cursor));
  rows[list.cursor].scrollIntoView({ block: 'nearest' });
}

function pick(r) {
  closeModal();
  if (r.kind === 'running') return goTo(r.s.id);
  api.send({ t: 'resume', tool: r.h.tool, sessionId: r.h.sessionId, cwd: r.h.cwd, name: r.h.name });
  flash(`Opening ${r.h.name}…`);
}

function goTo(id) {
  const s = state.all.find((x) => x.id === id);
  if (!s) return;
  if (s.hidden) {
    api.send({ t: 'show', id, shown: true });
    pendingFocus = id;
  } else setFocus(id);
}

$('#modal').addEventListener('mousedown', (e) => {
  if (e.target === $('#modal')) closeModal();
});

// ─────────────────────────────── keys and buttons ───────────────────────────────

document.addEventListener(
  'keydown',
  (e) => {
    const m = $('#modal');
    if (!m.hidden && m.dataset.kind === 'list') {
      const n = list.rows.length;
      if (e.key === 'Escape') closeModal();
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        return moveCursor(list.cursor + (e.key === 'ArrowDown' ? 1 : -1));
      } else if (e.key === 'Enter') return void (e.preventDefault(), list.rows[list.cursor] && pick(list.rows[list.cursor]));
      else if (e.key === 'Tab') {
        const order = ['all', 'claude', 'codex'];
        list.filter = order[(order.indexOf(list.filter) + (e.shiftKey ? 2 : 1)) % 3];
        list.cursor = 0;
      } else return; // typing goes to the search box
      e.preventDefault();
      return drawList();
    }
    if (!m.hidden && m.dataset.kind === 'settings' && e.key === 'Escape') return closeModal();
    if (!m.hidden || !e.metaKey) return;
    // Typing a tile's name: ⌘ arrows move in the text, not between tiles.
    if (document.activeElement?.classList.contains('renameInput')) return;
    // ⌘1 to ⌘9: that tile. ⌘ arrows: the tile in that direction.
    if (/^[1-9]$/.test(e.key) && !e.shiftKey) {
      e.preventDefault();
      return setFocus(state.order[Number(e.key) - 1]);
    }
    const dir = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[e.key];
    if (dir && e.altKey === false) {
      e.preventDefault();
      move(dir);
    }
  },
  true,
);

api.onCommand((c) => {
  if (c.t === 'launch') openLaunch();
  else if (c.t === 'list') openList();
  else if (c.t === 'close') closeTile();
  else if (c.t === 'rename') {
    if (state.focusId) startRename(state.focusId);
    else flash('No tile to rename');
  }
  else if (c.t === 'cycle') cycle(c.step);
  else if (c.t === 'view') setView(c.view);
  else if (c.t === 'zoom') toggleZoom();
  else if (c.t === 'toMain') makeMain();
  else if (c.t === 'settings') openSettings();
  else if (c.t === 'refresh') {
    refreshAll();
    flash('Redrew every tile');
  } else if (c.t === 'pip') {
    state.pip = !state.pip;
    localStorage.setItem('pip', state.pip ? '1' : '0');
    render();
  } else if (c.t === 'font') {
    state.font = Math.min(24, Math.max(9, state.font + c.step));
    localStorage.setItem('font', String(state.font));
    for (const t of tiles.values()) t.term.options.fontSize = state.font;
    render();
  } else if (c.t === 'waiting') {
    const at = Math.max(0, state.order.indexOf(state.focusId));
    const n = state.order.length;
    for (let k = 1; k <= n; k++) {
      const id = state.order[(at + k) % n];
      if (tiles.get(id)?.session.status === 'waiting') return setFocus(id);
    }
    flash('No agent is waiting for you');
  }
});

document.querySelectorAll('#views button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
$('#pip').addEventListener('click', () => api.onCommand && document.dispatchEvent(new Event('pip')));
document.addEventListener('pip', () => {
  state.pip = !state.pip;
  localStorage.setItem('pip', state.pip ? '1' : '0');
  render();
});
$('#list').addEventListener('click', openList);
$('#bell').addEventListener('click', openSettings);
$('#refresh').addEventListener('click', () => {
  refreshAll();
  flash('Redrew every tile');
});
$('#launch').addEventListener('click', openLaunch);
window.addEventListener('resize', () => render());
// Dropped somewhere that is not a tile: do not open the file in the window.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

render();
