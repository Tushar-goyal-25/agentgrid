// Copy a mouse selection to the system clipboard.

import { spawn } from 'node:child_process';

function pipeTo(file, args, text) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, args, { stdio: ['pipe', 'ignore', 'ignore'] });
    } catch {
      resolve(false);
      return;
    }
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
    child.stdin.on('error', () => {});
    child.stdin.end(text);
  });
}

/**
 * @param {string} text
 * @param {(s: string) => void} writeToTerminal used for the OSC 52 fallback
 */
export async function copyToClipboard(text, writeToTerminal) {
  const tools =
    process.platform === 'darwin'
      ? [['pbcopy', []]]
      : [
          ['wl-copy', []],
          ['xclip', ['-selection', 'clipboard']],
          ['xsel', ['--clipboard', '--input']],
        ];
  for (const [file, args] of tools) {
    if (await pipeTo(file, args, text)) return true;
  }
  // Last resort: ask the terminal itself to take it.
  writeToTerminal(`\x1b]52;c;${Buffer.from(text, 'utf8').toString('base64')}\x07`);
  return true;
}
