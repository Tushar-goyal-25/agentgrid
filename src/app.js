// The grid itself: keeps one tile per agent, draws them, and routes keys and mouse.

import { StringDecoder } from 'node:string_decoder';
import { Pane } from './pane.js';
import { capacity, computeLayout, neighbor, VIEWS } from './layout.js';
import { InputParser, takeKey } from './input.js';
import { renderBufferRow } from './render.js';
import { statusOf } from './sessions.js';
import { copyToClipboard } from './clipboard.js';
import { canOpenWindows, openWindow } from './windows.js';
import { clean, fit, strWidth, truncate } from './util.js';

const TOP = 1; // rows taken by the top bar
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const VIEW_LABEL = { grid: 'grid', main: 'main + side', single: 'one agent' };

// 256-colour styles, so the chrome looks the same in every terminal.
const C = {
  bar: '48;5;234',
  barText: '38;5;245;48;5;234',
  brand: '1;38;5;231;48;5;234',
  focus: '1;38;5;231;48;5;25',
  plain: '38;5;250;48;5;236',
  dim: '38;5;244;48;5;236',
  alert: '1;38;5;16;48;5;220',
  divider: '38;5;238',
  message: '38;5;245',
  box: '38;5;252;48;5;236',
  boxTitle: '1;38;5;231;48;5;236',
};
const STATUS_FG = { working: 75, waiting: 220, done: 78, failed: 203, idle: 245 };
const STATUS_MARK = { waiting: '▲', done: '✓', failed: '✗', idle: '·' };

const style = (sgr, text) => `\x1b[0;${sgr}m${text}`;

export class App {
  /**
   * @param {object} o
   * @param {{ list: () => Promise<object[]>, command: (s: object) => object, dispose?: () => void }} o.provider
   * @param {{ char: string, label: string }} o.leader
   * @param {number} o.tiles          most agent tiles in one window; 0 fits as many as stay readable
   * @param {number} o.subTiles       the same, for sub-agent tiles
   * @param {number} o.page           which window this is, from 0
   * @param {boolean} o.autoWindows   open further windows when agents overflow
   * @param {boolean} o.autoClose     quit once this window has had no agents for a while
   * @param {(page: number, sub: object|null) => string[]} o.windowArgv command line for another window
   */
  constructor(o) {
    this.provider = o.provider;
    this.leader = o.leader;
    this.view = o.view;
    this.lastTiled = o.view === 'single' ? 'grid' : o.view;
    this.mainTiles = o.tiles;
    this.subTiles = o.subTiles;
    // { id, name } when this window shows one agent's sub-agents rather than the agents.
    this.currentSub = o.currentSub || null;
    this.tiles = this.currentSub ? o.subTiles : o.tiles;
    this.label = clean(o.label);
    this.stack = []; // where "back" returns to after showing sub-agents in this window
    this.gen = 0; // bumped when the source of tiles changes, to drop late answers
    this.titleRegions = new Map(); // id -> clickable parts of that tile's title
    this.page = o.page;
    this.autoWindows = o.autoWindows;
    this.autoClose = o.autoClose;
    this.windowArgv = o.windowArgv;
    this.windowCmd = o.windowCmd;
    this.interval = o.interval;
    this.mouse = o.mouse;
    this.pip = Boolean(o.pip); // keep one tile empty, for a floating video to sit over
    this.truecolor = o.truecolor;
    this.stdin = o.stdin || process.stdin;
    this.stdout = o.stdout || process.stdout;

    this.parser = new InputParser({ leader: o.leader.char, shiftArrows: o.shiftArrows });
    this.decoder = new StringDecoder('utf8');

    this.all = []; // every agent, oldest first
    this.sessions = new Map(); // id -> session, for this window's agents
    this.order = []; // ids shown in this window, in tile order
    this.panes = new Map(); // id -> Pane
    this.focusId = null;
    this.layout = computeLayout(0, 0, 0, this.view, 0);
    this.fitted = 0; // how many tiles this window took on the last check
    this.frozenPer = 0; // the count held while overflow windows are open
    this.refitTimer = null;
    this.opened = []; // opened[k]: window k has been asked for since it last emptied

    this.loaded = false;
    this.error = '';
    this.emptyPolls = 0;
    this.leaderPending = false;
    this.helpOpen = false;
    this.promptText = null; // the command being typed for a new agent, while the prompt is open
    this.quitArmed = 0; // when q was pressed with agents started here still running
    this.flashText = '';
    this.flashUntil = 0;
    this.sel = null;
    this.forwarding = null;
    this.lastTitleClick = { id: null, at: 0 };
    this.topRegions = [];

    this.frame = 0;
    this.prev = [];
    this.rowCache = new Map();
    this.drawTimer = null;
    this.flushTimer = null;
    this.timers = [];
    this.polling = false;
    this.stopped = false;
  }

  // ───────────────────────────── lifecycle ─────────────────────────────

  start() {
    this.W = this.stdout.columns || 80;
    this.H = this.stdout.rows || 24;
    this.stdin.setRawMode(true);
    this.stdin.resume();
    let setup = '\x1b[?1049h\x1b[2J\x1b[?25l\x1b[?2004h';
    if (this.mouse) setup += '\x1b[?1000h\x1b[?1002h\x1b[?1006h';
    setup += `\x1b]2;agentgrid${this.page ? ` · window ${this.page + 1}` : ''}\x07`;
    this.stdout.write(setup);

    this.onData = (buf) => {
      clearTimeout(this.flushTimer);
      this.handle(this.parser.feed(this.decoder.write(buf)));
      // A lone Esc looks like the start of a longer sequence: wait a moment, then
      // pass it on.
      if (this.parser.waiting) {
        this.flushTimer = setTimeout(() => this.handle(this.parser.flush()), 30);
      }
    };
    this.onResize = () => {
      this.W = this.stdout.columns || 80;
      this.H = this.stdout.rows || 24;
      this.prev = [];
      this.stdout.write('\x1b[0m\x1b[2J');
      this.relayout();
      // Dragging a window's edge sends many sizes: only once it settles may agents
      // move to or from another window.
      clearTimeout(this.refitTimer);
      this.refitTimer = setTimeout(() => this.refit(), 400);
    };
    this.onEnd = () => this.stop(0);
    this.stdin.on('data', this.onData);
    this.stdin.on('end', this.onEnd);
    this.stdout.on('resize', this.onResize);

    this.timers.push(setInterval(() => this.poll(), this.interval));
    this.timers.push(
      setInterval(() => {
        this.frame++;
        const busy = this.order.some((id) => statusOf(this.sessions.get(id)).key === 'working');
        if (busy || this.flashText) this.schedule();
      }, 120),
    );
    this.schedule();
    this.poll();
  }

