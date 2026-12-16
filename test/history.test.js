import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { history, resumeCommand } from '../src/history.js';

test('history lists Claude and Codex sessions, newest first, with their names', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-hist-'));
  const proj = path.join(dir, 'claude', 'projects', '-work-shop');
  fs.mkdirSync(path.join(proj, '11111111-2222-3333-4444-555555555555', 'subagents'), { recursive: true });
  const a = path.join(proj, '11111111-2222-3333-4444-555555555555.jsonl');
  fs.writeFileSync(a, [
    { type: 'user', cwd: '/work/shop', message: { content: '<command-name>/clear</command-name>' } },
    { type: 'user', cwd: '/work/shop', message: { content: 'redesign the checkout' } },
    { type: 'ai-title', aiTitle: 'Checkout redesign' },
    { type: 'agent-name', agentName: 'checkout' },
  ].map((r) => JSON.stringify(r)).join('\n'));
  const b = path.join(proj, '66666666-2222-3333-4444-555555555555.jsonl');
  fs.writeFileSync(b, JSON.stringify({ type: 'user', cwd: '/work/shop', message: { content: [{ type: 'text', text: 'fix the login bug' }] } }));
  const day = path.join(dir, 'codex', 'sessions', '2026', '12', '01');
  fs.mkdirSync(day, { recursive: true });
  const c = path.join(day, 'rollout-2026-12-01T10-00-00-01a1f438-aaaa-76a3-a245-63b61254ab99.jsonl');
  fs.writeFileSync(c, [
    { type: 'session_meta', payload: { cwd: '/work/api' } },
    { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'add rate limits' }] } } },
  ].map((r) => JSON.stringify(r)).join('\n'));
  const t = Date.now() / 1000;
  fs.utimesSync(a, t - 100, t - 100);
  fs.utimesSync(b, t - 10, t - 10);
  fs.utimesSync(c, t - 50, t - 50);

  const list = history({ claudeRoot: path.join(dir, 'claude'), codexRoot: path.join(dir, 'codex') });
  assert.deepEqual(list.map((e) => e.name), ['fix the login bug', 'add rate limits', 'checkout']);
  assert.equal(list[2].cwd, '/work/shop');
  assert.equal(list[2].prompt, 'redesign the checkout', 'the first thing typed, not a command echo');
  assert.equal(resumeCommand(list[2]), 'claude --resume 11111111-2222-3333-4444-555555555555');
  assert.equal(resumeCommand(list[1]), 'codex resume 01a1f438-aaaa-76a3-a245-63b61254ab99');
  fs.rmSync(dir, { recursive: true, force: true });
});
