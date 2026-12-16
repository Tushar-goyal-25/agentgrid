import test from 'node:test';
import assert from 'node:assert/strict';
import { findAttached } from '../src/focus.js';

const ps = [
  '  101 ttys001  /opt/homebrew/bin/claude attach cd7ea3c2',
  '  102 ttys004  node /x/bin/agentgrid.js',
  '  103 ttys005  claude attach 46ea33f6',
  '  104 ??       /usr/local/bin/claude attach "f05 permissions"',
  '  105 ttys007  vim claude attach cd7ea3c2.txt',
].join('\n');

test('finds the terminal a session is already open in, leaving out our own', () => {
  assert.deepEqual(findAttached(ps, 'cd7ea3c2'), { pid: 101, tty: 'ttys001' });
  assert.deepEqual(findAttached(ps, '46ea33f6'), { pid: 103, tty: 'ttys005' });
  assert.equal(findAttached(ps, 'cd7ea3c2', [101]), null, 'our own live view is not "another window"');
  assert.equal(findAttached(ps, 'deadbeef'), null);
  assert.equal(findAttached(ps, 'cd7ea3c2.txt'), null, 'only real attach commands count');
});
