import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexProvider } from '../src/codex.js';

function fakeCodexHome() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-codex-'));
  const t = new Date();
  const two = (n) => String(n).padStart(2, '0');
  const day = path.join(root, 'sessions', String(t.getFullYear()), two(t.getMonth() + 1), two(t.getDate()));
  fs.mkdirSync(day, { recursive: true });
  const write = (id, cwd, prompt, ageMs) => {
    const file = path.join(day, `rollout-2026-12-16T10-00-00-${id}.jsonl`);
    const lines = [
      { type: 'session_meta', payload: { id, cwd, timestamp: '2026-12-16T10:00:00.000Z' } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions' }] } },
      { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: prompt }] } } },
    ];
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const when = (Date.now() - ageMs) / 1000;
    fs.utimesSync(file, when, when);
    return file;
  };
  return { root, write };
}

test('Codex sessions written to lately get a tile, named by their first prompt', async () => {
  const { root, write } = fakeCodexHome();
  const live = write('01a1f438-dcf1-76a3-a245-63b61254ab99', '/work/shop', 'speed up the checkout page please', 60 * 1000);
  write('01a1f438-0000-76a3-a245-000000000000', '/work/old', 'an old question', 3 * 60 * 60 * 1000);
  const p = codexProvider({ root });
  const list = await p.list();
  assert.equal(list.length, 1, 'only the session active lately');
  const s = list[0];
  assert.equal(s.id, 'codex-01a1f438-dcf1-76a3-a245-63b61254ab99');
  assert.equal(s.cwd, '/work/shop');
  assert.match(s.name, /^speed up the checkout/);
  assert.equal(s.watch, true);
  const cmd = p.command(s);
  assert.deepEqual(cmd.args.slice(1), ['codex', live, s.name, 'window']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('no Codex folder means no Codex tiles, and no error', async () => {
  assert.deepEqual(await codexProvider({ root: '/nonexistent/codex' }).list(), []);
});

test('a resumed session is found in the folder of the day it began', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-codex-'));
  const day = path.join(root, 'sessions', '2025', '01', '09');
  fs.mkdirSync(day, { recursive: true });
  const file = path.join(day, 'rollout-2025-01-09T10-00-00-01a1f438-aaaa-76a3-a245-63b61254ab99.jsonl');
  fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { cwd: '/w' } }) + '\n');
  const list = await codexProvider({ root }).list();
  assert.equal(list.length, 1, 'written to just now, so it is open');
  fs.rmSync(root, { recursive: true, force: true });
});
