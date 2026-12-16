// One tile: a process on a pseudo-terminal plus the emulator that keeps its screen.

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const pty = require('node-pty');
const { Terminal } = require('@xterm/headless');
const { Unicode11Addon } = require('@xterm/addon-unicode11');

let helperChecked = false;

/**
 * node-pty's prebuilt macOS helper can arrive from npm without its execute bit, and
 * every spawn then fails with "posix_spawnp failed". Put the bit back once, quietly.
 */
function ensureSpawnHelper() {
  if (helperChecked) return;
  helperChecked = true;
  try {
    const root = path.dirname(require.resolve('node-pty/package.json'));
    const candidates = [
      path.join(root, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'),
      path.join(root, 'build', 'Release', 'spawn-helper'),
    ];
    for (const file of candidates) {
      if (!fs.existsSync(file)) continue;
      const mode = fs.statSync(file).mode;
      if ((mode & 0o111) === 0) fs.chmodSync(file, mode | 0o755);
    }
  } catch {
    // If this fails the spawn error below says what is wrong.
  }
}

export class Pane {
  /**
   * @param {{ id: string, command: { file: string, args: string[], env?: object },
   *           cols: number, rows: number, onDirty: () => void, onBell?: () => void }} o
   */
  constructor({ id, command, cols, rows, onDirty, onBell }) {
    this.id = id;
    this.command = command;
    this.cols = Math.max(2, cols);
    this.rows = Math.max(1, rows);
    this.onDirty = onDirty;
    this.onBell = onBell;
    this.version = 0; // bumped whenever the screen may have changed
    this.scrollOffset = 0; // lines scrolled back from the bottom
    this.cursorHidden = false;
    this.sgrMouse = false;
    this.exited = false;
    this.exitText = '';
    this.term = null;
    this.proc = null;
    this.spawn();
  }

  spawn() {
    this.dispose();
    this.exited = false;
    this.exitText = '';
    this.scrollOffset = 0;
    this.cursorHidden = false;
    this.sgrMouse = false;

    const term = new Terminal({
      cols: this.cols,
      rows: this.rows,
      scrollback: 3000,
      allowProposedApi: true,
    });
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    this.term = term;
    this.cell = term.buffer.active.getNullCell();

    // Two modes the emulator does not expose: is the cursor hidden, and does the
    // program want mouse reports in the SGR form.
    const watch = (final, value) =>
      term.parser.registerCsiHandler({ prefix: '?', final }, (params) => {
        for (const p of params) {
          if (p === 25) this.cursorHidden = !value;
          if (p === 1006) this.sgrMouse = value;
        }
        return false; // let the emulator handle it as usual
      });
    watch('h', true);
    watch('l', false);
    term.onBell(() => this.onBell?.());

    ensureSpawnHelper();
    let proc;
    try {
      proc = pty.spawn(this.command.file, this.command.args, {
        name: 'xterm-256color',
        cols: this.cols,
        rows: this.rows,
        cwd: process.cwd(),
        env: { ...process.env, COLORTERM: 'truecolor', ...this.command.env },
      });
    } catch (err) {
      this.exited = true;
      this.exitText = `Could not start: ${err.message}`;
      this.touch();
      return;
    }
    this.proc = proc;
    // The emulator answers the program's questions (cursor position, device type).
    term.onData((reply) => {
      if (this.proc === proc && !this.exited) proc.write(reply);
    });
    proc.onData((data) => {
      if (this.term !== term) return;
      term.write(data, () => this.touch());
    });
    proc.onExit(({ exitCode }) => {
      if (this.proc !== proc) return;
      this.exited = true;
      this.exitText = exitCode ? `Closed (exit ${exitCode})` : 'Closed';
      this.touch();
    });
  }

  touch() {
    this.version++;
    this.onDirty();
  }

  write(data) {
    if (this.exited || !this.proc) return;
    this.proc.write(data);
  }

  resize(cols, rows) {
    cols = Math.max(2, cols);
    rows = Math.max(1, rows);
    if (cols === this.cols && rows === this.rows) return;
    this.cols = cols;
    this.rows = rows;
    this.scrollOffset = 0;
    this.term.resize(cols, rows);
    if (!this.exited && this.proc) {
      try {
        this.proc.resize(cols, rows);
      } catch {
        // The process ended between the check and the call.
      }
    }
    this.version++;
  }

  /** How far back this pane can scroll. */
  get maxScroll() {
    const buf = this.term.buffer.active;
    return buf.type === 'alternate' ? 0 : buf.baseY;
  }

  scrollBy(lines) {
    const next = Math.max(0, Math.min(this.maxScroll, this.scrollOffset + lines));
    if (next === this.scrollOffset) return false;
    this.scrollOffset = next;
    this.version++;
    return true;
  }

  /** Buffer line index shown on screen row `row`. */
  lineAt(row) {
    return this.term.buffer.active.baseY - this.scrollOffset + row;
  }

  /** Closing the terminal only detaches: a background agent keeps running. */
  dispose() {
    const proc = this.proc;
    this.proc = null;
    if (proc) {
      try {
        proc.kill();
      } catch {
        // Already gone.
      }
    }
    if (this.term) this.term.dispose();
    this.term = null;
  }
}
