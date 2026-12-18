import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadTiles, plan, snapshot } from '../src/restore.js';

const A = '11111111-2222-3333-4444-555555555555';
const B = '22222222-2222-3333-4444-555555555555';
const C = '33333333-2222-3333-4444-555555555555';
const D = '44444444-2222-3333-4444-555555555555';

// Reopening the app must bring each tile back on its own conversation, and never open
// a conversation a second time: two programs on one session write over each other.
test('reopening brings each tile back on its conversation, once', () => {
  const shown = [
    { id: 'bg1', kind: 'background', sessionId: 'x' },
    { id: 'run-1', launched: true, cmd: 'claude', cwd: '/home', name: 'claude', titled: false, resume: null },
    { id: 'run-2', launched: true, cmd: `claude --resume ${B}`, cwd: '/w', name: 'Checkout', titled: true, resume: { tool: 'claude', sessionId: B } },
    { id: 'run-3', launched: true, cmd: 'zsh', cwd: '/home', name: 'zsh', titled: false, resume: null },
    { id: 'run-4', launched: true, cmd: `claude --resume ${D}`, cwd: '/w', name: 'Docs', titled: true, resume: { tool: 'claude', sessionId: D } },
    { id: 'run-5', launched: true, cmd: 'aider', cwd: '/home', name: 'aider', titled: false, resume: null },
    { id: 'bg2', kind: 'background', sessionId: 'y' },
  ];
  const twins = new Map([
    ['run-1', { id: 'i1', kind: 'interactive', sessionId: A, cwd: '/shop', name: 'Fix login' }],
    // Cleared inside the tile: a new conversation nothing has been said in yet.
    ['run-2', { id: 'i2', kind: 'interactive', sessionId: C, cwd: '/w', name: 'x' }],
  ]);
  const saved = snapshot(shown, twins, new Set(['run-5']));
  assert.equal(saved.length, 6, 'a tile whose program ended by itself is not kept');
  assert.deepEqual(saved[1], { id: 'run-1', cmd: 'claude', cwd: '/shop', name: 'Fix login', tool: 'claude', sessionId: A });
  assert.equal(saved[2].name, 'Checkout', 'a name it was given stays');

  // Later: bg2 has stopped, and conversation D is now running as a background agent.
  const running = [
    { id: 'bg1', kind: 'background', sessionId: 'x' },
    { id: 'bgD', kind: 'background', sessionId: D },
  ];
  const onDisk = new Set([A, B]);
  const steps = plan(saved, running, (tool, id) => onDisk.has(id));
  assert.deepEqual(steps[0], { use: 'bg1' });
  assert.equal(steps[1].launch.cmd, `claude --resume ${A}`);
  assert.equal(steps[1].launch.cwd, '/shop');
  assert.equal(steps[2].launch.cmd, `claude --resume ${B}`, 'cleared and empty: back on the conversation it opened');
  assert.deepEqual(steps[3].launch, { cmd: 'zsh', cwd: '/home', name: 'zsh', resume: null });
  assert.deepEqual(steps[4], { use: 'bgD' }, 'already running: its tile, not a second copy');
  assert.equal(steps[5], null, 'a stopped background agent is not started');

  // The same conversation remembered twice opens once.
  const twice = plan([saved[1], saved[1]], [], () => true);
  assert.ok(twice[0].launch);
  assert.equal(twice[1], null);
});

test('a saved file that is damaged or tampered with opens nothing dangerous', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-tiles-'));
  const file = path.join(dir, 'tiles.json');
  fs.writeFileSync(file, JSON.stringify({ tiles: [{ cmd: 'claude', tool: 'claude', sessionId: `${A}; rm -rf ~` }], focus: 7 }));
  const saved = loadTiles(file);
  assert.equal(saved.tiles[0].sessionId, '', 'a session id is only ever letters, digits and dashes');
  assert.equal(saved.focus, -1);
  fs.writeFileSync(file, '{ not json');
  assert.deepEqual(loadTiles(file).tiles, []);
  fs.rmSync(dir, { recursive: true, force: true });
});