  stop(code = 0, message = '') {
    if (this.stopped) return;
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    clearTimeout(this.drawTimer);
    clearTimeout(this.flushTimer);
    clearTimeout(this.refitTimer);
    this.stdin.off('data', this.onData);
    this.stdin.off('end', this.onEnd);
    this.stdout.off('resize', this.onResize);
    for (const pane of this.panes.values()) pane.dispose();
    this.panes.clear();
    try {
      for (const p of [this.provider, ...this.stack.map((f) => f.provider)]) p.dispose?.();
    } catch {
      // Nothing useful to do about a temp folder that will not delete.
    }
    let restore = '\x1b[?2004l';
    if (this.mouse) restore += '\x1b[?1006l\x1b[?1002l\x1b[?1000l';
    restore += '\x1b[0m\x1b[?25h\x1b[?1049l';
    this.stdout.write(restore);
    try {
      this.stdin.setRawMode(false);
    } catch {
      // The terminal has already gone.
    }
    this.stdin.pause();
    if (message) console.error(message);
    process.exitCode = code;
    // Give the restore sequence a moment to reach the terminal before leaving.
    setTimeout(() => process.exit(code), 20);
  }

  // ───────────────────────────── agents ─────────────────────────────

  async poll() {
    if (this.polling || this.stopped) return;
    this.polling = true;
    const gen = this.gen;
    try {
      const all = await this.provider.list();
      if (this.stopped || gen !== this.gen) return;
      this.error = '';
      this.apply(all);
      this.manageWindows(this.pages);
      this.emptyPolls = this.order.length ? 0 : this.emptyPolls + 1;
      if (this.autoClose && this.emptyPolls >= 3) this.stop(0);
    } catch (err) {
      // Keep the tiles already open: one failed check should not blank the screen.
      if (gen === this.gen) this.error = err.message;
    } finally {
      if (gen === this.gen) this.loaded = true;
      this.polling = false;
      this.schedule();
    }
  }

  /** Take a fresh list of agents: open tiles for new ones, close tiles for gone ones. */
  apply(all, { quiet = false } = {}) {
    const firstLoad = !this.loaded;
    this.all = all;
    // If the agents this window was paging through have gone, fall back to the last
    // window that still has some. (A window opened for the overflow closes instead.)
    if (!this.autoClose && this.page >= this.pages) this.page = this.pages - 1;
    const per = this.perWindow;
    this.fitted = per;
    // Agents started here always keep their tile in this window: a tile that goes away
    // stops its program. The agents found on their own share out the rest of the room.
    const own = all.filter((s) => s.launched);
    const found = all.filter((s) => !s.launched);
    const share = this.shareFor(per, own.length);
    const mine = [...found.slice(this.page * share, (this.page + 1) * share), ...own];
    const ids = mine.map((s) => s.id);
    const before = this.order;

    this.sessions = new Map(mine.map((s) => [s.id, s]));
    for (const [id, pane] of this.panes) {
      if (!this.sessions.has(id)) {
        pane.dispose();
        this.panes.delete(id);
        this.rowCache.delete(id);
        this.titleRegions.delete(id);
        if (this.sel?.id === id) this.sel = null;
        if (this.forwarding?.id === id) this.forwarding = null;
      }
    }
    if (!firstLoad && !quiet) {
      const arrived = mine.filter((s) => !before.includes(s.id));
      if (arrived.length === 1) this.flash(`New agent: ${truncate(clean(arrived[0].name), 30)}`);
      else if (arrived.length > 1) this.flash(`${arrived.length} new agents`);
    }
    const changed = ids.length !== before.length || ids.some((id, i) => id !== before[i]);
    if (!ids.includes(this.focusId)) {
      // Stay on the same tile position when the focused agent goes away.
      const was = before.indexOf(this.focusId);
      this.focusId = ids.length ? ids[Math.min(Math.max(was, 0), ids.length - 1)] : null;
    }
    this.order = ids;
    if (changed) this.relayout();
  }

  manageWindows(pages) {
    if (!this.autoWindows) return;
    if (pages <= 1) this.frozenPer = 0;
    else if (!this.frozenPer) this.frozenPer = this.perWindow;
    const upto = Math.max(pages, this.opened.length);
    for (let k = 1; k < upto; k++) {
      if (k >= pages) {
        this.opened[k] = false;
      } else if (!this.opened[k]) {
        // Asked for once per overflow: if you close that window, it stays closed
        // until its agents are gone and new ones overflow again.
        this.opened[k] = true;
        this.openPage(k);
      }
    }
  }

  async openPage(k) {
    const here = `${this.leader.label} ] shows them here`;
    if (!canOpenWindows(this.windowCmd)) {
      this.flash(`More than ${this.perWindow} here: ${here}`, 8000);
      return;
    }
    // That window holds none started here, so it takes this window's share of the
    // found agents: the two then split them the same way.
    const own = this.all.filter((s) => s.launched).length;
    const ok = await openWindow(this.windowArgv(k, this.currentSub, this.shareFor(this.perWindow, own)), this.windowCmd);
    if (this.stopped) return;
    if (ok) this.flash(`Opened window ${k + 1} for the rest`, 5000);
    else this.flash(`Could not open window ${k + 1}: ${here}`, 8000);
  }

