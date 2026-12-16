import test from 'node:test';
import assert from 'node:assert/strict';
import { findAttached } from '../src/focus.js';

const ps = [
  '  101 ttys001  /opt/homebrew/bin/claude attach cd7ea3c2',
  '  102 ttys004  node /x/bin/agentgrid.js',
  '  103 ttys005  claude attach 46ea33f6',
  '  104 ??       /usr/local/bin/claude attach "f05 permissions"',
  '  105 ttys007  vim claude attach cd7ea3c2.txt',
  '  106 ttys008  /Users/me/bin/claude-nightly attach aa11bb22',
  '  107 ttys009  node /opt/lib/claude-code/cli.js attach cc33dd44',
].join('\n');

test('finds the terminal a session is already open in, leaving out our own', () => {
  assert.deepEqual(findAttached(ps, 'cd7ea3c2'), { pid: 101, tty: 'ttys001' });
  assert.deepEqual(findAttached(ps, '46ea33f6'), { pid: 103, tty: 'ttys005' });
  assert.equal(findAttached(ps, 'cd7ea3c2', [101]), null, 'our own live view is not "another window"');
  assert.equal(findAttached(ps, 'deadbeef'), null);
  assert.equal(findAttached(ps, 'cd7ea3c2.txt'), null, 'only real attach commands count');
  assert.deepEqual(findAttached(ps, 'aa11bb22'), { pid: 106, tty: 'ttys008' }, 'a claude program under another name');
  assert.deepEqual(findAttached(ps, 'cc33dd44'), { pid: 107, tty: 'ttys009' }, 'claude run by node');
});

test('the window to bring forward is found by walking up from the process showing the session', async () => {
  const { ttysUp } = await import('../src/focus.js');
  // Terminal tab ttys050 runs zsh, which runs agentgrid, whose tile runs `claude attach`
  // on a terminal of agentgrid's own (ttys058), which is no window at all.
  const table = [
    '33983     1 ttys050  -zsh',
    '34446 33983 ttys050  node bin/agentgrid.js',
    '34468 34446 ttys058  claude attach 97e9b6f1',
    '50000     1 ??       claude daemon',
  ].join('\n');
  assert.deepEqual(ttysUp(table, 34468), ['ttys058', 'ttys050'], 'its own terminal first, then the window it lives in');
  assert.deepEqual(ttysUp(table, 50000), [], 'a process with no terminal has no window');
  assert.deepEqual(ttysUp(table, 99999), []);
});

test('attachedOutside: sessions attached by other windows, not by agentgrid itself', async () => {
  const { attachedOutside } = await import('../src/focus.js');
  const ps = [
    '  100     1 node bin/agentgrid.js',
    '  101   100 claude attach aaaa1111',
    '  102   101 /bin/sh -c something',
    '  200     1 -zsh',
    '  201   200 claude attach bbbb2222',
    '  202   200 vim claude attach cccc3333',
  ].join('\n');
  assert.deepEqual([...attachedOutside(ps, 100)], ['bbbb2222']);
  assert.deepEqual([...attachedOutside(ps, 999)].sort(), ['aaaa1111', 'bbbb2222']);
});
