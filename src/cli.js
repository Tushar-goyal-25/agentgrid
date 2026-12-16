// Command line: read the options, pick where agents come from, start the grid.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { App } from './app.js';
import { claudeProvider } from './sessions.js';
import { subagentProvider } from './subagents.js';
import { demoProvider } from './demo.js';
import { withLaunched } from './launched.js';
import { codexProvider } from './codex.js';
import { mergeProviders } from './providers.js';
import os from 'node:os';
import path from 'node:path';
import { VIEWS } from './layout.js';
import { parseLeader } from './util.js';

const BIN = fileURLToPath(new URL('../bin/agentgrid.js', import.meta.url));
const PKG = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `agentgrid ${PKG.version}
See every coding agent at once, tiled in one terminal window. Claude Code and Codex
sessions open in other terminal windows show up on their own and are followed live;
any other agent (Gemini CLI, Aider, a shell...) can be started right here.

Usage
  agentgrid [options]

Options
  --view <grid|main|single>   Starting view (default: grid)
  --tiles <n|auto>            Most agent tiles in one window, 1-64. The default, auto,
                              gives every new agent a tile while they stay readable
  --sub-tiles <n|auto>        The same for sub-agent tiles (default: auto)
  --subagents <session-id>    Show one agent's sub-agents (the agents it started)
  --one-window                Never open another window: page through agents instead
  --pip                       Keep one tile empty, for a picture-in-picture video to sit over
  --run <command>             Start an agent in a tile of its own, e.g. --run codex.
                              Repeat for more. These stop when agentgrid quits
  --no-claude                 Do not show Claude Code sessions
  --transcripts               Show background agents read-only, as a followed
                              conversation with a message box, not the live session
  --no-codex                  Do not show Codex sessions
  --no-bg                     Do not show Claude Code background agents
  --window <n>                Show the nth window's agents (window 2 = those that overflow window 1)
  --window-cmd <command>      How to open another terminal window. {cmd} is replaced
                              by the command to run in it. Needed for terminals other
                              than Apple Terminal and iTerm2.
  --cwd <path>                Only agents started under this folder
  --leader <key>              Command key (default: ctrl-\\). Example: ctrl-]
  --interval <ms>             How often to check for new agents (default: 2000)
  --claude <path>             The claude program to use (default: claude)
  --colors <256|truecolor>    Force a colour depth (default: from the terminal)
  --no-mouse                  Leave the mouse to the terminal
  --no-shift-arrows           Do not use Shift+arrows to switch agent
  --demo [n]                  Try it with n stand-in agents (default: 4), no Claude Code needed
  -h, --help                  Show this help
  -v, --version               Show the version

Inside the grid
  The command key then a chooses which agents show; then c starts any agent (gemini,
  aider, a shell) in a new tile.
  Arrows, Tab, Shift+arrows or a click switch agent. "full" on a tile makes it fill the window.
  The command key (ctrl-\\ unless changed) followed by ? lists every key; followed
  by s it shows the focused agent's sub-agents (b comes back); followed by q it quits. Quitting
  only closes the view: Claude Code background agents keep running.
`;

function fail(message) {
  console.error(`agentgrid: ${message}\nRun "agentgrid --help" for the options.`);
  process.exit(2);
}

