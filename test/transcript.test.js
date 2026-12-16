import test from 'node:test';
import assert from 'node:assert/strict';
import { Renderer } from '../src/transcript.js';

const plain = (lines) => lines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, ''));

test('a Claude Code session shows every prompt, reply and tool call, not its bookkeeping', () => {
  const r = new Renderer('claude');
  const out = plain([
    ...r.render({ type: 'user', message: { content: 'fix the login bug' } }),
    ...r.render({ type: 'user', isMeta: true, message: { content: 'hidden reminder' } }),
    ...r.render({ type: 'user', message: { content: '<command-name>/clear</command-name>' } }),
    ...r.render({ type: 'assistant', message: { content: [{ type: 'text', text: 'Looking now.' }, { type: 'tool_use', name: 'Read', input: { file_path: 'src/login.js' } }] } }),
    ...r.render({ type: 'user', message: { content: [{ type: 'tool_result', content: 'line one\nline two' }] } }),
    ...r.render({ type: 'user', message: { content: 'now add a test' } }),
  ]).join('\n');
  assert.match(out, /❯ fix the login bug/);
  assert.match(out, /❯ now add a test/, 'later prompts show too, not only the first');
  assert.match(out, /Looking now\./);
  assert.match(out, /● Read src\/login\.js/);
  assert.match(out, /└ line one \(\+1 more line\)/);
  assert.doesNotMatch(out, /hidden reminder|command-name/);
});

test('a Codex session shows prompts, replies and tool calls, and skips its own setup', () => {
  const r = new Renderer('codex');
  const ev = (payload, type = 'response_item') => r.render({ type, payload });
  const out = plain([
    ...ev({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'You are Codex' }] }),
    ...ev({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for /x' }] }),
    ...ev({ type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'speed up the build' }] } }, 'event_msg'),
    ...ev({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Profiling first.' }] }),
    ...ev({ type: 'function_call', name: 'shell', arguments: '{"command":["npm","run","build"]}' }),
    ...ev({ type: 'function_call_output', output: 'built in 4s' }),
    ...ev({ type: 'custom_tool_call', name: 'exec', input: 'const a = 1' }),
    ...ev({ type: 'reasoning', summary: [] }),
  ]).join('\n');
  assert.match(out, /❯ speed up the build/);
  assert.match(out, /Profiling first\./);
  assert.match(out, /● shell npm run build/);
  assert.match(out, /└ built in 4s/);
  assert.match(out, /● exec const a = 1/);
  assert.doesNotMatch(out, /You are Codex|AGENTS\.md/);
});

test('recorded text cannot act as a terminal command', () => {
  const out = new Renderer('claude').render({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi\x1b]52;c;evil\x07 there' }] } });
  assert.ok(out.every((l) => !l.includes('\x1b]') && !l.includes('\x07')));
});

test('long lines wrap between words at the tile width, keeping colours intact', async () => {
  const { wrap } = await import('../src/transcript.js');
  const strip = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const lines = wrap('the quick brown fox jumps over the lazy dog', 12);
  assert.deepEqual(lines, ['the quick', 'brown fox', 'jumps over', 'the lazy dog']);
  const coloured = wrap('\x1b[1mbold words that run long\x1b[0m', 10).map(strip);
  assert.deepEqual(coloured, ['bold words', 'that run', 'long']);
  assert.deepEqual(wrap('abcdefghijklmnop', 5), ['abcde', 'fghij', 'klmno', 'p'], 'a word longer than the line is cut');
  assert.deepEqual(wrap('', 10), ['']);
});
