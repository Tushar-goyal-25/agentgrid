import test from 'node:test';
import assert from 'node:assert/strict';
import { withLaunched, nameFor, shellLine } from '../src/launched.js';

const claude = (list, fail = false) => ({
  empty: ['none'],
  async list() {
    if (fail) throw new Error('claude is missing');
    return list;
  },
  command: (s) => ({ file: 'claude', args: ['attach', s.id] }),
  children: (s) => ({ key: s.sessionId }),
});

test('agents started here sit beside the ones the base provider finds', async () => {
  const p = withLaunched(claude([{ id: 'c1', name: 'bg', startedAt: '1', sessionId: 's1' }]));
  const s = p.launch('codex --model o4');
  const list = await p.list();
  assert.deepEqual(list.map((x) => x.id), ['c1', s.id]);
  const mine = list.find((x) => x.id === s.id);
  assert.equal(mine.launched, true);
  assert.equal(mine.name, 'codex');
  // Run through the shell so quoting, pipes and PATH lookups work as typed.
  assert.deepEqual(p.command(mine).args, ['-c', 'exec codex --model o4']);
  assert.deepEqual(p.command(list[0]).args, ['attach', 'c1'], 'base agents still attach');
  assert.equal(p.children(mine), null, 'started agents have no sub-agent records');
  assert.deepEqual(p.children(list[0]), { key: 's1' });
});

test('a failing base provider does not hide agents started here', async () => {
  const p = withLaunched(claude([], true));
  await assert.rejects(p.list(), /missing/, 'with nothing started, the error still shows');
  p.launch('codex');
  assert.equal((await p.list()).length, 1);
});

test('closing a started agent removes its tile; names stay told apart', async () => {
  const p = withLaunched(null);
  const a = p.launch('codex');
  const b = p.launch('codex');
  assert.notEqual(a.name, b.name, 'two codex tiles get different names');
  assert.equal(p.close(a.id), true);
  assert.deepEqual((await p.list()).map((x) => x.id), [b.id]);
  assert.equal(p.close('nope'), false);
  const c = p.launch('codex');
  assert.notEqual(c.name, b.name, 'a name is not reused after a tile closes');
  assert.equal(p.launch('   '), null, 'an empty command starts nothing');
});

test('a tile is named after the program, not its path or env settings', () => {
  assert.equal(nameFor('codex'), 'codex');
  assert.equal(nameFor('/opt/homebrew/bin/gemini -p hi'), 'gemini');
  assert.equal(nameFor('FOO=1 npx aider --yes'), 'aider');
  assert.equal(nameFor('codex resume --last'), 'codex resume');
});

test('only a single plain command is exec\'d; anything more runs as typed', () => {
  assert.equal(shellLine('codex --model o4'), 'exec codex --model o4');
  assert.equal(shellLine('cd ~/api && codex'), 'cd ~/api && codex');
  assert.equal(shellLine('FOO=1 codex'), 'FOO=1 codex');
  assert.equal(shellLine('gemini | tee log'), 'gemini | tee log');
  assert.equal(shellLine('cd api'), 'cd api');
});

test('dropTwins: a Claude started in a tile is not shown a second time', async () => {
  const { dropTwins } = await import('../src/launched.js');
  const list = [
    { id: 'run-1', launched: true, program: 'claude', startedAt: '1' },
    { id: 'abc', pid: '4242', kind: 'interactive' }, // the same claude, found by the scan
    { id: 'def', pid: '777', kind: 'interactive' }, // someone else's
  ];
  assert.deepEqual(dropTwins(list, (id) => (id === 'run-1' ? 4242 : undefined)).map((s) => s.id), ['run-1', 'def']);
});
