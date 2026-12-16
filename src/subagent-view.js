#!/usr/bin/env node
// A sub-agent tile: follows the record of one sub-agent's work and prints it as it
// grows. Read-only, because a sub-agent takes its instructions from its parent.
//
//   node subagent-view.js <record.jsonl> <record.meta.json>

import fs from 'node:fs';

const [file, metaFile] = process.argv.slice(2);
const out = process.stdout;

const DIM = '\x1b[2m';
const BOLD = '\x1b[1m';
const OFF = '\x1b[0m';

/** Recorded text is shown, never obeyed: drop anything that could act as a terminal command. */
function safe(text) {
  return String(text ?? '')
    .replace(/\t/g, '  ')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, '');
}

function short(text, max) {
  const t = safe(text).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function print(text = '') {
  out.write(`${text.replace(/\n/g, '\r\n')}\r\n`);
}

/** The one thing worth showing about a tool call: what it was pointed at. */
function toolTarget(input) {
  if (!input || typeof input !== 'object') return '';
  for (const key of ['description', 'command', 'file_path', 'path', 'pattern', 'query', 'url', 'prompt', 'skill']) {
    if (typeof input[key] === 'string' && input[key]) return short(input[key], 120);
  }
  const first = Object.values(input).find((v) => typeof v === 'string' && v);
  return first ? short(first, 120) : '';
}

function resultSummary(content) {
  let text = '';
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) text = content.map((b) => (b && typeof b.text === 'string' ? b.text : '')).join('\n');
  const lines = safe(text).split('\n').filter((l) => l.trim());
  if (!lines.length) return '(no output)';
  const more = lines.length > 1 ? ` (+${lines.length - 1} more line${lines.length === 2 ? '' : 's'})` : '';
  return short(lines[0], 140) + more;
}

let sawBrief = false;

function show(record) {
  const content = record?.message?.content;
  if (record.type === 'user') {
    if (typeof content === 'string') {
      if (sawBrief) return;
      sawBrief = true;
      const lines = safe(content).split('\n');
      print(`${BOLD}❯ ${lines.slice(0, 8).join('\n  ')}${OFF}`);
      if (lines.length > 8) print(`${DIM}  … ${lines.length - 8} more lines in the brief${OFF}`);
      print();
    } else if (Array.isArray(content)) {
      for (const block of content) {
        if (block?.type !== 'tool_result') continue;
        const colour = block.is_error ? '\x1b[31m' : DIM;
        print(`${colour}  └ ${resultSummary(block.content)}${OFF}`);
      }
    }
  } else if (record.type === 'assistant' && Array.isArray(content)) {
    for (const block of content) {
      if (block?.type === 'text' && block.text?.trim()) {
        print();
        print(safe(block.text).trim());
        print();
      } else if (block?.type === 'tool_use') {
        print(`\x1b[36m●${OFF} ${BOLD}${short(block.name, 40)}${OFF} ${toolTarget(block.input)}`);
      }
    }
  }
}

let offset = 0;
let partial = '';

function readMore() {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return;
  }
  if (stat.size < offset) offset = 0; // the record was replaced: start again
  if (stat.size === offset) return;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(stat.size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    offset = stat.size;
    const text = partial + buf.toString('utf8');
    const lines = text.split('\n');
    partial = lines.pop(); // the last piece may be a line still being written
    for (const line of lines) {
      if (!line.trim()) continue;
      // Cheap skip of the large bookkeeping lines before parsing them.
      if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
      try {
        show(JSON.parse(line));
      } catch {
        // Not a complete record: ignore it.
      }
    }
  } finally {
    fs.closeSync(fd);
  }
}

let finished = false;

function checkFinished() {
  if (finished) return;
  try {
    if (JSON.parse(fs.readFileSync(metaFile, 'utf8')).finished === true) {
      readMore();
      finished = true;
      print();
      print(`\x1b[38;5;78m✓ Finished.${OFF} ${DIM}Its result went back to the agent that started it.${OFF}`);
    }
  } catch {
    // No status yet.
  }
}

let meta = {};
try {
  meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
} catch {
  // Shown without its heading.
}
print(`${BOLD}◇ sub-agent${OFF}${DIM}${meta.agentType ? ` · ${short(meta.agentType, 30)}` : ''} · read-only: this follows its work live${OFF}`);
print();

// Keys go nowhere: a sub-agent takes its instructions from its parent.
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on('data', () => {});
process.on('SIGHUP', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

readMore();
checkFinished();
setInterval(() => {
  readMore();
  checkFinished();
}, 700);
