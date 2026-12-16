// The agentgrid window. Every tile is a real terminal (xterm.js) connected to its
// session through the helper; the layout comes from the terminal version's layout.js.

import { Terminal } from '../../node_modules/@xterm/xterm/lib/xterm.mjs';
import { FitAddon } from '../../node_modules/@xterm/addon-fit/lib/addon-fit.mjs';
import { Unicode11Addon } from '../../node_modules/@xterm/addon-unicode11/lib/addon-unicode11.mjs';
import { computeLayout, neighbor } from '../../src/layout.js';

const api = window.agentgrid;
const $ = (sel) => document.querySelector(sel);
const area = $('#area');

// Each session's own colour while it works; the state's colour when it needs saying.
const SESSION_COLORS = ['#5fafff', '#af87ff', '#00d7d7', '#ff87d7', '#87afff', '#d787ff', '#87afaf', '#d7af87', '#afafff', '#5fafaf', '#d7d7ff', '#87d7ff'];
const STATE_COLORS = { waiting: '#ffd700', done: '#5faf5f', failed: '#ff5f5f' };
const MARK = { working: '●', waiting: '▲', done: '✓', failed: '✗', idle: '·' };
const CELL_W = 8; // layout units, roughly a character, so layout.js's limits mean the same here
const CELL_H = 17;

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
  const zoom = el('button', '', 'Full');
  const close = el('button', '', '✕');
  zoom.title = 'Fill the window (⌘↩)';
  close.title = 'Hide this tile, or close an agent started here (⌘W)';
  head.append(num, name, cwd, status, zoom, close);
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
  term.attachCustomKeyEventHandler((e) => !e.metaKey);

  const t = { el: root, head, num, name, cwd, status, note, body, term, fit, opened: false, exited: false, session: s, over: null };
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
    api.send({ t: 'open', id, cols, rows });
  } else {
    api.send({ t: 'resize', id, cols, rows });
  }
}

function restart(id) {
  const t = tiles.get(id);
  if (!t) return;
  t.exited = false;
  t.over?.remove();
  t.over = null;
  t.term.reset();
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
  t.el.querySelector('.head button').textContent = state.view === 'single' ? 'Tiles' : 'Full';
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
  const layout = n ? computeLayout(n, W, H, state.view, big, state.pip) : { rects: [], visible: [], blank: null };
  state.layout = layout;
  const px = (r) => {
    const sx = area.clientWidth / W;
    const sy = area.clientHeight / H;
    const gap = 3;
    return {
      left: `${Math.round(r.x * sx) + gap}px`,
      top: `${Math.round(r.y * sy) + gap}px`,
      width: `${Math.round(r.w * sx) - gap * 2}px`,
      height: `${Math.round(r.h * sy) - gap * 2}px`,
    };
  };
  for (const [id, t] of tiles) {
    const i = state.order.indexOf(id);
    const shown = i >= 0 && layout.visible.includes(i);
    t.el.classList.toggle('hiddenTile', !shown);
    if (!shown) continue;
    Object.assign(t.el.style, px(layout.rects[i]));
    paintTile(i, t);
  }
  if (layout.blank) {
    const b = el('div', 'blank', 'blank tile · put your picture-in-picture here');
    Object.assign(b.style, px(layout.blank));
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

function setFocus(id, takeKeys = true) {
  if (!id || !tiles.has(id)) return;
  const changed = state.focusId !== id;
  state.focusId = id;
  if (changed) {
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
  if (msg.t === 'sessions') {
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

let listCursor = 0;
function openList() {
  const m = $('#modal');
  m.dataset.kind = 'list';
  listCursor = Math.max(0, state.all.findIndex((s) => s.id === state.focusId));
  m.hidden = false;
  drawList();
}

function drawList() {
  const m = $('#modal');
  m.replaceChildren();
  const d = el('div', 'dialog');
  const shownCount = state.all.filter((s) => !s.hidden).length;
  d.append(el('h2', '', `Agents · ${shownCount} of ${state.all.length} shown`));
  const rows = el('div', 'rows');
  state.all.forEach((s, i) => {
    const row = el('div', `row${i === listCursor ? ' cur' : ''}`);
    const box = el('input');
    box.type = 'checkbox';
    box.checked = !s.hidden;
    box.title = 'Show or hide its tile';
    box.addEventListener('click', (e) => {
      e.stopPropagation();
      api.send({ t: 'show', id: s.id, shown: box.checked });
    });
    const dot = el('span', 'dot');
    dot.style.background = STATE_COLORS[s.status] ?? colorOf(s.id);
    const kind = s.launched ? 'started here' : s.id.startsWith('codex-') ? 'Codex' : s.kind === 'background' ? 'Claude background' : 'Claude Code';
    row.append(box, dot, el('span', 'name', s.name), el('span', 'kind', `${kind} · ${s.label}`), el('span', 'cwd', shortPath(s.cwd)));
    row.addEventListener('click', () => goTo(s.id));
    rows.append(row);
  });
  d.append(rows, el('div', 'hint', '↑↓ move · Enter or click goes to it · Space shows or hides · Esc closes. Claude\'s own agent list: + New, then "claude agents".'));
  m.append(d);
}

function goTo(id) {
  const s = state.all.find((x) => x.id === id);
  closeModal();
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
      const n = state.all.length;
      if (e.key === 'Escape') closeModal();
      else if (e.key === 'ArrowDown') listCursor = Math.min(n - 1, listCursor + 1);
      else if (e.key === 'ArrowUp') listCursor = Math.max(0, listCursor - 1);
      else if (e.key === 'Enter') return void (e.preventDefault(), goTo(state.all[listCursor]?.id));
      else if (e.key === ' ') {
        const s = state.all[listCursor];
        if (s) api.send({ t: 'show', id: s.id, shown: s.hidden });
      } else return;
      e.preventDefault();
      return drawList();
    }
    if (!m.hidden || !e.metaKey) return;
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
  else if (c.t === 'cycle') cycle(c.step);
  else if (c.t === 'view') setView(c.view);
  else if (c.t === 'zoom') toggleZoom();
  else if (c.t === 'toMain') {
    if (state.view !== 'main') setView('main');
    state.mainId = state.focusId;
    render();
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
$('#launch').addEventListener('click', openLaunch);
window.addEventListener('resize', () => render());
// Dropped somewhere that is not a tile: do not open the file in the window.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

render();
