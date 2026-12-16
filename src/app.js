// The grid itself: keeps one tile per agent, draws them, and routes keys and mouse.

import { StringDecoder } from 'node:string_decoder';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('.', import.meta.url));
const STARTED = Date.now();
/** True once agentgrid's own code has changed since this copy started: it runs the old code until restarted. */
function codeChanged() {
  try {
    return fs.readdirSync(SRC).some((f) => f.endsWith('.js') && fs.statSync(SRC + f).mtimeMs > STARTED);
  } catch {
    return false;
  }
}
import { Pane } from './pane.js';
import { capacity, computeLayout, neighbor, VIEWS } from './layout.js';
import { InputParser, takeKey } from './input.js';
import { renderBufferRow } from './render.js';
import { statusOf } from './sessions.js';
import { copyToClipboard } from './clipboard.js';
import { canOpenWindows, openWindow } from './windows.js';
import { attachedElsewhere, focusProcess } from './focus.js';
import { clean, droppedPaths, fit, strWidth, truncate } from './util.js';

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
  edge: '38;5;240',
  edgeFocus: '1;38;5;75',
  edgeAlert: '1;38;5;220',
  field: '38;5;252;48;5;235',
  fieldHint: '38;5;243;48;5;235',
};
const STATUS_FG = { working: 75, waiting: 220, done: 78, failed: 203, idle: 245 };
const STATUS_MARK = { waiting: '▲', done: '✓', failed: '✗', idle: '·' };
// Each session's own outline colour (256-colour codes), given out in turn. None of them is
// the yellow, green or red the outline turns for "needs you", "done" or "failed".
const SESSION_COLORS = [75, 141, 44, 212, 111, 177, 109, 180, 147, 73, 189, 117];
const STATE_EDGE = { waiting: 220, done: 71, failed: 203 };
// Thin rounded lines, and heavy ones for the selected tile.
const LINES = { thin: ['╭', '╮', '╰', '╯', '─', '│'], heavy: ['┏', '┓', '┗', '┛', '━', '┃'] };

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
    this.hidden = new Set(o.hidden || []); // agents you chose not to show
    this.onHidden = o.onHidden; // called with the hidden ids when the choice changes
    this.everyone = []; // every agent found, shown or not
    this.picker = null; // { cursor } while the choose-agents list is open
    this.readOnlyHintAt = 0;
    this.readHidden = o.readHidden; // reads the saved choice, which other windows may change
    this.drafts = new Map(); // id -> the message being typed in that tile's box
    this.live = null; // { id, name, pane } while a background agent is open live, full window
    this.warnedTwice = new Set(); // sessions already reported as open in two windows
    this.pointer = null; // { x, y, at }: where the mouse was last seen
    this.mainId = null; // the agent in the main spot of main + side
    this.outdated = false; // its code changed since it started
    this.colors = new Map(); // session id -> its own outline colour
    this.claudeBin = o.claudeBin || 'claude';
    this.outdatedTimer = setInterval(() => {
      if (!this.outdated && codeChanged()) {
        this.outdated = true;
        this.schedule();
      }
    }, 10000);
    this.outdatedTimer.unref?.();
    this.pasteBuf = null; // text of a paste still arriving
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
    // Clicks and drags only. Reporting every move (1003) is off, and switched off first in
    // case an older version left it on: with it, Terminal.app's mouse stopped working.
    // A dropped file goes to the tile last clicked or selected.
    if (this.mouse) setup += '\x1b[?1003l\x1b[?1000h\x1b[?1002h\x1b[?1006h';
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
      this.live?.pane.resize(Math.max(2, this.W - 2), Math.max(1, this.H - TOP - 2));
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
    clearInterval(this.outdatedTimer);
    if (this.live) {
      clearInterval(this.live.timer);
      this.live.pane.dispose();
    }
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
    // 1003 is switched off too, for a terminal left with it on by an older version.
    if (this.mouse) restore += '\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l';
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
      // Every window reads the same saved choice, so they agree on what is shown.
      if (this.readHidden) this.hidden = new Set(this.readHidden());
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
  apply(everyone, { quiet = false } = {}) {
    const firstLoad = !this.loaded;
    // An agent started here (claude or codex in a tile) is also reported by Claude Code
    // or Codex: keep its own tile and drop the second, watched copy.
    const started = everyone.filter((s) => s.launched);
    const pids = new Set(started.map((s) => this.panes.get(s.id)?.proc?.pid).filter(Boolean).map(String));
    // A Codex started here is matched to the one session that began in its folder within
    // seconds of it; any other Codex session there is somebody else's and keeps its tile.
    const twins = new Set();
    for (const l of started.filter((x) => x.program === 'codex')) {
      const launchedAt = Math.floor(Number(l.startedAt) / 1000);
      const match = everyone.find(
        (s) =>
          String(s.id).startsWith('codex-') &&
          !twins.has(s.id) &&
          s.cwd === l.cwd &&
          Math.abs((Number(s.startedAt) || 0) - launchedAt) < 15000,
      );
      if (match) twins.add(match.id);
    }
    everyone = everyone.filter((s) => s.launched || !(twins.has(s.id) || (s.pid && pids.has(String(s.pid)))));
    this.everyone = everyone;
    for (const s of everyone) {
      if (s.copies > 1 && !this.warnedTwice.has(s.id)) {
        this.warnedTwice.add(s.id);
        this.flash(`${truncate(clean(s.name), 24)} is open in ${s.copies} windows: close all but one, or they scramble each other`, 8000);
      }
    }
    const all = everyone.filter((s) => s.launched || !this.hidden.has(s.id));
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
    let remade = false;
    for (const [id, pane] of this.panes) {
      // A session that went from its own terminal to a followed conversation, or back
      // (it was opened, or closed, in another window): its tile starts again the new way.
      const s = this.sessions.get(id);
      const swapped = s && !s.launched && pane.watchMode !== undefined && pane.watchMode !== Boolean(s.watch);
      if (!s || swapped) {
        if (swapped) remade = true;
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
    if (changed || remade) this.relayout();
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

  /**
   * Pass an agent's bell on, at most once every few seconds: with several agents each
   * ringing, a terminal with a visual bell would otherwise flash over and over.
   */
  bell() {
    const now = Date.now();
    if (now - (this.lastBell || 0) < 5000) return;
    this.lastBell = now;
    this.stdout.write('\x07');
  }

  // ───────────────────────────── talking to agents ─────────────────────────────

  /** How a message typed in a tile reaches its agent: 'queue', 'live', or not at all. */
  canMessage(s) {
    if (!s?.watch) return null;
    if (String(s.id).startsWith('codex-')) return 'queue';
    if (s.kind === 'background' && this.provider.attachCommand) return 'live';
    return null;
  }

  /** Keys typed into a tile that follows a transcript go to its message box. */
  typeInBox(s, data) {
    // A transcript tile has no program to take arrow keys: they move between tiles.
    const [first, more] = takeKey(data);
    if (!more && this.navKey(first)) return;
    if (!this.canMessage(s)) {
      if (data.includes('\r')) return void this.jumpTo(s);
      if (Date.now() - this.readOnlyHintAt > 4000) {
        this.readOnlyHintAt = Date.now();
        this.flash(`${truncate(clean(s.name), 24)} runs in its own window: Enter jumps to it`, 4000);
      }
      return;
    }
    let draft = this.drafts.get(s.id) || '';
    while (data) {
      const [key, rest] = takeKey(data);
      data = rest;
      if (key === 'enter' && this.pasting) {
        if (!draft.endsWith(' ')) draft += ' '; // a pasted line break joins the lines
      } else if (key === 'enter') {
        const text = draft.trim();
        draft = '';
        if (text) void this.deliver(s, text);
      } else if (key === '\x7f' || key === '\b') draft = [...draft].slice(0, -1).join('');
      else if (key === '\x15' || key === 'esc') draft = '';
      else if ([...key].length === 1 && key >= ' ') draft += key;
    }
    this.drafts.set(s.id, draft);
    this.schedule();
  }

  async deliver(s, text) {
    const name = truncate(clean(s.name), 28);
    if (this.canMessage(s) === 'queue') {
      this.flash(`Sending to ${name}…`);
      const ok = await this.provider.send(s, text);
      if (this.stopped) return;
      this.flash(ok ? `Queued for ${name}: Codex takes it next` : `Could not queue it for ${name} (codex queue failed)`, 5000);
      return;
    }
    await this.sendQuietly(s, text);
  }

  /**
   * Send a message to a Claude Code background agent without opening it: attach out of
   * sight, type the message in once it has drawn, press Enter, and let go. The view stays
   * as it is, and the reply shows up in the agent's tile. Letting go of an attach leaves
   * the agent running.
   */
  async sendQuietly(s, text) {
    const name = truncate(clean(s.name), 28);
    const cmd = this.provider.attachCommand?.(s);
    if (!cmd) return void this.flash(`${name} cannot be sent messages from here`);
    const other = await attachedElsewhere(s.id);
    if (this.stopped) return;
    if (other) {
      // Typing through a second attach would resize the window it is open in.
      this.drafts.set(s.id, text);
      this.schedule();
      this.flash(`${name} is open in another window: type it there (${this.leader.label} o switches to it)`, 6000);
      return;
    }
    this.sending = (this.sending || 0) + 1;
    this.flash(`Sending to ${name}…`, 10000);
    const r = this.layout.rects[this.order.indexOf(s.id)];
    const size = r ? this.inner(s.id, r) : { w: 100, h: 30 };
    const pane = new Pane({
      id: `send:${s.id}`,
      command: cmd,
      cols: Math.max(40, size.w),
      rows: Math.max(10, size.h),
      onDirty: () => {},
      onBell: () => {},
    });
    const started = Date.now();
    let seen = pane.version;
    let quietSince = started;
    const ok = await new Promise((resolve) => {
      const timer = setInterval(() => {
        if (pane.exited) return clearInterval(timer), resolve(false);
        const now = Date.now();
        if (pane.version !== seen) {
          seen = pane.version;
          quietSince = now;
        }
        // Wait for the session to finish drawing, so the message lands in its input.
        if ((now - started > 1500 && now - quietSince > 700) || now - started > 8000) {
          clearInterval(timer);
          // As a paste, so a dropped image's path arrives as an image.
          pane.write(pane.term.modes.bracketedPasteMode ? `\x1b[200~${text}\x1b[201~` : text);
          setTimeout(() => {
            if (!pane.exited) pane.write('\r');
            setTimeout(() => resolve(!pane.exited), 1200);
          }, 300);
        }
      }, 150);
    });
    pane.dispose();
    this.sending--;
    if (this.stopped) return;
    if (!ok) this.drafts.set(s.id, text); // keep it, so nothing typed is lost
    this.flash(ok ? `Sent to ${name}: its reply shows in the tile` : `Could not reach ${name}: your message is back in its box`, 5000);
    this.schedule();
  }

  /** Bring the terminal window a session runs in to the front. */
  async jumpTo(s) {
    const name = truncate(clean(s.name), 28);
    const { ok, tty } = s.pid ? await focusProcess(s.pid) : { ok: false, tty: null };
    if (this.stopped) return;
    if (ok) this.flash(`Switched to ${name}'s window`);
    else this.flash(tty ? `${name} runs in the terminal on ${tty}: type there` : `${name} runs in a window of its own: type there`, 5000);
  }

  /**
   * Open a Claude Code background agent live, filling the window, so you can talk to
   * it. `text`, when given, is typed in and sent once the session has drawn itself.
   * A session already open in another window is not opened a second time: two windows
   * on one session scramble each other, so that window is brought forward instead.
   */
  async openLive(s, text = '') {
    if (!s) return;
    if (this.provider.attachCommand && !this.canMessage(s) && s.pid) return this.jumpTo(s);
    const cmd = this.provider.attachCommand?.(s);
    if (!cmd) {
      this.flash('Only Claude Code background agents can be opened live: type in the others\' own windows');
      return;
    }
    const name = truncate(clean(s.name), 28);
    const other = await attachedElsewhere(s.id);
    if (this.stopped || this.live) return;
    if (other) {
      if (text) this.drafts.set(s.id, text); // not sent: keep it in the box
      const { ok, tty } = await focusProcess(other.pid);
      this.flash(
        ok
          ? `${name} is already open in another window: switched to it`
          : `${name} is already open in another window${tty ? ` (${tty})` : ''}: close it there first`,
        6000,
      );
      return;
    }
    const pane = new Pane({
      id: `live:${s.id}`,
      command: cmd,
      cols: Math.max(2, this.W - 2),
      rows: Math.max(1, this.H - TOP - 2),
      onDirty: () => this.schedule(),
      onBell: () => this.bell(),
    });
    this.live = { id: s.id, name: clean(s.name), pane, timer: null };
    if (text) {
      const started = Date.now();
      let seen = pane.version;
      let quietSince = started;
      this.live.timer = setInterval(() => {
        if (this.live?.pane !== pane) return;
        const now = Date.now();
        if (pane.version !== seen) {
          seen = pane.version;
          quietSince = now;
        }
        // Wait for the session to finish drawing, so the message lands in its input.
        if ((now - started > 1500 && now - quietSince > 700) || now - started > 8000) {
          clearInterval(this.live.timer);
          this.live.timer = null;
          // As a paste, so a dropped image's path arrives as an image, as it would if
          // it had been dropped into the session itself.
          pane.write(pane.term.modes.bracketedPasteMode ? `\x1b[200~${text}\x1b[201~` : text);
          setTimeout(() => !pane.exited && pane.write('\r'), 250);
        }
      }, 150);
    }
    this.prev = [];
    this.flash(`${truncate(this.live.name, 28)} is open live: ${this.leader.label} z goes back to the grid`, 6000);
  }

  closeLive(message = 'Back to the grid: the agent keeps running') {
    if (!this.live) return;
    clearInterval(this.live.timer);
    this.live.pane.dispose();
    this.rowCache.delete(`live:${this.live.id}`);
    this.live = null;
    this.prev = [];
    this.flash(message);
  }

  // ───────────────────────────── choosing agents ─────────────────────────────

  /** What kind of agent a session is, in a word or two. */
  kindOf(s) {
    if (s.launched) return 'started here';
    if (String(s.id).startsWith('codex-')) return 'Codex';
    if (s.kind === 'background') return 'Claude background';
    return 'Claude Code';
  }

  openPicker() {
    if (!this.everyone.length) {
      this.flash('No agents to choose from yet');
      return;
    }
    this.picker = { cursor: 0 };
    this.schedule();
  }

  setShown(ids, shown) {
    // An agent started here stops when its tile goes, so it is never hidden: x closes it.
    const own = new Set(this.everyone.filter((s) => s.launched).map((s) => s.id));
    if (!shown && ids.length === 1 && own.has(ids[0])) {
      this.flash(`Agents started here always show: ${this.leader.label} x closes one`);
      return;
    }
    ids = ids.filter((id) => !own.has(id));
    if (this.readHidden) this.hidden = new Set([...this.readHidden(), ...this.hidden]);
    for (const id of ids) {
      if (shown) this.hidden.delete(id);
      else this.hidden.add(id);
    }
    this.onHidden?.([...this.hidden]);
    this.apply(this.everyone, { quiet: true });
  }

  /** Keys while the choose-agents list is open. */
  pickerKey(ev) {
    const list = this.everyone;
    const p = this.picker;
    if (!list.length) this.picker = null;
    else if (ev.type === 'leader') {
      this.picker = null;
    } else if (ev.type === 'data') {
      let data = ev.data;
      while (data && this.picker) {
        const [key, rest] = takeKey(data);
        data = rest;
        if (key === 'up' || key === 'k') p.cursor = Math.max(0, p.cursor - 1);
        else if (key === 'down' || key === 'j') p.cursor = Math.min(list.length - 1, p.cursor + 1);
        else if (key === ' ' || key === 'x') {
          const s = list[p.cursor];
          if (s) this.setShown([s.id], this.hidden.has(s.id));
        } else if (key === 'a') this.setShown(list.map((s) => s.id), true);
        else if (key === 'n') this.setShown(list.map((s) => s.id), false);
        else if (key === 'enter') {
          // Go to it: shown if it was hidden, focused, list closed.
          const s = list[p.cursor];
          this.picker = null;
          if (s) this.goTo(s.id);
        } else if (key === 'esc' || key === 'q') this.picker = null;
      }
    }
    this.schedule();
  }

  drawPicker(put) {
    const list = this.everyone;
    const p = this.picker;
    if (!list.length) {
      this.picker = null; // every agent went away while it was open
      return;
    }
    p.cursor = Math.min(p.cursor, list.length - 1);
    const w = Math.min(this.W - 2, 84);
    const room = Math.max(1, Math.min(list.length, this.H - TOP - 7));
    if (w < 30) return;
    const first = Math.max(0, Math.min(p.cursor - Math.floor(room / 2), list.length - room));
    const x = Math.floor((this.W - w) / 2);
    const y = TOP + Math.max(0, Math.floor((this.H - TOP - (room + 6)) / 2));
    const inner = w - 2;
    const row = (sgr, text) => style(C.box, '│') + style(sgr, fit(text, inner)) + style(C.box, '│') + '\x1b[0m';
    const shown = list.filter((s) => s.launched || !this.hidden.has(s.id)).length;
    put(y, x, style(C.box, `╭${'─'.repeat(inner)}╮`) + '\x1b[0m');
    put(y + 1, x, row(C.boxTitle, `  Show which agents?   ${shown} of ${list.length} shown`));
    put(y + 2, x, row(C.box, ''));
    for (let i = 0; i < room; i++) {
      const s = list[first + i];
      const mark = s.launched ? '[•]' : this.hidden.has(s.id) ? '[ ]' : '[x]';
      const kind = this.kindOf(s);
      const where = s.cwd ? s.cwd.split('/').filter(Boolean).pop() || s.cwd : '';
      const meta = `${kind}${where ? ` · ${where}` : ''}`;
      const nameW = Math.max(8, inner - 8 - strWidth(meta) - 2);
      const text = `  ${mark} ${fit(clean(s.name), nameW)}  ${meta}`;
      put(y + 3 + i, x, row(first + i === p.cursor ? C.focus : C.box, text));
    }
    put(y + 3 + room, x, row(C.box, ''));
    put(y + 4 + room, x, row(C.message, '  ↑↓ move · Enter go to it · space show/hide · a all · n none · Esc close'));
    put(y + 5 + room, x, style(C.box, `╰${'─'.repeat(inner)}╯`) + '\x1b[0m');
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
    this.apply([...this.everyone, { ...session }], { quiet: true });
    this.setFocus(session.id);
    this.flash(`Started ${truncate(clean(session.name), 30)}: it stops when agentgrid quits`, 5000);
  }

  /** Stop an agent started here and take its tile away. */
  closeAgent(id) {
    const s = this.sessions.get(id);
    if (!s) return this.flash('No agent here');
    if (!s.launched) {
      // Found on its own: take its tile away (remembered), the agent itself carries on.
      this.setShown([id], false);
      this.flash(`Hid ${truncate(clean(s.name), 28)}: ${this.leader.label} a shows it again`);
      return;
    }
    this.provider.close(id);
    this.apply(this.everyone.filter((x) => x.id !== id), { quiet: true });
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
      this.apply(this.everyone, { quiet: true });
      this.manageWindows(this.pages);
    }
    this.relayout();
  }

  setPage(page) {
    const next = ((page % this.pages) + this.pages) % this.pages;
    if (next === this.page) return;
    this.page = next;
    this.focusId = null;
    this.apply(this.everyone, { quiet: true });
    this.schedule();
  }

  // ───────────────────────────── sub-agents ─────────────────────────────

  /**
   * Show the agents an agent started for itself: in another window, or in this one
   * when `here` is set or no window can be opened.
   */
  async openSub(session, here = true) {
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
      this.flash(`Close the agents started here (${this.leader.label} x) to show sub-agents here, or ${this.leader.label} S for another window`, 6000);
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
    this.everyone = [];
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

  /** Whether a tile has a message box: tiles that follow a transcript take messages there. */
  hasBox(id, r) {
    return Boolean(this.sessions.get(id)?.watch) && r.h >= 6;
  }

  /**
   * The part of a tile its agent draws in: inside the outline, above the message box.
   * The outline takes the first and last row and column (plus a margin inside it); the
   * title sits in the top edge.
   */
  inner(id, r) {
    // One blank column inside each side of the outline keeps text off the border.
    return {
      x: r.x + 2,
      y: r.y + 1,
      w: Math.max(2, r.w - 4),
      h: Math.max(1, r.h - 2 - (this.hasBox(id, r) ? 1 : 0)),
    };
  }

  relayout() {
    const areaH = Math.max(0, this.H - TOP);
    // The main spot stays put until leader m moves it, or its agent goes away.
    if (this.view === 'main' && !this.order.includes(this.mainId)) this.mainId = this.focusId;
    const big = this.view === 'main' ? Math.max(0, this.order.indexOf(this.mainId)) : this.focusIndex();
    this.layout = computeLayout(this.order.length, this.W, areaH, this.view, big, this.pip);
    this.order.forEach((id, i) => {
      const r = this.layout.rects[i];
      const { w: cols, h: rows } = this.inner(id, r);
      const pane = this.panes.get(id);
      if (pane) {
        pane.resize(cols, rows);
      } else {
        this.panes.set(
          id,
          Object.assign(
            new Pane({
              id,
              command: this.provider.command(this.sessions.get(id)),
              cols,
              rows,
              onDirty: () => this.schedule(),
              onBell: () => this.bell(),
            }),
            { watchMode: Boolean(this.sessions.get(id)?.watch) },
          ),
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
    // Full window shows the focused agent. Main + side keeps its main agent where it is:
    // selecting or typing in a side tile does not move it (leader m does).
    if (this.view === 'single') this.relayout();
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
    else this.cycle(dir === 'left' || dir === 'up' ? -1 : 1); // at an edge: on to the next tile
  }

  /** Arrows and Tab on a tile with no program to take them. True when handled. */
  navKey(key) {
    if (key === 'left' || key === 'right' || key === 'up' || key === 'down') this.focusDir(key);
    else if (key === 'tab') this.cycle(1);
    else if (key === 'shift-tab') this.cycle(-1);
    else return false;
    return true;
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
      if (this.picker) {
        if (ev.type !== 'mouse') this.pickerKey(ev);
        continue;
      }
      if (ev.type === 'mouse') {
        this.pointer = { x: ev.x, y: ev.y, at: Date.now() };
        if (ev.motion && ev.button === 3) continue; // just moving over the grid
      }
      if (this.pasteBuf !== null && ev.type === 'data') {
        this.pasteBuf += ev.data;
        continue;
      }
      if (this.live && (ev.type === 'mouse' || ev.type === 'shift-arrow')) continue;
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
      } else if (ev.type === 'paste-start') {
        this.pasteBuf = ''; // held until the paste ends, to see what it is and where it goes
      } else if (ev.type === 'paste-end') {
        const text = this.pasteBuf ?? '';
        this.pasteBuf = null;
        this.paste(text);
      } else if (ev.type === 'data') {
        // A terminal that types a dropped file's path without paste markers.
        if (!this.live && ev.data.length > 3 && droppedPaths(ev.data)) this.paste(ev.data);
        else this.send(ev.data);
      }
    }
  }

  /** The tile under the mouse pointer, when it was seen there lately. */
  pointerTile() {
    if (!this.pointer || Date.now() - this.pointer.at > 60000) return null;
    return this.hit(this.pointer.x, this.pointer.y)?.id ?? null;
  }

  /**
   * Pasted text. A dropped file arrives the same way, as its path, and a terminal does
   * not say where it was dropped: it goes to the tile under the pointer, which becomes
   * the focused one, and the top bar says which agent got it.
   */
  paste(text) {
    const files = this.live ? null : droppedPaths(text);
    if (files) {
      const under = this.pointerTile();
      if (under && under !== this.focusId) this.setFocus(under);
      const s = this.sessions.get(this.focusId);
      if (s) {
        const what = files.length > 1 ? `${files.length} files` : 'File';
        this.flash(`${what} added to ${truncate(clean(s.name), 28)}${under ? '' : ' (the selected tile)'}`, 5000);
      }
    }
    const pane = this.live ? this.live.pane : this.focused();
    if (!pane || pane.exited) return;
    const s = this.sessions.get(this.focusId);
    if (!this.live && s?.watch) {
      this.pasting = true; // line breaks inside a paste join it, they do not send it
      this.typeInBox(s, text);
      this.pasting = false;
      return;
    }
    this.send(pane.term.modes.bracketedPasteMode ? `\x1b[200~${text}\x1b[201~` : text);
  }

  /** Hand typed input to the focused agent, unchanged. */
  send(data) {
    if (this.live) {
      const lp = this.live.pane;
      if (!lp.exited) lp.write(lp.term.modes.applicationCursorKeysMode ? data.replace(/\x1b\[([ABCDHF])/g, '\x1bO$1') : data);
      return;
    }
    const pane = this.focused();
    if (!pane) return;
    if (pane.exited) {
      if (data.includes('\r')) {
        pane.spawn();
        this.schedule();
      }
      return;
    }
    const s = this.sessions.get(this.focusId);
    if (s?.watch) return this.typeInBox(s, data);
    if (data === '\r' && this.isAgentView(s) && this.agentViewEnter(pane)) return;
    // In a Claude session, ← on an empty input line leaves it for the agent list, in this
    // tile. Here it moves to the tile on the left instead, so a tile never changes session.
    if ((data === '\x1b[D' || data === '\x1bOD') && s?.kind === 'background' && !s.launched && this.promptEmpty(pane)) {
      return this.focusDir('left');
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
    if (this.live) {
      if (key === 'z' || key === 'b' || key === 'enter' || key === 'esc') return this.closeLive();
      if (key !== 'q' && key !== '?') return this.flash(`${this.leader.label} z goes back to the grid`);
    }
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
        if (this.view === 'main' && this.focusId !== this.mainId) {
          // Already in main + side: the selected agent takes the main spot.
          this.mainId = this.focusId;
          return this.relayout();
        }
        this.mainId = this.focusId;
        return this.setView('main');
      case ' ':
        return this.cycleView();
      case ']':
        return this.pages > 1 ? this.setPage(this.page + 1) : this.flash('There is only one window of agents');
      case '[':
        return this.pages > 1 ? this.setPage(this.page - 1) : this.flash('There is only one window of agents');
      case 's':
        return void this.openSub(this.sessions.get(this.focusId), true);
      case 'S':
        return void this.openSub(this.sessions.get(this.focusId), false);
      case 'a':
        return this.openPicker();
      case 'o':
        return void this.openLive(this.sessions.get(this.focusId));
      case 'c':
        return this.openPrompt();
      case 'v':
        return this.openAgentView();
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
        const pane = this.panes.get(id);
        if (y === top) return { id, pane, part: 'title', col: x - r.x, row: 0 };
        const box = this.inner(id, r);
        const inside = x >= box.x && x < box.x + box.w && y - TOP >= box.y && y - TOP < box.y + box.h;
        // The outline and the message box: a click there only picks the tile.
        if (!inside) return { id, pane, part: 'edge', col: 0, row: 0 };
        return { id, pane, part: 'body', col: x - box.x, row: y - TOP - box.y };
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
      col: Math.max(0, Math.min(pane.cols - 1, x - this.inner(id, r).x)),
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
    if (hit.part === 'edge') {
      if (!ev.release && !ev.motion && !ev.wheel) this.setFocus(hit.id);
      return;
    }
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
    else if (this.provider.warning) hint = { text: ` ${this.provider.warning} `, sgr: C.alert };
    else if (this.outdated) hint = { text: ` agentgrid was updated: ${this.leader.label} q, then run it again `, sgr: C.alert };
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

  /** Select a session's tile, showing it first if it was hidden or on another page. */
  goTo(id) {
    if (this.hidden.has(id)) this.setShown([id], true);
    if (!this.sessions.has(id)) {
      const at = this.all.findIndex((x) => x.id === id);
      if (at >= 0 && this.pages > 1) this.setPage(Math.floor(at / this.shareFor(this.perWindow, 0)));
    }
    this.setFocus(id);
  }

  /** A tile running Claude Code's own agent view (`claude agents`). */
  isAgentView(s) {
    return Boolean(s?.launched && /(^|\/)claude[^\s/]*\s+agents\s*$/.test(String(s.cmd).trim()));
  }

  /** Show Claude Code's agent view in a tile: the list to pick sessions from. */
  openAgentView() {
    const there = [...this.sessions.values()].find((s) => this.isAgentView(s));
    if (there) return this.setFocus(there.id);
    this.launchAgent(`${this.claudeBin} agents`);
    this.flash('Agent view: Enter on a session goes to its tile, a new task starts a new one', 6000);
  }

  /**
   * Enter in the agent view, on a session that has a tile here: go to that tile, instead
   * of opening the session inside the list. True when it did.
   */
  agentViewEnter(pane) {
    const b = pane.term.buffer.active;
    const rows = [];
    for (let y = 0; y < pane.term.rows; y++) rows.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? '');
    const rule = rows.findIndex((l) => /^\s*─{10,}/.test(l)); // the list ends at the input box
    const list = rule >= 0 ? rows.slice(0, rule) : rows;
    // Something typed in the box (a reply or a new task): Enter sends it, as Claude means.
    const input = rule >= 0 ? rows.slice(rule + 1).find((l) => /^\s*❯/.test(l)) : null;
    if (input && !/describe a task for a new session/.test(input) && input.replace(/^\s*❯/, '').trim()) return false;
    const row = list.find((l) => /^\s*❯\s+\S\s+\S/.test(l));
    if (!row) return false; // the cursor is in the input box: a new task, Claude's to start
    const shown = row.replace(/^\s*❯\s+\S\s+/, '').split(/\s{2,}/)[0].replace(/…$/, '').trim();
    if (!shown) return false;
    const match = this.everyone
      .filter((s) => !s.launched && clean(s.name) && (clean(s.name) === shown || clean(s.name).startsWith(shown)))
      .sort((a, b) => clean(a.name).length - clean(b.name).length)[0];
    if (!match) {
      this.flash(`${truncate(shown, 28)} has no tile (it is not running): opening it in the list`, 5000);
      return false;
    }
    this.goTo(match.id);
    this.flash(`${truncate(clean(match.name), 28)}: the agent view stays in its tile`, 4000);
    return true;
  }

  /** True when a Claude session's input line (`❯` between two rules) has nothing typed. */
  promptEmpty(pane) {
    const b = pane.term.buffer.active;
    const rows = [];
    for (let y = 0; y < pane.term.rows; y++) rows.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? '');
    for (let y = rows.length - 1; y > 0; y--) {
      if (/^\s*❯/.test(rows[y]) && /^\s*─{6,}/.test(rows[y - 1])) return rows[y].replace(/^\s*❯/, '').trim() === '';
    }
    return false;
  }

  /** A session's own colour: the first one not already taken by a session on screen. */
  colorOf(id) {
    let c = this.colors.get(id);
    if (c !== undefined) return c;
    const taken = new Set([...this.colors].filter(([k]) => this.sessions.has(k)).map(([, v]) => v));
    c = SESSION_COLORS.find((x) => !taken.has(x)) ?? SESSION_COLORS[this.colors.size % SESSION_COLORS.length];
    this.colors.set(id, c);
    return c;
  }

  /** The outline colour: the state when it needs saying, otherwise the session's own. */
  edgeColor(id) {
    const key = statusOf(this.sessions.get(id)).key;
    return STATE_EDGE[key] ?? this.colorOf(id);
  }

  paneTitle(index, id, width) {
    const s = this.sessions.get(id);
    const pane = this.panes.get(id);
    const st = statusOf(s);
    const focused = id === this.focusId;
    const base = st.key === 'waiting' ? C.alert : focused ? `1;38;5;16;48;5;${this.edgeColor(id)}` : C.plain;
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

  /** A tile's message box: what is being typed, or what typing there would do. */
  messageField(s, width, focused) {
    const draft = this.drafts.get(s.id) || '';
    const how = this.canMessage(s);
    if (how && (draft || focused)) {
      const room = Math.max(1, width - 3);
      let text = draft;
      while (strWidth(text) > room - 1) text = [...text].slice(1).join(''); // keep the end in view
      return { text: style(C.field, fit(` ❯ ${text}`, width)) + '\x1b[0m', cursor: focused ? 3 + strWidth(text) : -1 };
    }
    const hint = !how
      ? '  in its own window · Enter jumps to it'
      : how === 'queue'
        ? `  message ${clean(s.name)}…`
        : `  message ${clean(s.name)}…`;
    return { text: style(C.fieldHint, fit(hint, width)) + '\x1b[0m', cursor: -1 };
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
      ['Talk to an agent', 'type in its tile\'s box, then Enter: sent without leaving the view (Codex: queued)'],
      ['', `${L} o  opens a background agent live, or jumps to a session's own window`],
      ['', `${L} z  back to the grid (the agent keeps running)`],
      ['Agent list', `${L} a  every agent: Enter goes to one, space shows or hides it`],
      ['Agent view', `${L} v  Claude's agent view in a tile: Enter on a session goes to its tile`],
      ['Start an agent', `${L} c  then any command: codex, gemini, aider, a shell`],
      ['Remove a tile', `${L} x  hides the focused agent (${L} a brings it back); one you started is closed`],
      ['Blank tile', `${L} e  empty tile for a PiP video (--pip)`],
      ['Full window', `${L} z, or click "full" on a tile ("tiles" brings the rest back)`],
      ['Views', `${L} g  grid      ${L} m  main + side (again: selected agent to main)      ${L} space  cycle`],
      ['Sub-agents', `${L} s  the focused agent's sub-agents, here      ${L} b  back`],
      ['', `${L} S  the same, in another terminal window`],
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

    if (this.live) {
      const { pane, name, id } = this.live;
      if (pane.exited) queueMicrotask(() => this.closeLive(`${truncate(name, 28)} closed its live view: back to the grid`));
      const head = ` ● live · ${name} · ${this.leader.label} z back to the grid · it keeps running either way `;
      put(TOP, 0, style(C.edgeFocus, '╭─') + style(C.focus, fit(head, Math.max(0, W - 4))) + style(C.edgeFocus, '─╮') + '\x1b[0m');
      const body = this.paneRows(`live:${id}`, pane);
      const side = style(C.edgeFocus, '│');
      for (let y = 0; y < pane.rows; y++) put(TOP + 1 + y, 0, side + (body[y] ?? ' '.repeat(pane.cols)) + side + '\x1b[0m');
      put(TOP + 1 + pane.rows, 0, style(C.edgeFocus, `╰${'─'.repeat(Math.max(0, W - 2))}╯`) + '\x1b[0m');
      const buf = pane.term.buffer.active;
      if (!pane.exited && !pane.cursorHidden && buf.cursorY < pane.rows) cursor = { x: 1 + Math.min(buf.cursorX, pane.cols - 1), y: TOP + 1 + buf.cursorY };
    } else if (!this.order.length) {
      let lines;
      if (!this.loaded) lines = ['Looking for agents…'];
      else if (this.error) lines = [this.error, '', 'Trying again every few seconds.', `${this.leader.label} q quits.`];
      else if (this.provider.empty && this.page === 0) lines = [...this.provider.empty, '', `${this.leader.label} q quits.`];
      else if (this.page > 0)
        lines = [`No agents in window ${this.page + 1} right now.`, '', `${this.leader.label} [ goes back to the previous window.`];
      else
        lines = [
          this.everyone.length ? 'Every agent is hidden.' : 'No agents are running.',
          '',
          ...(this.everyone.length
            ? [`${this.leader.label} a chooses which agents to show.`]
            : [
                'Open Claude Code or Codex in any terminal window and it gets a tile here,',
                `or ${this.leader.label} c starts any agent right here: claude, codex, gemini, aider...`,
              ]),
          '',
          `${this.leader.label} q quits.`,
        ];
      this.centred(lines, W, H - TOP, C.message).forEach((s, y) => put(TOP + y, 0, s));
    } else {
      for (const i of this.layout.visible) {
        const id = this.order[i];
        const r = this.layout.rects[i];
        const pane = this.panes.get(id);
        const s = this.sessions.get(id);
        const top = r.y + TOP;
        const box = this.inner(id, r);
        const focused = id === this.focusId;
        // Its own colour, or yellow / green / red for needs you / done / failed. The
        // selected tile is drawn in heavy lines.
        const edge = `${focused ? '1;' : ''}38;5;${this.edgeColor(id)}`;
        const [tl, tr, bl, br, hz, vt] = focused ? LINES.heavy : LINES.thin;
        // The outline: the title sits in its top edge, the way a framed window's does.
        const title = this.paneTitle(i, id, Math.max(0, r.w - 4));
        this.titleRegions.set(id, (this.titleRegions.get(id) || []).map((g) => ({ ...g, x0: g.x0 + 2, x1: g.x1 + 2 })));
        put(top, r.x, style(edge, tl + hz) + title + style(edge, hz + tr) + '\x1b[0m');
        const body = pane.exited
          ? this.centred(
              s?.launched
                ? [pane.exitText, '', 'Press Enter to start it again,', `or ${this.leader.label} x to close the tile.`]
                : [pane.exitText, '', s?.watch ? 'Press Enter to follow it again.' : 'Press Enter to reattach.'],
              box.w,
              box.h,
              C.message,
            )
          : this.paneRows(id, pane);
        const side = style(edge, vt);
        const left = `${side}\x1b[0m `;
        const right = `\x1b[0m ${side}`;
        for (let y = 0; y < box.h; y++) {
          put(top + 1 + y, r.x, left + (body[y] ?? `\x1b[0m${' '.repeat(box.w)}`) + right + '\x1b[0m');
        }
        let bottom = top + 1 + box.h;
        if (this.hasBox(id, r)) {
          const field = this.messageField(s, box.w, focused);
          put(bottom, r.x, left + field.text + right + '\x1b[0m');
          if (field.cursor >= 0) cursor = { x: box.x + field.cursor, y: bottom };
          bottom++;
        }
        put(bottom, r.x, style(edge, `${bl}${hz.repeat(Math.max(0, r.w - 2))}${br}`) + '\x1b[0m');
        if (focused && !s?.watch && !pane.exited && !pane.cursorHidden && pane.scrollOffset === 0) {
          const buf = pane.term.buffer.active;
          if (buf.cursorY < box.h) cursor = { x: box.x + Math.min(buf.cursorX, box.w - 1), y: top + 1 + buf.cursorY };
        }
      }
      const b = this.layout.blank;
      if (b) for (let y = 0; y < b.h; y++) put(b.y + TOP + y, b.x, `\x1b[0m${' '.repeat(b.w)}`);
      for (const d of this.layout.dividers) {
        for (let y = 0; y < d.h; y++) put(d.y + TOP + y, d.x, '\x1b[0m ');
      }
    }
    if (this.helpOpen) {
      this.drawHelp(put);
      cursor = null;
    } else if (this.picker) {
      this.drawPicker(put);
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
