// Opening another terminal window for the agents that do not fit in this one.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function run(file, args, env) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, args, { stdio: 'ignore', detached: true, env: env || process.env });
    } catch {
      resolve(false);
      return;
    }
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
    child.unref();
  });
}

/** The terminal app to ask for a new window, when it is one we know how to ask. */
function macTerminalApp() {
  if (process.platform !== 'darwin') return null;
  if (process.env.TERM_PROGRAM === 'Apple_Terminal') return 'Terminal';
  if (process.env.TERM_PROGRAM === 'iTerm.app') return 'iTerm';
  return null;
}

/**
 * @param {string|undefined} windowCmd a shell command from --window-cmd; `{cmd}` in it
 *   is replaced by the command to run in the new window
 * @returns {boolean} whether this terminal can be asked for a new window at all
 */
export function canOpenWindows(windowCmd) {
  return Boolean(windowCmd) || macTerminalApp() !== null;
}

/**
 * Open a new terminal window running `argv`.
 * @param {string[]} argv
 * @param {string|undefined} windowCmd
 * @returns {Promise<boolean>} whether the terminal accepted the request
 */
export async function openWindow(argv, windowCmd) {
  const command = argv.map(shellQuote).join(' ');
  if (windowCmd) {
    const line = windowCmd.includes('{cmd}') ? windowCmd.replace('{cmd}', command) : `${windowCmd} ${command}`;
    return run('/bin/sh', ['-c', line], { ...process.env, AGENTGRID_COMMAND: command });
  }
  const app = macTerminalApp();
  if (!app) return false;
  // A .command file opened with the terminal app starts in a new window. Unlike
  // scripting the app, this needs no Automation permission.
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-'));
    const file = path.join(dir, 'agentgrid-window.command');
    const cwd = shellQuote(process.cwd());
    fs.writeFileSync(file, `#!/bin/sh\ncd ${cwd} 2>/dev/null\nrm -rf ${shellQuote(dir)}\nexec ${command}\n`, {
      mode: 0o700,
    });
    return await run('open', ['-a', app, file]);
  } catch {
    return false;
  }
}
