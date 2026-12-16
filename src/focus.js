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
    // `claude attach <id>`, with claude as the program running (not an argument to another).
    if (!/(^|\/)claude$/.test(words[0]) || words[1] !== 'attach' || words[2] !== id) continue;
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

/** The terminal a process runs in, like ttys003, or null. */
export async function ttyOf(pid) {
  const out = await run('ps', ['-o', 'tty=', '-p', String(pid)]);
  const tty = out?.trim();
  return tty && tty !== '??' ? tty : null;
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
