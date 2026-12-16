// Developer aid: run agentgrid in a simulated terminal, wait, print what is on screen.
//
//   node test/peek.mjs [--size 200x56] [--wait 3000] [--keys '<text>'] -- <agentgrid options>
//
// Example: node test/peek.mjs --wait 4000 -- --demo 6

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const pty = require('node-pty');
const { Terminal } = require('@xterm/headless');

const argv = process.argv.slice(2);
const split = argv.indexOf('--');
const mine = split === -1 ? argv : argv.slice(0, split);
const theirs = split === -1 ? [] : argv.slice(split + 1);
const opt = (name, fallback) => (mine.includes(name) ? mine[mine.indexOf(name) + 1] : fallback);
const [cols, rows] = opt('--size', '200x56').split('x').map(Number);
const wait = Number(opt('--wait', '3000'));
const keys = opt('--keys', '').replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));

const term = new Terminal({ cols, rows, allowProposedApi: true });
const proc = pty.spawn(process.execPath, [fileURLToPath(new URL('../bin/agentgrid.js', import.meta.url)), ...theirs], {
  name: 'xterm-256color',
  cols,
  rows,
  env: { ...process.env, COLORTERM: 'truecolor' },
});
proc.onData((d) => term.write(d));
proc.onExit(({ exitCode }) => {
  console.log(`(agentgrid exited with ${exitCode})`);
  process.exit(0);
});
const screen = () => {
  for (let y = 0; y < rows; y++) console.log(term.buffer.active.getLine(y).translateToString(true));
};
setTimeout(() => {
  if (!keys) return;
  proc.write(keys);
}, wait);
setTimeout(
  () => {
    screen();
    proc.write('\x1cq');
    setTimeout(() => process.exit(0), 400);
  },
  keys ? wait + 1500 : wait,
);
