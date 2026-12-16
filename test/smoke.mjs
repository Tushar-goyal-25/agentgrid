// End-to-end check: runs the real program in a simulated terminal with stand-in agents
// and looks at what ends up on screen. Run with `npm run smoke` (takes a few seconds).
//
//   node test/smoke.mjs            run the checks
//   node test/smoke.mjs --show     also print the screens

import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const pty = require('node-pty');
const { Terminal } = require('@xterm/headless');

const BIN = fileURLToPath(new URL('../bin/agentgrid.js', import.meta.url));
const SHOW = process.argv.includes('--show');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// node-pty's macOS helper can lose its execute bit in npm; the program repairs it on
// first use, and this harness needs it before then.
for (const f of [`prebuilds/${process.platform}-${process.arch}/spawn-helper`, 'build/Release/spawn-helper']) {
  const file = path.join(path.dirname(require.resolve('node-pty/package.json')), f);
  if (fs.existsSync(file)) fs.chmodSync(file, 0o755);
}

function launch(args, cols = 150, rows = 44, env = {}) {
  const term = new Terminal({ cols, rows, allowProposedApi: true });
  const proc = pty.spawn(process.execPath, [BIN, ...args], {
    name: 'xterm-256color',
    cols,
    rows,
    env: { ...process.env, TERM_PROGRAM: 'smoke-test', COLORTERM: 'truecolor', XDG_CONFIG_HOME: os.tmpdir(), ...env },
  });
  let exit = null;
  proc.onData((d) => term.write(d));
  proc.onExit((e) => (exit = e));
  return {
    proc,
    term,
    send: (s) => proc.write(s),
    get exit() {
      return exit;
    },
    screen() {
      const lines = [];
      for (let y = 0; y < rows; y++) lines.push(term.buffer.active.getLine(y).translateToString(true));
      return lines;
    },
    async until(test, what, ms = 8000) {
      const end = Date.now() + ms;
      for (;;) {
        await sleep(60);
        const lines = this.screen();
        if (test(lines)) return lines;
        if (Date.now() > end) {
          console.error(lines.join('\n'));
          assert.fail(`timed out waiting for: ${what}`);
        }
      }
    },
    show(title) {
      if (SHOW) console.log(`\n── ${title} ${'─'.repeat(60)}\n${this.screen().join('\n')}`);
    },
  };
}

const click = (x, y) => `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`;
const LEADER = '\x1c';
// A tile's title bar reads "<number> <agent name>"; count those below the top bar.
const TITLE = /\d (fix-login-redirect|add-export-to-csv|upgrade-test-runner|refactor-billing-module|write-onboarding-docs|speed-up-search-index|tidy-feature-flags|migrate-image-storage)/g;
const tiles = (lines) => (lines.slice(1).join('\n').match(TITLE) || []).length;
const SUB_TITLE = /\d (explore-auth-code|review-the-diff|check-test-coverage|find-dead-code|read-api-docs|trace-slow-query|compare-two-approaches)/g;
const subTiles = (lines) => (lines.slice(1).join('\n').match(SUB_TITLE) || []).length;

