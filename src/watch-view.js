#!/usr/bin/env node
// A watch tile: follows an agent's transcript as it grows and prints it. Read-only:
// the agent takes its input somewhere else (its own terminal, or the agent that
// started it), so keys typed here go nowhere.
//
//   node watch-view.js sub    <record.jsonl> <record.meta.json>   a sub-agent
//   node watch-view.js claude <session.jsonl> <name>              a Claude Code session
//   node watch-view.js codex  <rollout.jsonl> <name>              a Codex session

import fs from 'node:fs';
import { Renderer, short, wrap } from './transcript.js';

const [kind, file, extra, where] = process.argv.slice(2);
const out = process.stdout;
const DIM = '\x1b[2m';
const BOLD = '\x1b[1m';
const OFF = '\x1b[0m';
// A long session is joined near its end: replaying hours of work would bury the present.
const TAIL_BYTES = 384 * 1024;

let renderer = new Renderer(kind === 'codex' ? 'codex' : 'claude', { firstPromptOnly: kind === 'sub' });
// Only lines that can matter are parsed; the rest of a transcript is bookkeeping.
const worth = kind === 'codex'
  ? (line) => line.includes('"response_item"') || line.includes('"UserMessage"')
  : (line) => line.includes('"type":"user"') || line.includes('"type":"assistant"');

// Wrapped here, between words, at the tile's width: the terminal would cut mid-word.
function print(text = '') {
  const width = out.columns || 80;
  for (const line of text.split('\n')) {
    // A prompt band fills its row with \x1b[K: repeat that on every wrapped row.
    const band = line.includes('\x1b[K');
    for (const row of wrap(line.replace(/\x1b\[K/g, ''), width)) out.write(`${row}${band ? '\x1b[K' : ''}\r\n`);
  }
}

let offset = -1;
let partial = '';

function readMore() {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return;
  }
  let skipFirst = false;
  if (offset < 0) {
    offset = kind !== 'sub' && stat.size > TAIL_BYTES ? stat.size - TAIL_BYTES : 0;
    if (offset > 0) {
      skipFirst = true; // joined mid-line
      print(`${DIM}… earlier work not shown${OFF}`);
    }
  }
  if (stat.size < offset) offset = 0; // the transcript was replaced: start again
  if (stat.size === offset) return;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(stat.size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    offset = stat.size;
    const lines = (partial + buf.toString('utf8')).split('\n');
    partial = lines.pop(); // the last piece may be a line still being written
    if (skipFirst) lines.shift();
    for (const line of lines) {
      if (!line.trim() || !worth(line)) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue; // not a complete record
      }
      for (const l of renderer.render(record)) print(l);
    }
  } finally {
    fs.closeSync(fd);
  }
}

let finished = false;

function checkFinished() {
  if (kind !== 'sub' || finished) return;
  try {
    if (JSON.parse(fs.readFileSync(extra, 'utf8')).finished === true) {
      readMore();
      finished = true;
      print();
      print(`\x1b[38;5;78m✓ Finished.${OFF} ${DIM}Its result went back to the agent that started it.${OFF}`);
    }
  } catch {
    // No status yet.
  }
}


if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on('data', () => {});
process.on('SIGHUP', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

heading();
function heading() {
  if (kind === 'sub') {
    let meta = {};
    try {
      meta = JSON.parse(fs.readFileSync(extra, 'utf8'));
    } catch {
      // Shown without its heading.
    }
    print(`${BOLD}◇ sub-agent${OFF}${DIM}${meta.agentType ? ` · ${short(meta.agentType, 30)}` : ''} · read-only: this follows its work live${OFF}`);
  } else {
    const app = kind === 'codex' ? 'Codex' : 'Claude Code';
    const how =
      where === 'elsewhere'
        ? `${app} · open in another window, so shown read-only here · close it there and this tile becomes the session`
        : where === 'background'
        ? `${app} background agent · type below to talk to it`
        : kind === 'codex'
          ? `${app} · type below to queue a message`
          : `${app} in another window · type there`;
    print(`${DIM}${how}${OFF}`);
  }
  print();
}

// A new size: clear the tile and its scrollback, and print it all again at the new width.
let redrawTimer = null;
out.on('resize', () => {
  clearTimeout(redrawTimer);
  redrawTimer = setTimeout(() => {
    out.write('\x1b[0m\x1b[H\x1b[2J\x1b[3J');
    offset = -1;
    partial = '';
    finished = false;
    renderer = new Renderer(kind === 'codex' ? 'codex' : 'claude', { firstPromptOnly: kind === 'sub' });
    heading();
    readMore();
    checkFinished();
  }, 150);
});

readMore();
checkFinished();
setInterval(() => {
  readMore();
  checkFinished();
}, 700);
