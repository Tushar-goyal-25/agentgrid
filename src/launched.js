// Agents started from agentgrid itself: any program that runs in a terminal (Codex,
// Gemini CLI, Aider, a shell) gets a tile beside the Claude Code agents found on their
// own. Unlike those, they are agentgrid's own processes and stop when it quits.

import { sortSessions } from './sessions.js';

const SHELL = '/bin/sh';
// Wrappers whose next word is the program people would call the tile by.
const WRAPPERS = new Set(['npx', 'pnpx', 'bunx', 'uvx', 'env', 'exec', 'nohup', 'time']);
// Programs whose first argument says what kind of session it is.
const SUBCOMMANDS = new Set(['resume', 'fork', 'exec', 'review', 'chat', 'continue']);

/**
 * The line handed to the shell. A single plain command is exec'd, so the program keeps
 * the tile's own process id (how a session Claude Code also reports is told apart).
 * Anything more (`cd x && codex`, `FOO=1 codex`, pipes) runs as typed.
 */
export function shellLine(cmd) {
  const simple = /^[A-Za-z0-9_./~+-]+(\s|$)/.test(cmd) && !/[;&|<>()$`\\]/.test(cmd);
  const builtin = /^(cd|export|source|\.|set|alias|eval|exec)(\s|$)/.test(cmd);
  return simple && !builtin ? `exec ${cmd}` : cmd;
}

/** A short tile name for a command line: `codex resume --last` -> `codex resume`. */
export function nameFor(cmd) {
  const words = String(cmd).trim().split(/\s+/).filter((w) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(w));
  while (words.length > 1 && WRAPPERS.has(words[0])) words.shift();
  const program = (words[0] || 'agent').split('/').pop();
  return SUBCOMMANDS.has(words[1]) ? `${program} ${words[1]}` : program;
}

/**
 * Wrap a provider (or null for none) so agents can be started here too.
 * @param {{ list: () => Promise<object[]>, command: Function, children?: Function, empty?: string[] }|null} base
 */
export function withLaunched(base) {
  const started = [];
  const used = new Map(); // program -> tiles it has had, so a name is never reused
  let next = 1;
  return {
    empty: base?.empty,
    async list() {
      let found = [];
      if (base) {
        try {
          found = await base.list();
        } catch (err) {
          // With agents of its own on screen, one failed check should not blank them.
          if (!started.length) throw err;
        }
      }
      return sortSessions([...found, ...started.map((s) => ({ ...s }))]);
    },
    command(session) {
      if (session.launched) return { file: process.env.AGENTGRID_SHELL || SHELL, args: ['-c', shellLine(session.cmd)] };
      return base.command(session);
    },
    children(session) {
      return session.launched ? null : (base?.children?.(session) ?? null);
    },
    /** Start `cmd` in a new tile. @returns the new session, or null for an empty command */
    launch(cmd, cwd = process.cwd(), title = '') {
      const line = String(cmd || '').trim();
      if (!line) return null;
      const n = next++;
      const program = nameFor(line);
      const twins = used.get(program) || 0;
      used.set(program, twins + 1);
      const session = {
        id: `run-${n}`,
        name: title || (twins ? `${program} ${twins + 1}` : program),
        program,
        cmd: line,
        cwd,
        state: '', // agentgrid cannot tell whether the program is busy
        status: 'started here',
        waitingFor: '',
        startedAt: String(Date.now() * 1000 + n), // after every agent already on screen
        sessionId: '',
        sub: 0,
        subRecent: 0,
        launched: true,
      };
      started.push(session);
      return session;
    },
    close(id) {
      const i = started.findIndex((s) => s.id === id);
      if (i < 0) return false;
      started.splice(i, 1);
      return true;
    },
    attachCommand(session) {
      return session.launched ? null : (base?.attachCommand?.(session) ?? null);
    },
    send(session, text) {
      return session.launched ? Promise.resolve(false) : (base?.send?.(session, text) ?? Promise.resolve(false));
    },
    get warning() {
      return base?.warning || '';
    },
    dispose() {
      base?.dispose?.();
    },
    get launchedCount() {
      return started.length;
    },
  };
}