// ── 1. tiles appear, a new agent gets its own tile, keys and mouse switch focus ──
{
  const g = launch(['--demo', '4']);
  let lines = await g.until((l) => tiles(l) === 3, 'three tiles at the start');
  g.show('three agents');
  assert.match(lines[0], /agentgrid/);
  assert.match(lines[0], /1 fix-login-redirect/);

  lines = await g.until((l) => tiles(l) === 4, 'the fourth agent to get a tile on its own');
  g.show('fourth agent arrived');
  assert.match(lines[0], /4 refactor-bill/);

  // Typing reaches the focused agent (1), and Ctrl+U (what terminals send for
  // "delete the line") clears it there.
  g.send('hello there');
  await g.until((l) => l.some((x) => x.includes('❯ hello there')), 'typed text in the focused tile');
  g.send('\x15');
  await g.until((l) => !l.some((x) => x.includes('hello there')), 'Ctrl+U to clear the line');

  // Leader then 2 moves focus: typing now lands in the second tile, on the right.
  g.send(`${LEADER}2`);
  g.send('beta');
  lines = await g.until((l) => l.some((x) => x.includes('❯ beta')), 'typing in tile 2');
  const row = lines.find((x) => x.includes('❯ beta'));
  assert.ok(row.indexOf('❯ beta') > 60, 'tile 2 is on the right half');
  g.send('\x15');

  // Shift+Left goes back to tile 1.
  g.send('\x1b[1;2D');
  g.send('alpha');
  lines = await g.until((l) => l.some((x) => x.includes('❯ alpha')), 'typing in tile 1 after Shift+Left');
  assert.ok(lines.find((x) => x.includes('❯ alpha')).indexOf('❯ alpha') < 10);
  g.send('\x15');

  // A click in the bottom-right tile focuses it.
  g.send(click(120, 35));
  g.send('gamma');
  lines = await g.until((l) => l.some((x) => x.includes('❯ gamma')), 'typing in the clicked tile');
  const at = lines.findIndex((x) => x.includes('❯ gamma'));
  assert.ok(at > 22 && lines[at].indexOf('❯ gamma') > 60, 'the clicked tile is bottom right');
  g.send('\x15');

  // Zoom: one agent fills the window; again returns to the grid.
  g.send(`${LEADER}z`);
  lines = await g.until((l) => tiles(l) === 1 && /one agent/.test(l[0]), 'zoomed view');
  g.show('zoomed');
  g.send(`${LEADER}z`);
  await g.until((l) => tiles(l) === 4 && /grid/.test(l[0]), 'back to the grid');

  // Main + side view, then help, then quit.
  g.send(`${LEADER}m`);
  await g.until((l) => /main \+ side/.test(l[0]), 'main + side view');
  g.show('main + side');
  g.send(`${LEADER}?`);
  await g.until((l) => l.some((x) => x.includes('agentgrid keys')), 'help');
  g.show('help');
  g.send('x');
  await g.until((l) => !l.some((x) => x.includes('agentgrid keys')), 'help closed by a key');
  g.send(`${LEADER}q`);
  const end = Date.now() + 3000;
  while (!g.exit && Date.now() < end) await sleep(50);
  assert.equal(g.exit?.exitCode, 0, 'quits cleanly');
}

