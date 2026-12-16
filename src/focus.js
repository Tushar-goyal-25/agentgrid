// One session, one window. Two windows showing the same Claude Code session fight over
// its one screen and both come out scrambled, so before opening a session agentgrid
// looks for a window that already has it, and brings that window forward instead.

import { execFile } from 'node:child_process';

function run(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 5000 }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

/**
 * The `claude attach <id>` process already showing a session, from `ps -axo pid=,tty=,command=`.
 * @param {number[]} exclude process ids that are agentgrid's own
 * @returns {{ pid: number, tty: string } | null}
 */
export function findAttached(psText, id, exclude = []) {
  for (const line of String(psText).split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const words = m[3].trim().split(/\s+/);
    // `<claude> attach <id>`, with a claude program running it: claude, claude-nightly,
    // or `node …/claude-code/cli.js`. Not a file that happens to have the words in it.
    const at = words.indexOf('attach');
    if (at < 1 || words[at + 1] !== id) continue;
    const runner = words.slice(0, at).map((w) => w.split('/').pop());
    const viaNode = /^(node|bun)$/.test(runner[0] || '') && words.slice(1, at).some((w) => /claude/.test(w));
    if (!/claude/.test(runner[0] || '') && !viaNode) continue;
    const pid = Number(m[1]);
    if (exclude.includes(pid)) continue;
    return { pid, tty: m[2] };
  }
  return null;
}

/** Another window already showing this background session, if there is one. */
export async function attachedElsewhere(id, exclude = []) {
  const out = await run('ps', ['-axo', 'pid=,tty=,command=']);
  return out ? findAttached(out, id, exclude) : null;
}

/**
 * The terminals a process and its parents run in, nearest first, from
 * `ps -axo pid=,ppid=,tty=`. A session shown in an agentgrid tile runs on a terminal
 * of agentgrid's own; the window to bring forward is further up, where agentgrid runs.
 */
export function ttysUp(psText, pid) {
  const procs = new Map();
  for (const line of String(psText).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(line);
    if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), tty: m[3] });
  }
  const ttys = [];
  for (let at = Number(pid), hops = 0; procs.has(at) && hops < 64; hops++) {
    const { ppid, tty } = procs.get(at);
    if (tty !== '??' && !ttys.includes(tty)) ttys.push(tty);
    if (ppid === at || ppid <= 1) break;
    at = ppid;
  }
  return ttys;
}

/** Bring forward the window a process runs in, looking up through its parents. */
export async function focusProcess(pid) {
  const table = await run('ps', ['-axo', 'pid=,ppid=,tty=']);
  const ttys = table ? ttysUp(table, pid) : [];
  for (const tty of ttys) if (await focusTty(tty)) return { ok: true, tty };
  return { ok: false, tty: ttys[ttys.length - 1] || null };
}

const TERMINAL = `on run argv
  set target to "/dev/" & item 1 of argv
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if tty of t is target then
          set selected of t to true
          set index of w to 1
          activate
          return "ok"
        end if
      end repeat
    end repeat
  end tell
  return "none"
end run`;

const ITERM = `on run argv
  set target to "/dev/" & item 1 of argv
  tell application "iTerm"
    repeat with w in windows
      repeat with t in tabs of w
        repeat with s in sessions of t
          if tty of s is target then
            select w
            tell t to select
            tell s to select
            activate
            return "ok"
          end if
        end repeat
      end repeat
    end repeat
  end tell
  return "none"
end run`;

/**
 * Bring the terminal window (or tab) running on `tty` to the front. Works with Apple
 * Terminal and iTerm2 on macOS; anywhere else it reports false and the caller says
 * where the session is instead.
 */
export async function focusTty(tty) {
  if (process.platform !== 'darwin' || !tty) return false;
  for (const [proc, script] of [
    ['Terminal', TERMINAL],
    ['iTerm2', ITERM],
  ]) {
    if ((await run('pgrep', ['-x', proc])) === null) continue; // not running: its script would launch it
    if ((await run('osascript', ['-e', script, tty]))?.trim() === 'ok') return true;
  }
  return false;
}

/**
 * The background sessions open in some other window: `claude attach <id>` processes
 * that are not agentgrid's own (not run by the process `rootPid`, or anything under it).
 * From `ps -axo pid=,ppid=,command=`.
 * @returns {Set<string>} session ids
 */
export function attachedOutside(psText, rootPid) {
  const procs = new Map();
  for (const line of String(psText).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), cmd: m[3] });
  }
  const mine = (pid) => {
    let at = pid;
    for (let hops = 0; procs.has(at) && hops < 64; hops++) {
      if (at === rootPid) return true;
      const { ppid } = procs.get(at);
      if (ppid === at || ppid <= 1) return false;
      at = ppid;
    }
    return at === rootPid;
  };
  const ids = new Set();
  for (const [pid, { cmd }] of procs) {
    const words = cmd.trim().split(/\s+/);
    const at = words.indexOf('attach');
    if (at < 1 || !words[at + 1]) continue;
    const runner = words.slice(0, at).map((w) => w.split('/').pop());
    const viaNode = /^(node|bun)$/.test(runner[0] || '') && words.slice(1, at).some((w) => /claude/.test(w));
    if (!/claude/.test(runner[0] || '') && !viaNode) continue;
    if (!mine(pid)) ids.add(words[at + 1]);
  }
  return ids;
}

/** The background sessions open in another window right now. */
export async function sessionsOpenElsewhere(rootPid = process.pid) {
  const out = await run('ps', ['-axo', 'pid=,ppid=,command=']);
  return out ? attachedOutside(out, rootPid) : new Set();
}