export function parseArgs(argv) {
  const o = {
    view: 'grid',
    tiles: 0, // 0: as many as fit
    subTiles: 0,
    subagents: undefined,
    label: undefined,
    page: 0,
    oneWindow: false,
    pip: false,
    run: [],
    claudeAgents: true,
    codex: true,
    bg: true,
    autoClose: false,
    windowCmd: undefined,
    cwd: undefined,
    leader: 'ctrl-\\',
    interval: 2000,
    claude: 'claude',
    colors: undefined,
    mouse: true,
    shiftArrows: true,
    demo: 0,
    demoDir: undefined,
    demoInstant: false,
  };
  const number = (flag, value, min, max) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) fail(`${flag} needs a whole number from ${min} to ${max}`);
    return n;
  };
  const tileCount = (flag, v) => (v === 'auto' ? 0 : number(flag, v, 1, 64));
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) fail(`${a} needs a value`);
      return argv[++i];
    };
    switch (a) {
      case '-h':
      case '--help':
        process.stdout.write(HELP);
        process.exit(0);
        break;
      case '-v':
      case '--version':
        console.log(PKG.version);
        process.exit(0);
        break;
      case '--view':
        o.view = value();
        if (!VIEWS.includes(o.view)) fail(`--view must be one of ${VIEWS.join(', ')}`);
        break;
      case '--tiles':
        o.tiles = tileCount(a, value());
        break;
      case '--sub-tiles':
        o.subTiles = tileCount(a, value());
        break;
      case '--subagents':
        o.subagents = value();
        if (!/^[A-Za-z0-9-]+$/.test(o.subagents)) fail('--subagents needs a session id');
        break;
      case '--label':
        o.label = value();
        break;
      case '--window':
        o.page = number(a, value(), 1, 99) - 1;
        break;
      case '--run':
        o.run.push(value());
        break;
      case '--transcripts':
        o.transcripts = true;
        break;
      case '--no-claude':
        o.claudeAgents = false;
        break;
      case '--no-codex':
        o.codex = false;
        break;
      case '--no-bg':
        o.bg = false;
        break;
      case '--pip':
        o.pip = true;
        break;
      case '--one-window':
        o.oneWindow = true;
        break;
      case '--auto-close':
        o.autoClose = true;
        break;
      case '--window-cmd':
        o.windowCmd = value();
        break;
      case '--cwd':
        o.cwd = value();
        break;
      case '--leader':
        o.leader = value();
        break;
      case '--interval':
        o.interval = number(a, value(), 500, 60000);
        break;
      case '--claude':
        o.claude = value();
        break;
      case '--colors':
        o.colors = value();
        if (o.colors !== '256' && o.colors !== 'truecolor') fail('--colors must be 256 or truecolor');
        break;
      case '--no-mouse':
        o.mouse = false;
        break;
      case '--no-shift-arrows':
        o.shiftArrows = false;
        break;
      case '--demo':
        o.demo = 4;
        if (/^\d+$/.test(argv[i + 1] ?? '')) o.demo = number(a, argv[++i], 1, 24);
        break;
      case '--demo-dir':
        o.demoDir = value();
        break;
      case '--demo-instant':
        o.demoInstant = true;
        break;
      default:
        fail(`unknown option ${a}`);
    }
  }
  return o;
}

/**
 * The options another window needs to behave like this one.
 * @param sub { id, name } when that window is to show one agent's sub-agents
 */
function forwarded(o, demoDir, sub) {
  const count = (n) => (n ? String(n) : 'auto');
  const args = ['--view', o.view, '--tiles', count(o.tiles), '--sub-tiles', count(o.subTiles)];
  args.push('--leader', o.leader, '--interval', String(o.interval));
  if (sub) args.push('--subagents', sub.id, '--label', sub.name);
  if (o.windowCmd) args.push('--window-cmd', o.windowCmd);
  if (o.colors) args.push('--colors', o.colors);
  if (!o.mouse) args.push('--no-mouse');
  if (!o.shiftArrows) args.push('--no-shift-arrows');
  if (o.demo) args.push('--demo', String(o.demo), '--demo-dir', demoDir);
  else {
    args.push('--claude', o.claude);
    if (!o.claudeAgents) args.push('--no-claude');
    if (!o.codex) args.push('--no-codex');
    if (!o.bg) args.push('--no-bg');
    if (o.cwd) args.push('--cwd', o.cwd);
    if (o.transcripts) args.push('--transcripts');
  }
  return args;
}