// ── 2a. by default every new agent gets a tile in the same window ──
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-smoke-'));
  const log = path.join(dir, 'opened.txt');
  const g = launch(['--demo', '8', '--demo-instant', '--window-cmd', `echo {cmd} >> ${log}; true`], 180, 50);
  const lines = await g.until((l) => tiles(l) === 8, 'eight tiles in one window');
  g.show('eight agents, auto tiles');
  assert.doesNotMatch(lines[0], /window 1\//, 'no second window of agents');
  await sleep(2500);
  assert.ok(!fs.existsSync(log), 'no other window is asked for');
  g.send(`${LEADER}q`);
  const end = Date.now() + 3000;
  while (!g.exit && Date.now() < end) await sleep(50);
  assert.equal(g.exit?.exitCode, 0);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 2b. with --tiles 6: six tiles here, the rest asked for in another window ──
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-smoke-'));
  const log = path.join(dir, 'opened.txt');
  const g = launch(['--demo', '8', '--demo-instant', '--tiles', '6', '--window-cmd', `echo {cmd} >> ${log}; true`], 180, 50);
  let lines = await g.until((l) => tiles(l) === 6 && /window 1\/2/.test(l[0]), 'six tiles and a second window');
  g.show('eight agents, window 1');
  assert.equal(tiles(lines), 6, 'never more than six tiles in a window');

  await g.until(() => fs.existsSync(log), 'the request for a second window');
  await sleep(2500); // two more checks of the agent list
  const opened = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(opened.length, 1, 'the second window is asked for once, not on every check');
  assert.match(opened[0], /--window 2 /);
  assert.match(opened[0], /--auto-close/);
  assert.match(opened[0], /--tiles 6/, 'the second window splits the agents the same way');

  // The same agents can be paged to in this window.
  g.send(`${LEADER}]`);
  lines = await g.until((l) => /window 2\/2/.test(l[0]) && tiles(l) === 2, 'window 2 shows the last two agents');
  g.show('eight agents, window 2');
  assert.match(lines[0], /1 tidy-feature-flags/);
  g.send(`${LEADER}q`);
  const end = Date.now() + 3000;
  while (!g.exit && Date.now() < end) await sleep(50);
  assert.equal(g.exit?.exitCode, 0);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 3. sub-agents: another window is asked for; shown here, up to ten tiles; any tile can go full ──
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-smoke-'));
  const log = path.join(dir, 'opened.txt');
  const g = launch(['--demo', '3', '--window-cmd', `echo {cmd} >> ${log}; true`], 200, 56);
  let lines = await g.until((l) => tiles(l) === 3 && l.some((x) => x.includes('7 sub-agents')), 'a sub-agent count on the third tile');

  // Leader 3, leader S: the third agent's sub-agents are asked for in another window.
  g.send(`${LEADER}3${LEADER}S`);
  await g.until(() => fs.existsSync(log), 'the request for a sub-agent window');
  const asked = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(asked.length, 1);
  assert.match(asked[0], /--subagents demo-03 /);
  assert.doesNotMatch(asked[0], /--auto-close/, 'a window you asked for stays until you close it');

  // Leader s (or a click on "7 sub-agents") shows them in this window: seven tiles in one window.
  g.send(`${LEADER}s`);
  lines = await g.until(
    (l) => /sub-agents of upgrade-test-runner/.test(l[0]) && subTiles(l) === 7,
    'seven sub-agent tiles in one window',
  );
  g.show('seven sub-agents');
  assert.doesNotMatch(lines[0], /window 1\//, 'seven sub-agents fit one window');

  // Clicking "full" on a tile makes it fill the window; "tiles" brings the rest back.
  const y = lines.findIndex((x, i) => i > 0 && x.includes(' full'));
  const x = lines[y].lastIndexOf(' full') + 2;
  g.send(click(x, y));
  lines = await g.until((l) => subTiles(l) === 1 && l[1].includes(' tiles'), 'one tile filling the window');
  g.show('one sub-agent, full window');
  g.send(click(lines[1].lastIndexOf(' tiles') + 2, 1));
  await g.until((l) => subTiles(l) === 7, 'all seven tiles again');

  // Back to the agents.
  g.send(`${LEADER}b`);
  await g.until((l) => tiles(l) === 3 && !/sub-agents of/.test(l[0]), 'back to the three agents');
  g.send(`${LEADER}q`);
  const end = Date.now() + 3000;
  while (!g.exit && Date.now() < end) await sleep(50);
  assert.equal(g.exit?.exitCode, 0);
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 4. --pip keeps the bottom-right tile empty for a floating video; leader e toggles it ──
{
  const g = launch(['--demo', '3', '--demo-instant', '--pip'], 150, 44);
  // The bottom-right quarter of the screen: rows below the middle, columns right of it.
  const corner = (l) => l.slice(24, 43).map((x) => x.slice(80));
  let lines = await g.until((l) => tiles(l) === 3, 'three tiles beside a blank one');
  g.show('--pip with three agents');
  assert.ok(corner(lines).every((x) => x.trim() === ''), 'the bottom-right tile is empty');

  // Shift+Right then Shift+Down from tile 1 never lands in the blank tile.
  g.send('\x1b[1;2C\x1b[1;2B');
  g.send('delta');
  lines = await g.until((l) => l.some((x) => x.includes('❯ delta')), 'typing after moving focus');
  assert.ok(corner(lines).every((x) => !x.includes('delta')), 'focus stayed on agent tiles');
  g.send('\x15');

  g.send(`${LEADER}e`);
  lines = await g.until((l) => corner(l).some((x) => x.trim() !== ''), 'an agent fills the corner once it is off');
  g.send(`${LEADER}e`);
  await g.until((l) => corner(l).every((x) => x.trim() === ''), 'the corner is empty again');
  g.send(`${LEADER}q`);
  const end = Date.now() + 3000;
  while (!g.exit && Date.now() < end) await sleep(50);
  assert.equal(g.exit?.exitCode, 0);
}

// ── 5. any agent: leader c starts a command in a tile; leader x closes it; quit asks first ──
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-smoke-'));
  // A stand-in for Codex: says it is ready, then echoes what it is sent.
  const codex = path.join(dir, 'codex');
  fs.writeFileSync(codex, '#!/bin/sh\necho "codex stand-in ready"\nexec cat\n', { mode: 0o755 });
  const g = launch(['--demo', '2', '--demo-instant', '--run', `${codex} --flag`], 160, 44);
  let lines = await g.until((l) => tiles(l) === 2 && l.some((x) => x.includes('codex stand-in ready')), '--run starts an agent at launch');
  assert.match(lines[0], /3 codex/, 'the tile is named after the program');

  g.send(`${LEADER}c`);
  await g.until((l) => /new agent ❯/.test(l[0]), 'the new-agent prompt');
  g.send(`${codex}\r`);
  lines = await g.until((l) => /4 codex 2/.test(l[0]), 'a second codex tile, told apart from the first');
  g.show('two codex tiles beside two demo agents');
  g.send('ping-from-grid\r');
  await g.until((l) => l.filter((x) => x.includes('ping-from-grid')).length >= 2, 'typing reaches the new agent');

  // Esc closes the prompt without starting anything.
  g.send(`${LEADER}c`);
  await g.until((l) => /new agent ❯/.test(l[0]), 'the prompt again');
  g.send('\x1b');
  await sleep(200);
  lines = await g.until((l) => !/new agent ❯/.test(l[0]), 'Esc cancels');
  assert.doesNotMatch(lines[0], /5 /, 'nothing was started');

  g.send(`${LEADER}x`);
  await g.until((l) => !/codex 2/.test(l[0]), 'leader x closes the focused agent started here');

  // A file dropped on the grid goes to the tile under the pointer (last clicked), not the focused one.
  const drop = path.join(dir, 'drop me.png');
  fs.writeFileSync(drop, 'png');
  g.send(`${LEADER}3`); // codex tile focused
  g.send('\x1b[<35;120;8M'); // pointer reported over tile 2 (as a drag over it would be)
  g.send(`\x1b[200~${drop.replace(/ /g, '\\ ')}\x1b[201~`);
  lines = await g.until((l) => /added to add-export-to-csv/.test(l[0]), 'the drop goes to the tile under the pointer');
  g.send('\x15');

  // x on an agent found on its own hides its tile; Enter in the list brings it back.
  g.send(`${LEADER}1${LEADER}x`);
  await g.until((l) => /Hid fix-login-redirect/.test(l[0]) && !/1 fix-login/.test(l[0]), 'x hides a found agent');
  g.send(`${LEADER}a`);
  await g.until((l) => l.some((x) => x.includes('Show which agents?')), 'the list');
  g.send('\r'); // first row: fix-login-redirect
  await g.until((l) => /fix-login-redirect/.test(l[0]), 'Enter in the list shows and goes to it');

  g.send(`${LEADER}q`);
  await g.until((l) => /will stop/.test(l[0]), 'quitting warns that started agents will stop');
  assert.equal(g.exit, null, 'the first q does not quit');
  g.send(`${LEADER}q`);
  const end = Date.now() + 3000;
  while (!g.exit && Date.now() < end) await sleep(50);
  assert.equal(g.exit?.exitCode, 0, 'the second q quits');
  fs.rmSync(dir, { recursive: true, force: true });
}

// ── 6. sessions in other windows: a Claude Code and a Codex session are followed live; the picker hides one ──
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-smoke-'));
  const cwd = '/work/shop';
  const sid = '11111111-2222-3333-4444-555555555555';
  // A stand-in `claude` that reports one session open in another terminal window.
  const claude = path.join(dir, 'claude');
  const listing = JSON.stringify([{ pid: '4242', kind: 'interactive', cwd, sessionId: sid, name: 'checkout-redesign', status: 'busy', startedAt: '1' }]);
  fs.writeFileSync(claude, `#!/bin/sh\necho '${listing}'\n`, { mode: 0o755 });
  const project = path.join(dir, 'claude-home', 'projects', '-work-shop');
  fs.mkdirSync(project, { recursive: true });
  const transcript = path.join(project, `${sid}.jsonl`);
  const rec = (r) => fs.appendFileSync(transcript, `${JSON.stringify(r)}\n`);
  rec({ type: 'user', message: { content: 'redesign the checkout page' } });
  rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'Reading the checkout code first.' }] } });
  // A Codex session written to a moment ago.
  const t = new Date();
  const two = (n) => String(n).padStart(2, '0');
  const day = path.join(dir, 'codex-home', 'sessions', String(t.getFullYear()), two(t.getMonth() + 1), two(t.getDate()));
  fs.mkdirSync(day, { recursive: true });
  const rollout = path.join(day, 'rollout-2026-12-16T10-00-00-01a1f438-dcf1-76a3-a245-63b61254ab99.jsonl');
  fs.writeFileSync(rollout, [
    { type: 'session_meta', payload: { cwd: '/work/api' } },
    { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'add rate limits to the api' }] } } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Looking at the middleware.' }] } },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n');

  const env = { CLAUDE_CONFIG_DIR: path.join(dir, 'claude-home'), CODEX_HOME: path.join(dir, 'codex-home'), XDG_CONFIG_HOME: dir };
  const g = launch(['--claude', claude, '--interval', '500'], 160, 40, env);
  let lines = await g.until(
    (l) => l.some((x) => x.includes('Reading the checkout code first.')) && l.some((x) => x.includes('Looking at the middleware.')),
    'both sessions followed in their tiles',
  );
  g.show('a Claude Code and a Codex session, watched');
  assert.match(lines[0], /checkout-redesign/);
  assert.match(lines[0], /add rate limits/);

  // New work in the other window shows up here.
  rec({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'src/checkout.tsx' } }] } });
  await g.until((l) => l.some((x) => x.includes('Edit src/checkout.tsx')), 'new work appears live');

  // Typing into a watched tile points you at its own window instead.
  g.send(`${LEADER}1`);
  g.send('hello');
  await g.until((l) => /runs in its own window/.test(l[0]), 'the read-only hint');

  // The picker hides the Codex session, and the choice is saved for next time.
  g.send(`${LEADER}a`);
  await g.until((l) => l.some((x) => x.includes('Show which agents?')), 'the picker');
  g.show('picker');
  g.send('\x1b[B ');
  await g.until((l) => l.some((x) => x.includes('1 of 2 shown')), 'one hidden');
  g.send('\x1b'); // Esc closes the list (Enter would go to the highlighted agent)
  lines = await g.until((l) => !/add rate limits/.test(l[0]) && !l.some((x) => x.includes('Show which')), 'the Codex tile is gone');
  assert.match(lines[0], /checkout-redesign/);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'agentgrid', 'hidden.json'), 'utf8'));
  assert.deepEqual(saved, ['codex-01a1f438-dcf1-76a3-a245-63b61254ab99']);

  g.send(`${LEADER}q`);
  const end = Date.now() + 3000;
  while (!g.exit && Date.now() < end) await sleep(50);
  assert.equal(g.exit?.exitCode, 0, 'quits at once: nothing here was started by agentgrid');
  fs.rmSync(dir, { recursive: true, force: true });
}

