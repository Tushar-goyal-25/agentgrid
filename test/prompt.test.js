import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { promptState } from '../src/prompt.js';

const { Terminal } = createRequire(import.meta.url)('@xterm/headless');
const RULE = '─'.repeat(50);

async function screen(...rows) {
  const term = new Terminal({ cols: 60, rows: 12, allowProposedApi: true });
  await new Promise((done) => term.write(rows.join('\r\n'), done));
  return term;
}
const box = (line) => screen('● Done.', '', RULE, line, RULE, '  ⏵⏵ auto mode on');

// ← on Claude's empty box opens agentgrid's list; with text typed it must reach Claude.
// Claude's own suggestion in an empty box is grey or dim, and must count as empty.
test('the input box reads as empty under Claude\'s own hint, and not with typed text', async () => {
  assert.equal(promptState(await box('❯ ')), true);
  assert.equal(promptState(await box('❯ \x1b[7m \x1b[0m')), true, 'only the cursor');
  assert.equal(promptState(await box('❯ \x1b[7mT\x1b[0m\x1b[90mry "fix the lint errors"\x1b[0m')), true, 'grey hint');
  assert.equal(promptState(await box('❯ \x1b[2mTry "refactor this"\x1b[0m')), true, 'dim hint');
  assert.equal(promptState(await box('❯ \x1b[38;2;153;153;153mTry "explain"\x1b[0m')), true, 'grey in 24-bit colour');
  assert.equal(promptState(await box('❯ fix the bug')), false);
  assert.equal(promptState(await box('❯ fix\x1b[90m the login bug\x1b[0m')), false, 'typed, then a suggestion');
  assert.equal(promptState(await box('❯ \x1b[38;5;211m!ls\x1b[0m')), false, 'coloured typed text');
  assert.equal(promptState(await screen('loading…')), null, 'no box on screen');
});