  /**
   * How many tiles this window takes: the fixed limit when one was set, otherwise every
   * agent while their tiles stay readable. Counted for the grid in every view, so
   * switching views never moves agents to another window.
   */
  get perWindow() {
    // While other windows hold the overflow, keep the count they were opened with, so a
    // resize here never shows an agent twice or in no window at all.
    if (this.frozenPer) return this.frozenPer;
    return this.tiles || capacity(this.W || 80, Math.max(1, (this.H || 24) - TOP), 'grid', this.pip);
  }

  /** Room left for the agents found on their own once those started here have theirs. */
  shareFor(per, own) {
    return Math.max(1, per - own);
  }

  get pages() {
    const own = this.all.filter((s) => s.launched).length;
    return Math.max(1, Math.ceil((this.all.length - own) / this.shareFor(this.perWindow, own)));
  }

  // ───────────────────────────── agents started here ─────────────────────────────

  openPrompt() {
    if (!this.provider.launch) {
      this.flash(this.stack.length ? 'New agents start from the agents view: b goes back to it' : 'New agents start from window 1');
      return;
    }
    this.promptText = '';
    this.schedule();
  }

  /** Keys typed while the new-agent prompt is open. */
  promptKey(ev) {
    if (ev.type === 'leader') {
      this.promptText = null;
    } else if (ev.type === 'data') {
      for (const ch of ev.data.replace(/\x1b\[[0-9;]*[A-Za-z~]/g, '')) {
        if (ch === '\r' || ch === '\n') {
          const cmd = this.promptText;
          this.promptText = null;
          this.launchAgent(cmd);
          break;
        } else if (ch === '\x1b' || ch === '\x03') {
          this.promptText = null;
          break;
        } else if (ch === '\x7f' || ch === '\b') {
          this.promptText = [...this.promptText].slice(0, -1).join('');
        } else if (ch === '\x15') {
          this.promptText = '';
        } else if (ch >= ' ') {
          this.promptText += ch;
        }
      }
    }
    this.schedule();
  }

  /** Start any terminal program (codex, gemini, aider, a shell) in a tile of its own. */
  launchAgent(cmd) {
    const session = this.provider.launch?.(cmd);
    if (!session) return;
    this.apply([...this.all, { ...session }], { quiet: true });
    this.setFocus(session.id);
    this.flash(`Started ${truncate(clean(session.name), 30)}: it stops when agentgrid quits`, 5000);
  }

  /** Stop an agent started here and take its tile away. */
  closeAgent(id) {
    const s = this.sessions.get(id);
    if (!s?.launched) {
      this.flash(s ? 'Only agents started here can be closed: the others keep running on their own' : 'No agent here');
      return;
    }
    this.provider.close(id);
    this.apply(this.all.filter((x) => x.id !== id), { quiet: true });
    this.flash(`Closed ${truncate(clean(s.name), 30)}`);
  }

  get runningHere() {
    return [...this.panes.entries()].filter(([id, p]) => this.sessions.get(id)?.launched && !p.exited).length;
  }

  quit() {
    const n = this.runningHere;
    if (n && Date.now() - this.quitArmed > 5000) {
      this.quitArmed = Date.now();
      this.flash(`${n} agent${n > 1 ? 's' : ''} started here will stop: ${this.leader.label} q again to quit`, 5000);
      return;
    }
    this.stop(0);
  }

  /** Take or give back agents when the room for tiles has changed. */
  refit() {
    if (this.stopped) return;
    if (this.loaded && this.perWindow !== this.fitted) {
      this.apply(this.all, { quiet: true });
      this.manageWindows(this.pages);
    }
    this.relayout();
  }

  setPage(page) {
    const next = ((page % this.pages) + this.pages) % this.pages;
    if (next === this.page) return;
    this.page = next;
    this.focusId = null;
    this.apply(this.all, { quiet: true });
    this.schedule();
  }

  // ───────────────────────────── sub-agents ─────────────────────────────

  /**
   * Show the agents an agent started for itself: in another window, or in this one
   * when `here` is set or no window can be opened.
   */
  async openSub(session, here = false) {
    if (!session) return;
    const name = truncate(clean(session.name), 28);
    const child = this.provider.children?.(session);
    if (!child || (!session.sub && !session.subRecent)) {
      this.flash(`${name} has no sub-agents running`);
      return;
    }
    const sub = { id: child.key, name: clean(session.name) };
    if (!here && canOpenWindows(this.windowCmd)) {
      const ok = await openWindow(this.windowArgv(0, sub), this.windowCmd);
      if (this.stopped) return;
      if (ok) {
        this.flash(`Opened ${name}'s sub-agents in another window`, 5000);
        return;
      }
    }
    // Showing them here replaces every tile, and an agent started here does not survive
    // losing its tile: it would stop now and start over on the way back.
    if (this.all.some((s) => s.launched)) {
      this.flash(`Close the agents started here (${this.leader.label} x) to show sub-agents in this window`, 6000);
      return;
    }
    this.stack.push({
      provider: this.provider,
      label: this.label,
      page: this.page,
      focusId: this.focusId,
      currentSub: this.currentSub,
      tiles: this.tiles,
    });
    this.swap({ provider: child.provider, label: `sub-agents of ${sub.name}`, page: 0, focusId: null, currentSub: sub, tiles: this.subTiles });
  }

  back() {
    const prev = this.stack.pop();
    if (prev) this.swap(prev);
    else this.flash('Nothing to go back to');
  }

  /** Change what this window shows tiles of. */
  swap({ provider, label, page, focusId, currentSub, tiles }) {
    this.gen++;
    for (const pane of this.panes.values()) pane.dispose();
    this.panes.clear();
    this.rowCache.clear();
    this.titleRegions.clear();
    this.provider = provider;
    this.label = clean(label);
    this.page = page;
    this.focusId = focusId;
    this.currentSub = currentSub;
    this.tiles = tiles;
    this.frozenPer = 0;
    this.all = [];
    this.sessions = new Map();
    this.order = [];
    this.opened = [];
    this.loaded = false;
    this.error = '';
    this.emptyPolls = 0;
    this.sel = null;
    this.forwarding = null;
    this.polling = false;
    this.relayout();
    this.poll();
  }

  // ───────────────────────────── layout and focus ─────────────────────────────

  focusIndex() {
    return Math.max(0, this.order.indexOf(this.focusId));
  }

  focused() {
    return this.focusId ? this.panes.get(this.focusId) : undefined;
  }

  relayout() {
    const areaH = Math.max(0, this.H - TOP);
    this.layout = computeLayout(this.order.length, this.W, areaH, this.view, this.focusIndex(), this.pip);
    this.order.forEach((id, i) => {
      const r = this.layout.rects[i];
      const cols = r.w;
      const rows = r.h - 1;
      const pane = this.panes.get(id);
      if (pane) {
        pane.resize(cols, rows);
      } else {
        this.panes.set(
          id,
          new Pane({
            id,
            command: this.provider.command(this.sessions.get(id)),
            cols,
            rows,
            onDirty: () => this.schedule(),
            onBell: () => this.stdout.write('\x07'),
          }),
        );
      }
    });
    this.sel = null;
    this.schedule();
  }

  setFocus(id) {
    if (!id || id === this.focusId || !this.sessions.has(id)) return;
    this.focusId = id;
    this.sel = null;
    // In these two views the focused agent decides the geometry.
    if (this.view !== 'grid') this.relayout();
    this.schedule();
  }

  cycle(step) {
    const n = this.order.length;
    if (n < 2) return;
    this.setFocus(this.order[(this.focusIndex() + step + n) % n]);
  }

  focusDir(dir) {
    if (this.view === 'single') {
      this.cycle(dir === 'left' || dir === 'up' ? -1 : 1);
      return;
    }
    const to = neighbor(this.layout, this.focusIndex(), dir);
    if (to >= 0) this.setFocus(this.order[to]);
  }

  togglePip() {
    this.pip = !this.pip;
    this.refit();
    if (!this.pip) this.flash('Blank tile off');
    else if (this.view === 'single') this.flash('Blank tile on: it shows in the grid and main views');
    else if (!this.layout.blank) this.flash('Blank tile on, once there is room: the agents need this space');
    else this.flash('Blank tile on: put your picture-in-picture video over it');
  }

  nextWaiting() {
    const n = this.order.length;
    for (let k = 1; k <= n; k++) {
      const id = this.order[(this.focusIndex() + k) % n];
      if (statusOf(this.sessions.get(id)).key === 'waiting') {
        this.setFocus(id);
        return;
      }
    }
    this.flash('No agent is waiting for you');
  }

  setView(view) {
    if (view === this.view) return;
    if (view !== 'single') this.lastTiled = view;
    this.view = view;
    this.relayout();
  }

  toggleZoom() {
    this.setView(this.view === 'single' ? this.lastTiled : 'single');
  }

  cycleView() {
    this.setView(VIEWS[(VIEWS.indexOf(this.view) + 1) % VIEWS.length]);
  }

  flash(text, ms = 3000) {
    this.flashText = text;
    this.flashUntil = Date.now() + ms;
    this.schedule();
  }

  // ───────────────────────────── input ─────────────────────────────

  handle(events) {
    for (const ev of events) {
      if (this.stopped) return;
      if (this.helpOpen) {
        // Any key or click closes the help; it is not passed on.
        if (ev.type !== 'mouse' || (!ev.release && !ev.motion && !ev.wheel)) {
          this.helpOpen = false;
          this.leaderPending = false;
          this.schedule();
        }
        continue;
      }
      if (this.promptText !== null) {
        if (ev.type !== 'mouse') this.promptKey(ev);
        continue;
      }
      if (ev.type === 'mouse') {
        this.onMouse(ev);
        continue;
      }
      if (this.leaderPending) {
        this.leaderPending = false;
        this.schedule();
        if (ev.type === 'leader') {
          this.send(this.leader.char); // pressed twice: the agent gets the key itself
        } else if (ev.type === 'shift-arrow') {
          this.focusDir(ev.dir);
        } else if (ev.type === 'data') {
          const [key, rest] = takeKey(ev.data);
          this.command(key);
          if (rest && !this.stopped) this.send(rest);
        }
        continue;
      }
      if (ev.type === 'leader') {
        this.leaderPending = true;
        this.schedule();
      } else if (ev.type === 'shift-arrow') {
        this.focusDir(ev.dir);
      } else if (ev.type === 'paste-start' || ev.type === 'paste-end') {
        const pane = this.focused();
        if (pane && !pane.exited && pane.term.modes.bracketedPasteMode) pane.write(ev.raw);
      } else if (ev.type === 'data') {
        this.send(ev.data);
      }
    }
  }

  /** Hand typed input to the focused agent, unchanged. */
  send(data) {
    const pane = this.focused();
    if (!pane) return;
    if (pane.exited) {
      if (data.includes('\r')) {
        pane.spawn();
        this.schedule();
      }
      return;
    }
    if (pane.scrollOffset) {
      pane.scrollOffset = 0;
      pane.version++;
    }
    if (this.sel) this.sel = null;
    // Some programs ask for arrow keys in their "application" form.
    if (pane.term.modes.applicationCursorKeysMode) {
      data = data.replace(/\x1b\[([ABCDHF])/g, '\x1bO$1');
    }
    pane.write(data);
    this.schedule();
  }

  command(key) {
    if (/^[0-9]$/.test(key)) {
      const number = key === '0' ? 10 : Number(key);
      const id = this.order[number - 1];
      if (id) this.setFocus(id);
      else this.flash(`There is no tile ${number} in this window`);
      return;
    }
    const pane = this.focused();
    switch (key) {
      case 'left':
      case 'right':
      case 'up':
      case 'down':
        return this.focusDir(key);
      case 'h':
        return this.focusDir('left');
      case 'j':
        return this.focusDir('down');
      case 'k':
        return this.focusDir('up');
      case 'l':
        return this.focusDir('right');
      case 'n':
      case 'tab':
        return this.cycle(1);
      case 'p':
      case 'shift-tab':
        return this.cycle(-1);
      case 'w':
        return this.nextWaiting();
      case 'e':
        return this.togglePip();
      case 'z':
      case 'enter':
        return this.toggleZoom();
      case 'g':
        return this.setView('grid');
      case 'm':
        return this.setView('main');
      case ' ':
        return this.cycleView();
      case ']':
        return this.pages > 1 ? this.setPage(this.page + 1) : this.flash('There is only one window of agents');
      case '[':
        return this.pages > 1 ? this.setPage(this.page - 1) : this.flash('There is only one window of agents');
      case 's':
        return void this.openSub(this.sessions.get(this.focusId));
      case 'S':
        return void this.openSub(this.sessions.get(this.focusId), true);
      case 'c':
        return this.openPrompt();
      case 'x':
        return this.closeAgent(this.focusId);
      case 'b':
        return this.back();
      case 'u':
        if (pane?.scrollBy(Math.max(1, Math.floor(pane.rows / 2)))) this.schedule();
        return;
      case 'd':
        if (pane?.scrollBy(-Math.max(1, Math.floor(pane.rows / 2)))) this.schedule();
        return;
      case 'r':
        if (pane?.exited) pane.spawn();
        this.prev = [];
        return this.schedule();
      case '?':
        this.helpOpen = true;
        return this.schedule();
      case 'q':
        return this.quit();
      case 'esc':
        return;
      default:
        this.flash(`Nothing on that key: ${this.leader.label} ? lists the commands`);
    }
  }

  /** Which tile, and which part of it, is at a screen position. */
  hit(x, y) {
    for (const i of this.layout.visible) {
      const r = this.layout.rects[i];
      const top = r.y + TOP;
      if (x >= r.x && x < r.x + r.w && y >= top && y < top + r.h) {
        const id = this.order[i];
        return { id, pane: this.panes.get(id), part: y === top ? 'title' : 'body', col: x - r.x, row: y - top - 1 };
      }
    }
    return null;
  }

  /** A screen position as a cell of one given tile, clamped to its edges. */
  cellIn(id, x, y) {
    const i = this.order.indexOf(id);
    const r = this.layout.rects[i];
    const pane = this.panes.get(id);
    if (!r || !pane) return null;
    return {
      pane,
      col: Math.max(0, Math.min(pane.cols - 1, x - r.x)),
      row: Math.max(0, Math.min(pane.rows - 1, y - (r.y + TOP) - 1)),
    };
  }

  forwardMouse(pane, col, row, ev) {
    const mode = pane.term.modes.mouseTrackingMode;
    if (mode === 'none' || pane.exited) return;
    if (ev.motion && mode !== 'drag' && mode !== 'any') return;
    if (ev.release && mode === 'x10') return;
    if (pane.sgrMouse) {
      pane.write(`\x1b[<${ev.code};${col + 1};${row + 1}${ev.release ? 'm' : 'M'}`);
    } else if (col < 222 && row < 222) {
      const code = ev.release ? (ev.code & ~3) | 3 : ev.code;
      pane.write(`\x1b[M${String.fromCharCode(32 + code, 33 + col, 33 + row)}`);
    }
  }

  onMouse(ev) {
    if (ev.wheel) {
      const hit = this.hit(ev.x, ev.y);
      if (!hit || hit.part !== 'body' || hit.pane.exited) return;
      const pane = hit.pane;
      const up = ev.button === 0;
      if (pane.term.modes.mouseTrackingMode !== 'none') {
        this.forwardMouse(pane, hit.col, hit.row, ev);
      } else if (pane.term.buffer.active.type === 'alternate') {
        // A full-screen program without mouse support: scroll it with arrow keys.
        const app = pane.term.modes.applicationCursorKeysMode;
        pane.write((app ? (up ? '\x1bOA' : '\x1bOB') : up ? '\x1b[A' : '\x1b[B').repeat(3));
      } else if (pane.scrollBy(up ? 3 : -3)) {
        this.schedule();
      }
      return;
    }

    if (this.sel?.dragging) {
      const at = this.cellIn(this.sel.id, ev.x, ev.y);
      if (!at) {
        this.sel = null;
        return;
      }
      if (ev.motion) {
        const line = at.pane.lineAt(at.row);
        if (line !== this.sel.b.line || at.col !== this.sel.b.col) {
          this.sel.b = { col: at.col, line };
          this.sel.moved = true;
          this.schedule();
        }
      } else if (ev.release) {
        this.sel.dragging = false;
        if (this.sel.moved) this.copySelection();
        else this.sel = null;
        this.schedule();
      }
      return;
    }

    if (this.forwarding) {
      const at = this.cellIn(this.forwarding.id, ev.x, ev.y);
      if (at) this.forwardMouse(at.pane, at.col, at.row, ev);
      if (ev.release || !at) this.forwarding = null;
      return;
    }
    if (ev.motion || ev.release) return;

    // A button press.
    if (this.sel) {
      this.sel = null;
      this.schedule();
    }
    if (ev.y < TOP) {
      if (ev.button !== 0) return;
      const region = this.topRegions.find((r) => ev.x >= r.x0 && ev.x < r.x1);
      if (region) region.action();
      return;
    }
    const hit = this.hit(ev.x, ev.y);
    if (!hit) return;
    const wasFocused = hit.id === this.focusId;
    if (hit.part === 'title') {
      const part = (this.titleRegions.get(hit.id) || []).find((r) => hit.col >= r.x0 && hit.col < r.x1);
      if (part) {
        part.action();
        return;
      }
      const now = Date.now();
      const double = this.lastTitleClick.id === hit.id && now - this.lastTitleClick.at < 450;
      this.lastTitleClick = { id: double ? null : hit.id, at: now };
      this.setFocus(hit.id);
      if (double) this.toggleZoom();
      return;
    }
    if (!wasFocused) {
      this.setFocus(hit.id); // the first click on a tile only moves focus to it
      return;
    }
    const pane = hit.pane;
    if (pane.exited) return;
    if (pane.term.modes.mouseTrackingMode !== 'none') {
      this.forwardMouse(pane, hit.col, hit.row, ev);
      this.forwarding = { id: hit.id };
      return;
    }
    if (ev.button === 0) {
      const at = { col: hit.col, line: pane.lineAt(hit.row) };
      this.sel = { id: hit.id, a: at, b: { ...at }, dragging: true, moved: false };
    }
  }

  /** The selection's two ends in reading order. */
  selRange() {
    const { a, b } = this.sel;
    return a.line < b.line || (a.line === b.line && a.col <= b.col) ? [a, b] : [b, a];
  }

  copySelection() {
    const pane = this.panes.get(this.sel.id);
    if (!pane) return;
    const buf = pane.term.buffer.active;
    const [s, e] = this.selRange();
    let text = '';
    for (let l = s.line; l <= e.line; l++) {
      const line = buf.getLine(l);
      if (!line) continue;
      const from = l === s.line ? s.col : 0;
      const to = l === e.line ? e.col + 1 : pane.cols;
      // A line that only wrapped at the tile's edge is one line of text.
      const wraps = l < e.line && buf.getLine(l + 1)?.isWrapped;
      text += line.translateToString(!wraps, from, to);
      if (l < e.line && !wraps) text += '\n';
    }
    if (!text.trim()) return;
    copyToClipboard(text, (s2) => this.stdout.write(s2)).then(() => {
      if (!this.stopped) this.flash(`Copied ${text.length} character${text.length === 1 ? '' : 's'}`);
    });
  }

  // ───────────────────────────── drawing ─────────────────────────────

  schedule() {
    if (this.drawTimer || this.stopped) return;
    this.drawTimer = setTimeout(() => {
      this.drawTimer = null;
      this.draw();
    }, 12);
  }

  mark(st) {
    return st.key === 'working' ? SPIN[this.frame % SPIN.length] : STATUS_MARK[st.key];
  }

  topBar() {
    const W = this.W;
    this.topRegions = [];
    if (this.promptText !== null) {
      const head = ' ▦ new agent ❯ ';
      const tail = ' Enter starts · Esc cancels ';
      const room = Math.max(1, W - strWidth(head) - strWidth(tail) - 1);
      // Keep the end of a long command in view, where the typing is.
      let text = this.promptText;
      while (strWidth(text) > room - 1) text = [...text].slice(1).join('');
      return (
        style(C.brand, head) +
        style(C.focus, fit(`${text}█`, room)) +
        style(C.bar, ' ') +
        style(C.barText, fit(tail, Math.max(0, W - strWidth(head) - room - 1))) +
        '\x1b[0m'
      );
    }
    const brandText = ` ▦ agentgrid ${this.label ? `· ${truncate(this.label, Math.max(8, Math.floor(W / 4)))} ` : ''}`;

    // Right side, built first so the tabs know how much room is left.
    const right = [];
    if (this.stack.length) right.push({ text: ' ‹ back ', sgr: C.plain, action: () => this.back() });
    if (this.pages > 1) {
      const waitingElsewhere = this.all.filter(
        (s) => !this.sessions.has(s.id) && statusOf(s).key === 'waiting',
      ).length;
      right.push({
        text: ` window ${this.page + 1}/${this.pages}${waitingElsewhere ? ` ▲${waitingElsewhere}` : ''} `,
        sgr: waitingElsewhere ? C.alert : C.plain,
        action: () => this.setPage(this.page + 1),
      });
    }
    right.push({ text: ` ${VIEW_LABEL[this.view]} `, sgr: C.plain, action: () => this.cycleView() });
    let hint;
    if (this.leaderPending) hint = { text: ` ${this.leader.label} then a key · ? for the list `, sgr: C.focus };
    else if (this.error) hint = { text: ` ${this.error} `, sgr: C.alert };
    else if (this.flashText) hint = { text: ` ${this.flashText} `, sgr: C.focus };
    else hint = { text: ` ${this.leader.label} ? help `, sgr: C.barText, action: () => { this.helpOpen = true; this.schedule(); } };
    right.push(hint);

    const brandW = strWidth(brandText);
    let rightW = right.reduce((w, r) => w + strWidth(r.text) + 1, 0);
    if (brandW + rightW > W) {
      // Too narrow for everything: the message matters most.
      right.splice(0, right.length - 1);
      hint.text = truncate(hint.text, Math.max(0, W - brandW - 1));
      rightW = strWidth(hint.text) + 1;
    }

    const n = this.order.length;
    const room = Math.max(0, W - brandW - rightW);
    // Each tab is " N name M " plus a gap.
    const nameW = n ? Math.max(0, Math.min(22, Math.floor(room / n) - 7)) : 0;

    let out = style(C.brand, brandText);
    let x = brandW;
    this.order.forEach((id, i) => {
      const s = this.sessions.get(id);
      const st = statusOf(s);
      const focused = id === this.focusId;
      const name = nameW >= 3 ? ` ${truncate(clean(s.name), nameW)}` : '';
      const label = ` ${i + 1}${name} `;
      const mark = `${this.mark(st)} `;
      const w = strWidth(label) + strWidth(mark) + 1;
      if (x + w > W - rightW) return;
      const base = focused ? C.focus : st.key === 'waiting' ? C.alert : C.plain;
      const markSgr = focused || st.key === 'waiting' ? base : `38;5;${STATUS_FG[st.key]};48;5;236`;
      out += style(base, label) + style(markSgr, mark) + style(C.bar, ' ');
      this.topRegions.push({ x0: x, x1: x + w - 1, action: () => this.setFocus(id) });
      x += w;
    });
    const gap = Math.max(0, W - x - rightW);
    out += style(C.bar, ' '.repeat(gap));
    x += gap;
    for (const r of right) {
      const w = strWidth(r.text);
      out += style(C.bar, ' ') + style(r.sgr, r.text);
      if (r.action) this.topRegions.push({ x0: x + 1, x1: x + 1 + w, action: r.action });
      x += w + 1;
    }
    return `${out}\x1b[0m`;
  }

  paneTitle(index, id, width) {
    const s = this.sessions.get(id);
    const pane = this.panes.get(id);
    const st = statusOf(s);
    const focused = id === this.focusId;
    const base = st.key === 'waiting' ? C.alert : focused ? C.focus : C.plain;
    const link = `4;${base}`; // underlined: it can be clicked

    let badge = pane.exited ? ' closed ' : ` ${this.mark(st)} ${st.label} `;
    if (pane.scrollOffset) badge = ` ↑${pane.scrollOffset}${badge}`;
    const badgeSgr =
      st.key === 'waiting' || focused || pane.exited ? base : `38;5;${STATUS_FG[st.key]};48;5;236`;

    // Two things to click: the tile's sub-agents, and making it fill the window.
    const single = this.view === 'single';
    let zoom = this.order.length > 1 || (this.layout.blank && !single) ? (single ? ' tiles ' : ' full ') : '';
    const subs = s.sub || 0;
    let sub = subs ? ` ${subs} sub-agent${subs === 1 ? '' : 's'} ` : s.subRecent ? ' sub-agents ' : '';

    // When the tile is narrow, shorten the least important parts first, keeping room
    // for a readable piece of the agent's name.
    const name = clean(s.name);
    const lead = `${focused ? '▌' : ' '}${index + 1} `;
    const needed = strWidth(lead) + Math.min(strWidth(name), 18);
    const used = () => strWidth(badge) + strWidth(zoom) + strWidth(sub);
    const tight = () => used() + needed > width;
    const scrolled = pane.scrollOffset ? ` ↑${pane.scrollOffset}` : '';
    if (tight() && st.key === 'waiting' && !pane.exited) badge = `${scrolled} ${this.mark(st)} needs you `;
    if (tight() && sub) sub = subs ? ` +${subs} ` : ' + ';
    if (tight() && zoom) zoom = single ? ' ▤ ' : ' □ ';
    if (tight()) badge = pane.exited ? ' ' : ` ${this.mark(st)} `;
    if (tight()) sub = '';
    if (tight()) zoom = '';
    if (tight()) badge = '';

    const leftW = Math.max(0, width - used());
    const regions = [];
    let x = leftW;
    if (sub) regions.push({ x0: x, x1: x + strWidth(sub), action: () => void this.openSub(s) });
    x += strWidth(sub) + strWidth(badge);
    if (zoom) {
      regions.push({
        x0: x,
        x1: x + strWidth(zoom),
        action: () => {
          this.setFocus(id);
          this.toggleZoom();
        },
      });
    }
    this.titleRegions.set(id, regions);

    const folder = clean(s.cwd).split('/').filter(Boolean).pop() || '';
    const tail = style(link, sub) + style(badgeSgr, badge) + style(link, zoom) + '\x1b[0m';
    const withFolder = `${lead}${name}  ${folder}`;
    if (folder && strWidth(withFolder) <= leftW) {
      // Room for both: the folder goes in quieter text.
      const folderSgr = st.key === 'waiting' || focused ? base : C.dim;
      const pad = ' '.repeat(leftW - strWidth(withFolder));
      return style(base, lead + name) + style(folderSgr, `  ${folder}${pad}`) + tail;
    }
    return style(base, fit(lead + name, leftW)) + tail;
  }

  /** The painted rows of one tile's terminal, reused until something changes. */
  paneRows(id, pane) {
    const cached = this.rowCache.get(id);
    // Mid-update (the program said "hold on, I am redrawing"): keep the last full frame.
    if (cached && pane.term.modes.synchronizedOutputMode && Date.now() - cached.at < 300) return cached.rows;
    const sel = this.sel?.id === id ? this.sel : null;
    const selKey = sel ? `${sel.a.line},${sel.a.col},${sel.b.line},${sel.b.col}` : '';
    const key = `${pane.version}|${pane.scrollOffset}|${pane.cols}x${pane.rows}|${selKey}`;
    if (cached && cached.key === key) return cached.rows;

    const buf = pane.term.buffer.active;
    const range = sel ? this.selRange() : null;
    const rows = [];
    for (let y = 0; y < pane.rows; y++) {
      const l = pane.lineAt(y);
      let cols = null;
      if (range && l >= range[0].line && l <= range[1].line) {
        cols = [l === range[0].line ? range[0].col : 0, l === range[1].line ? range[1].col : pane.cols - 1];
      }
      rows.push(renderBufferRow(l >= 0 ? buf.getLine(l) : undefined, pane.cols, pane.cell, this.truecolor, cols));
    }
    this.rowCache.set(id, { key, rows, at: Date.now() });
    return rows;
  }

  centred(lines, width, height, sgr) {
    const rows = [];
    const top = Math.max(0, Math.floor((height - lines.length) / 2));
    for (let y = 0; y < height; y++) {
      const text = truncate(lines[y - top] ?? '', width);
      const left = Math.max(0, Math.floor((width - strWidth(text)) / 2));
      rows.push(style(sgr, ' '.repeat(left) + text + ' '.repeat(Math.max(0, width - left - strWidth(text)))) + '\x1b[0m');
    }
    return rows;
  }

  helpLines() {
    const L = this.leader.label;
    return [
      ['Switch agent', 'Shift + arrow keys'],
      ['', 'click a tile, or its tab in the top bar'],
      ['', `${L} then 1-9 (0 for tile 10) · ${L} then an arrow · ${L} n / p`],
      ['Next agent waiting', `${L} w`],
      ['Start an agent', `${L} c  then any command: codex, gemini, aider, a shell`],
      ['', `${L} x  closes one you started (they stop when agentgrid quits)`],
      ['Blank tile', `${L} e  empty tile for a PiP video (--pip)`],
      ['Full window', `${L} z, or click "full" on a tile ("tiles" brings the rest back)`],
      ['Views', `${L} g  grid      ${L} m  main + side      ${L} space  cycle`],
      ['Sub-agents', `${L} s  the focused agent's sub-agents, in another window`],
      ['', `${L} S  the same, in this window      ${L} b  back`],
      ['', 'or click "n sub-agents" on a tile'],
      ['Windows', `${L} ]  next      ${L} [  previous`],
      ['Scroll back', `mouse wheel · ${L} u / d`],
      ['Copy', 'drag across text: it is copied when you let go'],
      ['Closed tile', 'Enter reattaches it'],
      ['Quit', `${L} q  (Claude Code background agents keep running)`],
      ['', ''],
      ['', 'Every other key goes to the focused agent unchanged.'],
    ];
  }

  drawHelp(put) {
    const lines = this.helpLines();
    const keyW = Math.max(...lines.map(([k]) => strWidth(k)));
    const bodyW = Math.max(...lines.map(([, v]) => strWidth(v)));
    const w = Math.min(this.W - 2, keyW + bodyW + 7);
    const h = Math.min(this.H - TOP, lines.length + 4);
    if (w < 20 || h < 5) return;
    const x = Math.floor((this.W - w) / 2);
    const y = TOP + Math.max(0, Math.floor((this.H - TOP - h) / 2));
    const inner = w - 2;
    put(y, x, style(C.box, `╭${'─'.repeat(inner)}╮`) + '\x1b[0m');
    put(y + 1, x, style(C.box, '│') + style(C.boxTitle, fit('  agentgrid keys', inner)) + style(C.box, '│') + '\x1b[0m');
    put(y + 2, x, style(C.box, `│${' '.repeat(inner)}│`) + '\x1b[0m');
    for (let i = 0; i < h - 4; i++) {
      const [k, v] = lines[i];
      put(
        y + 3 + i,
        x,
        style(C.box, '│') +
          style(C.boxTitle, `  ${fit(k, keyW)}   `) +
          style(C.box, `${fit(v, inner - keyW - 5)}│`) +
          '\x1b[0m',
      );
    }
    put(y + h - 1, x, style(C.box, `╰${'─'.repeat(inner)}╯`) + '\x1b[0m');
  }

  draw() {
    if (this.stopped) return;
    if (this.flashText && Date.now() > this.flashUntil) this.flashText = '';
    const W = this.W;
    const H = this.H;
    const rows = Array.from({ length: H }, () => '');
    const put = (y, x, s) => {
      if (y >= 0 && y < H) rows[y] += `\x1b[${y + 1};${x + 1}H${s}`;
    };

    put(0, 0, this.topBar());
    let cursor = null;

    if (!this.order.length) {
      let lines;
      if (!this.loaded) lines = ['Looking for agents…'];
      else if (this.error) lines = [this.error, '', 'Trying again every few seconds.', `${this.leader.label} q quits.`];
      else if (this.provider.empty && this.page === 0) lines = [...this.provider.empty, '', `${this.leader.label} q quits.`];
      else if (this.page > 0)
        lines = [`No agents in window ${this.page + 1} right now.`, '', `${this.leader.label} [ goes back to the previous window.`];
      else
        lines = [
          'No background agents are running.',
          '',
          'Start one and it gets a tile here on its own:',
          'claude --bg "your prompt"    or    /bg inside a session',
          '',
          `Or ${this.leader.label} c starts any agent here: codex, gemini, aider...`,
          '',
          `${this.leader.label} q quits.`,
        ];
      this.centred(lines, W, H - TOP, C.message).forEach((s, y) => put(TOP + y, 0, s));
    } else {
      for (const i of this.layout.visible) {
        const id = this.order[i];
        const r = this.layout.rects[i];
        const pane = this.panes.get(id);
        const top = r.y + TOP;
        put(top, r.x, this.paneTitle(i, id, r.w));
        const body = pane.exited
          ? this.centred(
              this.sessions.get(id)?.launched
                ? [pane.exitText, '', 'Press Enter to start it again,', `or ${this.leader.label} x to close the tile.`]
                : [pane.exitText, '', 'Press Enter to reattach.'],
              r.w,
              r.h - 1,
              C.message,
            )
          : this.paneRows(id, pane);
        for (let y = 0; y < r.h - 1; y++) put(top + 1 + y, r.x, body[y] ?? `\x1b[0m${' '.repeat(r.w)}`);
        if (id === this.focusId && !pane.exited && !pane.cursorHidden && pane.scrollOffset === 0) {
          const buf = pane.term.buffer.active;
          if (buf.cursorY < r.h - 1) cursor = { x: r.x + Math.min(buf.cursorX, r.w - 1), y: top + 1 + buf.cursorY };
        }
      }
      const b = this.layout.blank;
      if (b) for (let y = 0; y < b.h; y++) put(b.y + TOP + y, b.x, `\x1b[0m${' '.repeat(b.w)}`);
      for (const d of this.layout.dividers) {
        for (let y = 0; y < d.h; y++) put(d.y + TOP + y, d.x, style(C.divider, '│') + '\x1b[0m');
      }
    }
    if (this.helpOpen) {
      this.drawHelp(put);
      cursor = null;
    }

    let out = '';
    for (let y = 0; y < H; y++) {
      if (rows[y] !== this.prev[y]) out += rows[y];
    }
    this.prev = rows;
    const cursorKey = cursor ? `${cursor.x},${cursor.y}` : 'hidden';
    if (!out && cursorKey === this.cursorKey) return;
    this.cursorKey = cursorKey;
    // ?2026 asks the terminal to show the frame in one go; terminals without it ignore it.
    out = `\x1b[?2026h\x1b[?25l${out}`;
    if (cursor) out += `\x1b[${cursor.y + 1};${cursor.x + 1}H\x1b[?25h`;
    this.stdout.write(`${out}\x1b[?2026l`);
  }
}
