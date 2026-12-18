import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadNames, nameKey, setName } from '../src/names.js';
import { withLaunched } from '../src/launched.js';

// A name belongs to the conversation, so it survives the tile; clearing it gives the
// tile back its own.
test('a tile name is kept with its conversation, and clearing it restores the original', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-names-'));
  const file = path.join(dir, 'names.json');
  assert.equal(nameKey({ id: '9a8b7c6d', sessionId: '9a8b7c6d-1111-4222-8333-944455556666' }), '9a8b7c6d-1111-4222-8333-944455556666');
  assert.equal(nameKey({ id: 'codex-01a1f438-aaaa-76a3-a245-63b61254ab99', sessionId: '' }), '01a1f438-aaaa-76a3-a245-63b61254ab99', 'as the history knows it');
  setName('abc', '  Login\tfix \x1b[31m\n', file);
  assert.equal(loadNames(file).get('abc'), 'Login fix [31m', 'one line, no control characters');
  setName('abc', '', file);
  assert.equal(loadNames(file).has('abc'), false);
  fs.rmSync(dir, { recursive: true, force: true });

  const p = withLaunched(null);
  const s = p.launch('claude');
  p.rename(s.id, 'Checkout');
  assert.equal(p.findStarted((x) => x.id === s.id).name, 'Checkout');
  p.rename(s.id, '');
  assert.equal(p.findStarted((x) => x.id === s.id).name, 'claude');
});