// Which agents you chose not to show, kept between runs.
const HIDDEN_FILE = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'agentgrid', 'hidden.json');

function loadHidden() {
  try {
    const ids = JSON.parse(fs.readFileSync(HIDDEN_FILE, 'utf8'));
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    return [];
  }
}

function saveHidden(ids) {
  try {
    fs.mkdirSync(path.dirname(HIDDEN_FILE), { recursive: true });
    // Only the most recent few hundred: old sessions never come back.
    fs.writeFileSync(HIDDEN_FILE, JSON.stringify(ids.slice(-300)));
  } catch {
    // Not saved: the choice still holds until agentgrid quits.
  }
}

export function main(argv) {
  const o = parseArgs(argv);
  const leader = parseLeader(o.leader);
  if (!leader) fail('--leader must be a control key such as ctrl-\\ or ctrl-]');
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('agentgrid draws in a terminal: run it directly in one, not through a pipe.');
    process.exit(1);
  }

  let provider;
  let demoDir;
  if (o.demo) {
    const demo = demoProvider({ count: o.demo, dir: o.demoDir, instant: o.demoInstant });
    demoDir = demo.dir;
    provider = o.subagents ? demo.children({ id: o.subagents, name: o.label })?.provider : demo;
    if (!provider) fail(`the demo has no sub-agents for ${o.subagents}`);
  } else if (o.subagents) {
    provider = subagentProvider({ sessionId: o.subagents, name: o.label });
  } else {
    const sources = [];
    if (o.claudeAgents) sources.push(claudeProvider({ claudeBin: o.claude, cwd: o.cwd, background: o.bg, terminals: !o.transcripts }));
    if (o.codex) sources.push(codexProvider({ cwd: o.cwd }));
    provider = sources.length ? mergeProviders(sources) : null;
  }
  // Any window of agents (not of one agent's sub-agents) can start agents of its own.
  if (!o.subagents && o.page === 0) {
    provider = withLaunched(provider);
    for (const cmd of o.run) provider.launch(cmd);
  } else if (!provider) {
    fail('--no-claude and --no-codex leave this window nothing to show');
  }
  const currentSub = o.subagents ? { id: o.subagents, name: o.label || o.subagents.slice(0, 8) } : null;

  const app = new App({
    provider,
    hidden: o.demo ? [] : loadHidden(),
    readHidden: o.demo ? undefined : loadHidden,
    claudeBin: o.claude,
    onHidden: o.demo ? undefined : saveHidden,
    leader,
    view: o.view,
    tiles: o.tiles,
    subTiles: o.subTiles,
    currentSub,
    label: currentSub ? `sub-agents of ${currentSub.name}` : '',
    page: o.page,
    // Only the first window opens others, so two windows never both open a third.
    autoWindows: !o.oneWindow && o.page === 0,
    autoClose: o.autoClose,
    windowCmd: o.windowCmd,
    // Page 0 is a window of its own (an agent's sub-agents); later pages are the
    // overflow of this one and close themselves when they empty.
    // An overflow window is told how many tiles this one took, so the two split the
    // agents the same way whatever size it opens at.
    windowArgv: (page, sub, per) => [
      process.execPath,
      BIN,
      ...(page > 0 ? ['--window', String(page + 1), '--auto-close', '--one-window'] : []),
      ...forwarded(o, demoDir, sub),
      ...(page > 0 && per ? [sub ? '--sub-tiles' : '--tiles', String(per)] : []),
    ],
    interval: o.interval,
    mouse: o.mouse,
    pip: o.pip,
    shiftArrows: o.shiftArrows,
    truecolor: o.colors ? o.colors === 'truecolor' : /truecolor|24bit/i.test(process.env.COLORTERM || ''),
  });

  const crash = (err) => app.stop(1, `agentgrid stopped on an error:\n${err?.stack || err}`);
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
  for (const sig of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(sig, () => app.stop(0));

  app.start();
}
