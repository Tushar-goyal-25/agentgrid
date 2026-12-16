import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeProviders } from '../src/providers.js';
import { normalise } from '../src/sessions.js';

const source = (name) => {
  let result = [];
  let fail = null;
  return {
    set: (list) => { result = list; fail = null; },
    fail: (msg) => { fail = new Error(msg); },
    provider: {
      async list() {
        if (fail) throw fail;
        return result;
      },
      command: (s) => ({ file: name, args: [s.id] }),
    },
  };
};

test('one source failing for a moment keeps its tiles, and says what is wrong', async () => {
  const a = source('claude');
  const b = source('codex');
  a.set([{ id: 'c1', startedAt: '1' }]);
  b.set([{ id: 'x1', startedAt: '2' }]);
  const p = mergeProviders([a.provider, b.provider]);
  assert.deepEqual((await p.list()).map((s) => s.id), ['c1', 'x1']);
  a.fail('"claude" was not found');
  assert.deepEqual((await p.list()).map((s) => s.id), ['c1', 'x1'], 'last good list kept');
  assert.match(p.warning, /claude/);
  a.set([]);
  assert.deepEqual((await p.list()).map((s) => s.id), ['x1'], 'gone once it answers without them');
  assert.equal(p.warning, '');
  assert.equal(p.command({ id: 'x1' }).file, 'codex', 'each tile opened by its own source');
});

test('a session listed without an id or name is named by its session id', () => {
  const s = normalise({ sessionId: 'abc-123', kind: 'interactive', pid: 9 });
  assert.equal(s.id, 'abc-123');
  assert.equal(s.name, 'abc-123');
  assert.equal(s.kind, 'interactive');
  assert.equal(s.pid, '9');
});
