import test from 'node:test';
import assert from 'node:assert/strict';
import { InputParser, takeKey } from '../src/input.js';

const LEADER = '\x1c';
const parser = () => new InputParser({ leader: LEADER });
const types = (events) => events.map((e) => e.type);
const typed = (events) => events.filter((e) => e.type === 'data').map((e) => e.data).join('');

// The promise of the grid is that editing shortcuts keep working: whatever the
// terminal sends for them must reach the agent untouched.
test('editing keys pass through byte for byte', () => {
  const keys = [
    '\x15', // Ctrl+U, also what terminals send for Cmd+Delete
    '\x17', // Ctrl+W
    '\x1b\x7f', // Option+Delete
    '\x1bb', // Option+Left
    '\x1bf', // Option+Right
    '\x01', // Ctrl+A / Cmd+Left
    '\x05', // Ctrl+E / Cmd+Right
    '\x1b[A', // Up
    '\x1b[1;5C', // Ctrl+Right
    '\x1b\r', // Option+Enter
    '\x03', // Ctrl+C
    'héllo 👋',
  ];
  for (const key of keys) {
    const p = parser();
    const events = [...p.feed(key), ...p.flush()];
    assert.deepEqual(types(events), ['data'], JSON.stringify(key));
    assert.equal(typed(events), key);
  }
});

test('a mouse report split across two reads is still one mouse event', () => {
  const p = parser();
  assert.deepEqual(p.feed('ab\x1b[<0;12'), [{ type: 'data', data: 'ab' }]);
  assert.ok(p.waiting);
  const [ev] = p.feed(';7M');
  assert.equal(ev.type, 'mouse');
  assert.deepEqual([ev.x, ev.y, ev.button, ev.release, ev.wheel], [11, 6, 0, false, false]);
  assert.equal(p.feed('\x1b[<65;3;4M')[0].wheel, true);
});

test('a lone Esc is passed on once nothing follows it', () => {
  const p = parser();
  assert.deepEqual(p.feed('\x1b'), []);
  assert.deepEqual(p.flush(), [{ type: 'data', data: '\x1b' }]);
});

test('pasted text is never read as a command', () => {
  const p = parser();
  const events = [...p.feed(`\x1b[200~a${LEADER}q\x1b[1;2Db\x1b[20`), ...p.feed('1~z')];
  assert.deepEqual(types(events), ['paste-start', 'data', 'paste-end', 'data']);
  assert.equal(typed(events), `a${LEADER}q\x1b[1;2Dbz`);
});

test('the leader and Shift+arrows are recognised between ordinary keys', () => {
  const p = parser();
  const events = p.feed(`x${LEADER}2y\x1b[1;2Cz`);
  assert.deepEqual(types(events), ['data', 'leader', 'data', 'shift-arrow', 'data']);
  assert.equal(events[3].dir, 'right');
  assert.deepEqual(takeKey('2y'), ['2', 'y']);
  assert.deepEqual(takeKey('\x1b[Dabc'), ['left', 'abc']);
  assert.deepEqual(takeKey('\rx'), ['enter', 'x']);
});

test('with Shift+arrows turned off they go to the agent like any other key', () => {
  const p = new InputParser({ leader: LEADER, shiftArrows: false });
  assert.deepEqual(p.feed('\x1b[1;2D'), [{ type: 'data', data: '\x1b[1;2D' }]);
});

test('a dropped file is told apart from ordinary pasted text', async () => {
  const { droppedPaths } = await import('../src/util.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid drop '));
  const img = path.join(dir, 'Screenshot 1.png');
  fs.writeFileSync(img, 'x');
  const escaped = img.replace(/ /g, '\\ ');
  assert.deepEqual(droppedPaths(escaped), [img], 'Terminal escapes spaces with backslashes');
  assert.deepEqual(droppedPaths(`'${img}' `), [img], 'some terminals quote it instead');
  assert.deepEqual(droppedPaths(`${escaped} ${escaped}`), [img, img], 'several files at once');
  assert.equal(droppedPaths('please fix the bug'), null);
  assert.equal(droppedPaths('/'), null, 'a slash typed for a command');
  assert.equal(droppedPaths('/tmp'), null, 'too shallow to be a dropped file');
  assert.equal(droppedPaths('/no/such/file.png'), null, 'only files that exist');
  fs.rmSync(dir, { recursive: true, force: true });
});
