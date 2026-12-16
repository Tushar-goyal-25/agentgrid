#!/usr/bin/env node
// A stand-in agent for `agentgrid --demo`. It is not an agent and talks to nothing: it
// plays an invented transcript, asks an invented question now and then, and echoes what
// you type, so every part of the grid (status colours, focus, typing, scrolling) has
// something to show.

import fs from 'node:fs';
import path from 'node:path';

const [id = 'demo', name = 'demo'] = process.argv.slice(2);
const dir = process.env.AGENTGRID_DEMO_DIR;
// A stand-in sub-agent: it only shows its work, the way a real sub-agent tile does.
const readonly = process.env.AGENTGRID_DEMO_READONLY === '1';
const out = process.stdout;

// A small seeded generator, so each agent behaves differently but the same every run.
let seed = [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
function rand() {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (list) => list[Math.floor(rand() * list.length)];

const FILES = ['src/app.js', 'src/routes/login.js', 'src/lib/session.js', 'test/login.test.js', 'README.md', 'src/api/export.js', 'src/components/Table.jsx'];
const STEPS = [
  () => [`\x1b[36m●\x1b[0m Read \x1b[1m${pick(FILES)}\x1b[0m`, `\x1b[2m  └ ${20 + Math.floor(rand() * 300)} lines\x1b[0m`],
  () => [`\x1b[36m●\x1b[0m Search \x1b[1m"${pick(['redirect', 'exportCsv', 'retry', 'featureFlag'])}"\x1b[0m`, `\x1b[2m  └ ${1 + Math.floor(rand() * 9)} matches in ${1 + Math.floor(rand() * 4)} files\x1b[0m`],
  () => [
    `\x1b[36m●\x1b[0m Edit \x1b[1m${pick(FILES)}\x1b[0m`,
    `\x1b[31m  - const next = req.query.next;\x1b[0m`,
    `\x1b[32m  + const next = safeRedirect(req.query.next);\x1b[0m`,
  ],
  () => [`\x1b[36m●\x1b[0m Run \x1b[1mnpm test\x1b[0m`, `\x1b[2m  └ ${12 + Math.floor(rand() * 40)} passed\x1b[0m`],
  () => [`  ${pick(['The redirect is built in two places; fixing both.', 'That test covered the old behaviour, updating it.', 'The helper already exists, reusing it.', 'Checking the callers before changing the signature.'])}`],
];
const QUESTIONS = ['Run `npm test`?', 'Edit src/lib/session.js?', 'Delete the unused helper?'];
const SPIN = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

let state = 'working'; // working | waiting | done
let question = '';
let input = '';
let frame = 0;
let started = Date.now();
let stepsLeft = 0;
let liveLines = 0;
let timer = null;
const transcript = []; // everything printed so far, to repaint after a resize

function report() {
  if (!dir) return;
  const body =
    state === 'working'
      ? { state: 'working', status: 'busy', waitingFor: '' }
      : state === 'waiting'
        ? { state: 'blocked', status: 'waiting', waitingFor: 'permission prompt' }
        : { state: 'done', status: 'idle', waitingFor: '' };
  try {
    fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(body));
  } catch {
    // The demo folder went away with the grid.
  }
}

function plainWidth(s) {
  return s.replace(/\x1b\[[0-9;]*m/g, '').length;
}

/** Cut a styled line so it never wraps: wrapping would break the redraw maths. */
function clip(s) {
  const max = Math.max(4, (out.columns || 80) - 1);
  if (plainWidth(s) <= max) return s;
  let shown = 0;
  let res = '';
  for (let i = 0; i < s.length && shown < max - 1; i++) {
    if (s[i] === '\x1b') {
      const m = /^\x1b\[[0-9;]*m/.exec(s.slice(i));
      if (m) {
        res += m[0];
        i += m[0].length - 1;
        continue;
      }
    }
    res += s[i];
    shown++;
  }
  return `${res}…\x1b[0m`;
}

function eraseLive() {
  // The cursor sits at the end of the last live line: go to the first and clear down.
  if (liveLines > 0) {
    out.write('\r');
    if (liveLines > 1) out.write(`\x1b[${liveLines - 1}A`);
    out.write('\x1b[J');
  }
  liveLines = 0;
}

function drawLive() {
  let status;
  if (state === 'working') {
    const secs = Math.floor((Date.now() - started) / 1000);
    status = `\x1b[38;5;75m${SPIN[frame % SPIN.length]} Working…\x1b[0m \x1b[2m${secs}s · ctrl+c to stop\x1b[0m`;
  } else if (state === 'waiting') {
    status = `\x1b[38;5;220m? ${question}\x1b[0m \x1b[2m(y / n)\x1b[0m`;
  } else {
    status = `\x1b[38;5;78m✓ Done.\x1b[0m \x1b[2m${readonly ? 'Its result went back to its agent.' : 'Type a follow-up and press Enter.'}\x1b[0m`;
  }
  const rule = `\x1b[2m${'─'.repeat(Math.max(4, (out.columns || 80) - 1))}\x1b[0m`;
  const prompt = readonly ? clip('\x1b[2mread-only: this follows the sub-agent live\x1b[0m') : clip(`\x1b[1m❯\x1b[0m ${input}`);
  out.write(`${clip(status)}\r\n${rule}\r\n${prompt}`);
  liveLines = 3;
}

function log(lines) {
  transcript.push(...lines);
  if (transcript.length > 400) transcript.splice(0, transcript.length - 400);
  eraseLive();
  for (const l of lines) out.write(`${clip(l)}\r\n`);
  drawLive();
}

function redraw() {
  eraseLive();
  drawLive();
}

/** After a resize the old lines may have re-wrapped: wipe and print everything again. */
function repaint() {
  out.write('\x1b[H\x1b[2J\x1b[3J');
  liveLines = 0;
  for (const l of transcript) out.write(`${clip(l)}\r\n`);
  drawLive();
}

function setState(next) {
  state = next;
  report();
  redraw();
}

function schedule(fn, ms) {
  clearTimeout(timer);
  timer = setTimeout(fn, ms);
}

function step() {
  if (state !== 'working') return;
  if (stepsLeft <= 0) {
    log(['', `  ${pick(['All changes are in and the tests pass.', 'Finished. Two files changed.', 'Done: the fix is in and covered by a test.'])}`, '']);
    setState('done');
    return;
  }
  stepsLeft--;
  if (!readonly && rand() < 0.14) {
    question = pick(QUESTIONS);
    setState('waiting');
    return;
  }
  log(pick(STEPS)());
  schedule(step, 500 + rand() * 1700);
}

function startWork(steps) {
  stepsLeft = steps;
  started = Date.now();
  setState('working');
  schedule(step, 400 + rand() * 900);
}

function onKey(ch) {
  const code = ch.charCodeAt(0);
  if (readonly) return;
  if (code === 4) return quit(); // ctrl+d
  if (code === 3) {
    // ctrl+c
    if (state === 'working') {
      clearTimeout(timer);
      log(['\x1b[2m  Interrupted.\x1b[0m']);
      setState('done');
    }
    return;
  }
  if (state === 'waiting' && (ch === 'y' || ch === 'n')) {
    log([`\x1b[2m  ${question} ${ch === 'y' ? 'yes' : 'no'}\x1b[0m`]);
    state = 'working';
    report();
    schedule(step, 400);
    redraw();
    return;
  }
  if (code === 13) {
    if (!input.trim()) return;
    const text = input;
    input = '';
    log(['', `\x1b[1m❯ ${text}\x1b[0m`, '']);
    clearTimeout(timer);
    startWork(4 + Math.floor(rand() * 6));
    return;
  }
  if (code === 21) input = ''; // ctrl+u: clear the line
  else if (code === 23) input = input.replace(/\S*\s*$/, ''); // ctrl+w: delete a word
  else if (code === 127 || code === 8) input = [...input].slice(0, -1).join('');
  else if (code >= 32) input += ch;
  else return;
  redraw();
}

function quit() {
  clearTimeout(timer);
  out.write('\r\n');
  process.exit(0);
}

if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (data) => {
  // Skip escape sequences (arrow keys and the like): this stand-in has no use for them.
  const text = data.replace(/\x1b(?:\[[0-9;?<>=]*[ -/]*[@-~]|O.|.)?/g, '');
  for (const ch of text) onKey(ch);
});
process.on('SIGHUP', quit);
process.on('SIGTERM', quit);
out.on('resize', repaint);
setInterval(() => {
  frame++;
  if (state === 'working') redraw();
}, 120);

log([
  `\x1b[1m◆ demo ${readonly ? 'sub-agent' : 'agent'}\x1b[0m \x1b[2m· ${name} · nothing here is real\x1b[0m`,
  '',
  `\x1b[1m❯ ${name.replace(/-/g, ' ')}\x1b[0m`,
  '',
]);
startWork(6 + Math.floor(rand() * 10));