{
  // 8. A Claude background agent's tile is the session itself: typing goes straight into it.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentgrid-smoke-'));
  const cwd = '/work/blog';
  const sid = '99999999-2222-3333-4444-555555555555';
  const got = path.join(dir, 'typed.txt');
  const listing = JSON.stringify([{ pid: '5151', kind: 'background', id: '99999999', cwd, sessionId: sid, name: 'blog-posts', status: 'idle' }]);
  const claude = path.join(dir, 'claude');
  // `claude agents --json` prints the listing; `claude attach` draws a prompt and records what it is sent.
  fs.writeFileSync(claude, `#!/bin/sh\nif [ "$1" = attach ]; then echo "> ready"; exec cat > '${got}'; fi\necho '${listing}'\n`, { mode: 0o755 });
  const project = path.join(dir, 'claude-home', 'projects', '-work-blog');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, `${sid}.jsonl`), JSON.stringify({ type: 'user', message: { content: 'write the launch post' } }) + '\n');
  const env = { CLAUDE_CONFIG_DIR: path.join(dir, 'claude-home'), CODEX_HOME: path.join(dir, 'codex-home'), XDG_CONFIG_HOME: dir };
  const g = launch(['--claude', claude, '--interval', '500', '--no-codex'], 140, 36, env);
  await g.until((l) => l.some((x) => x.includes('> ready')), 'the background agent has a tile running the session');
  g.send('make it shorter\r');
  const deadline = Date.now() + 5000;
  while (!/make it shorter/.test(fs.existsSync(got) ? fs.readFileSync(got, 'utf8') : '') && Date.now() < deadline) await sleep(100);
  assert.match(fs.readFileSync(got, 'utf8'), /make it shorter/, 'the session got what was typed');
  const screen = await g.until((l) => l.some((x) => x.includes('> ready')), 'the tile is the session itself');
  assert.ok(!screen.some((x) => /is open live|Sent to/.test(x)), 'no live view, no "sent" message');
  g.send(`${LEADER}q`);
  const end = Date.now() + 3000;
  while (!g.exit && Date.now() < end) await sleep(50);
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log('smoke: all checks passed');
process.exit(0);
